/**
 * HeatWise · format.js
 * Turns raw numbers and timestamps into short, friendly display strings.
 *
 * Pure module: no DOM, no storage, no device settings. Unit-tested with `node --test`.
 *  - Temperatures are stored in °C everywhere in the app. This file is the only place they turn into °F.
 *  - Every date and time is shown in the *place's* IANA time zone, never the device's. Someone in
 *    Sydney planning for Portland sees Portland's clock.
 *  - Missing values (null, undefined, NaN) always render as an en dash '–' instead of 'NaN°C'.
 */

/** Countries and territories that use °F and miles in daily life (ISO 3166-1 alpha-2). */
export const IMPERIAL_COUNTRIES = Object.freeze([
  'US', 'PR', 'GU', 'VI', 'AS', 'MP', 'UM', 'LR', 'MM', 'BS', 'BZ', 'KY', 'PW', 'FM', 'MH',
]);

/** What every formatter returns for a missing value (an en dash). */
export const MISSING = '–';

const RANGE_DASH = '–'; // en dash between the two ends of a range: 2–5 pm
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MAX_TIME_MS = 8.64e15; // the largest timestamp a JS Date can hold

const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/* ------------------------------------------------------------------------------------------------
 * Small helpers
 * --------------------------------------------------------------------------------------------- */

/** True for real, finite numbers (null, undefined, NaN, Infinity and strings are all "missing"). */
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

const pad2 = (n) => String(n).padStart(2, '0');

/** Round to `decimals` places and never return -0 (so we never print '-0°C'). */
function roundTo(x, decimals = 0) {
  const factor = 10 ** decimals;
  const rounded = Math.round(x * factor) / factor;
  return rounded === 0 ? 0 : rounded;
}

/** Fixed-decimal string without a negative zero: fixed(-0.04, 1) → '0.0'. */
function fixed(x, decimals = 0) {
  const rounded = roundTo(x, decimals);
  return decimals > 0 ? rounded.toFixed(decimals) : String(rounded);
}

/* ------------------------------------------------------------------------------------------------
 * Units
 * --------------------------------------------------------------------------------------------- */

/**
 * Decide which unit system to show.
 * @param {'auto'|'metric'|'imperial'} unitsSetting The user's setting.
 * @param {string|null} countryCode ISO alpha-2 code of the active place (used when the setting is 'auto').
 * @returns {'metric'|'imperial'}
 */
export function resolveUnits(unitsSetting, countryCode) {
  if (unitsSetting === 'metric' || unitsSetting === 'imperial') return unitsSetting;
  const code = typeof countryCode === 'string' ? countryCode.trim().toUpperCase() : '';
  return IMPERIAL_COUNTRIES.includes(code) ? 'imperial' : 'metric';
}

/* ------------------------------------------------------------------------------------------------
 * Time zones
 * --------------------------------------------------------------------------------------------- */

// Building an Intl.DateTimeFormat is slow (tens of µs) but using one is fast (~2 µs), so keep one per zone.
const zoneFormatters = new Map();
const zoneValidity = new Map();

function zoneFormatter(timeZone) {
  const zone = typeof timeZone === 'string' && timeZone ? timeZone : 'UTC';
  let formatter = zoneFormatters.get(zone);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        weekday: 'short',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      // Unknown or malformed zone name (e.g. from old saved data): use UTC instead of crashing.
      formatter = zoneFormatter('UTC');
    }
    zoneFormatters.set(zone, formatter);
  }
  return formatter;
}

/**
 * Check whether a string is an IANA time zone this browser understands.
 * @param {string} timeZone e.g. 'Europe/London'
 * @returns {boolean}
 */
export function isValidTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone) return false;
  if (!zoneValidity.has(timeZone)) {
    let valid = true;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone });
    } catch {
      valid = false;
    }
    zoneValidity.set(timeZone, valid);
  }
  return zoneValidity.get(timeZone);
}

/**
 * Wall-clock parts of a timestamp in a given time zone.
 * @param {number} ts Epoch milliseconds (UTC).
 * @param {string} [timeZone='UTC'] IANA time zone; unknown zones fall back to UTC.
 * @returns {{year:number, month:number, day:number, hour:number, minute:number, weekday:number, dateKey:string}|null}
 *   month is 1–12, hour 0–23, weekday 0 = Sunday, dateKey 'YYYY-MM-DD'. Null for a missing timestamp.
 */
export function localParts(ts, timeZone = 'UTC') {
  if (!isNum(ts) || Math.abs(ts) > MAX_TIME_MS) return null;
  const out = { year: 1970, month: 1, day: 1, hour: 0, minute: 0, weekday: 0, dateKey: '' };
  for (const { type, value } of zoneFormatter(timeZone).formatToParts(ts)) {
    if (type === 'year') out.year = Number(value);
    else if (type === 'month') out.month = Number(value);
    else if (type === 'day') out.day = Number(value);
    else if (type === 'hour') out.hour = Number(value) % 24; // some engines print midnight as '24'
    else if (type === 'minute') out.minute = Number(value);
    else if (type === 'weekday') out.weekday = WEEKDAY_INDEX[value] ?? 0;
  }
  out.dateKey = `${String(out.year).padStart(4, '0')}-${pad2(out.month)}-${pad2(out.day)}`;
  return out;
}

/**
 * Move a 'YYYY-MM-DD' date key by whole calendar days (DST-safe, no time zone needed).
 * @param {string} dateKey e.g. '2024-02-28'
 * @param {number} days e.g. 1 → '2024-02-29'
 * @returns {string|null} Null when the key is not a valid date.
 */
export function shiftDateKey(dateKey, days) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof dateKey === 'string' ? dateKey : '');
  if (!match || !isNum(days)) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + Math.trunc(days)));
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

/** Whole calendar days from date key `b` to date key `a` (positive when a is later). */
function dayDifference(a, b) {
  const toDay = (key) => {
    const [y, m, d] = key.split('-').map(Number);
    return Date.UTC(y, m - 1, d) / DAY_MS;
  };
  return Math.round(toDay(a) - toDay(b));
}

/* ------------------------------------------------------------------------------------------------
 * Numbers (Intl.NumberFormat adds thousands separators; cached because building one is slow)
 * --------------------------------------------------------------------------------------------- */

const numberFormats = new Map();

function numberFormat(locale, decimals) {
  const key = `${locale}|${decimals}`;
  let format = numberFormats.get(key);
  if (!format) {
    const options = { minimumFractionDigits: decimals, maximumFractionDigits: decimals };
    try {
      format = new Intl.NumberFormat(locale, options);
    } catch {
      format = new Intl.NumberFormat('en-US', options); // unknown locale tag
    }
    numberFormats.set(key, format);
  }
  return format;
}

/* ------------------------------------------------------------------------------------------------
 * The formatter
 * --------------------------------------------------------------------------------------------- */

/**
 * Create a formatter bound to one unit system, clock style and place time zone.
 * Every member returns '–' for null, undefined or NaN input.
 *
 * @param {object} [options]
 * @param {'metric'|'imperial'} [options.units='metric']
 * @param {boolean} [options.hour12=false] true → '2 pm', false → '14:00'
 * @param {string} [options.timeZone='UTC'] IANA zone of the place being shown.
 * @param {string} [options.locale='en-US'] Used for digit grouping in number().
 * @returns {object} fmt — see the member list in the returned object below.
 */
export function makeFormatter({ units = 'metric', hour12 = false, timeZone = 'UTC', locale = 'en-US' } = {}) {
  const imperial = units === 'imperial';
  const zone = isValidTimeZone(timeZone) ? timeZone : 'UTC';
  const use12h = Boolean(hour12);
  const tempUnit = imperial ? '°F' : '°C';
  const toDisplayTemp = (c) => (imperial ? c * 9 / 5 + 32 : c);
  const parts = (ts) => localParts(ts, zone);

  /** '2' or '2:30' on a 12-hour clock (no am/pm). */
  const clock12 = (p) => {
    const h = p.hour % 12 || 12;
    return p.minute ? `${h}:${pad2(p.minute)}` : String(h);
  };
  const meridiem = (p) => (p.hour < 12 ? 'am' : 'pm');

  const time = (ts) => {
    const p = parts(ts);
    if (!p) return MISSING;
    return use12h ? `${clock12(p)} ${meridiem(p)}` : `${pad2(p.hour)}:${pad2(p.minute)}`;
  };

  const dateShort = (ts) => {
    const p = parts(ts);
    return p ? `${MONTHS_SHORT[p.month - 1]} ${p.day}` : MISSING;
  };

  const weekdayLong = (ts) => {
    const p = parts(ts);
    return p ? WEEKDAYS_LONG[p.weekday] : MISSING;
  };

  const fmt = {
    units: imperial ? 'imperial' : 'metric',
    hour12: use12h,
    timeZone: zone,
    locale,
    tempUnit,

    /** Temperature from °C: '34°C' | '93°F' | '34°' (unit: false). */
    temp(c, { decimals = 0, unit = true } = {}) {
      if (!isNum(c)) return MISSING;
      return `${fixed(toDisplayTemp(c), decimals)}${unit ? tempUnit : '°'}`;
    },

    /** Temperature from °C as a rounded number in display units (for charts and inputs), or null. */
    tempNumber(c) {
      return isNum(c) ? roundTo(toDisplayTemp(c), 0) : null;
    },

    /** Temperature *difference* from °C: '3°C' | '5°F' (×1.8, no +32 offset). */
    tempDelta(dc, { decimals = 0 } = {}) {
      if (!isNum(dc)) return MISSING;
      return `${fixed(imperial ? dc * 1.8 : dc, decimals)}${tempUnit}`;
    },

    /** Wind speed from m/s: '12 km/h' | '7 mph'. */
    speed(ms) {
      if (!isNum(ms)) return MISSING;
      return imperial ? `${fixed(ms * 2.236936, 0)} mph` : `${fixed(ms * 3.6, 0)} km/h`;
    },

    /** '45%'. */
    percent(x) {
      return isNum(x) ? `${fixed(x, 0)}%` : MISSING;
    },

    /** Clock time in the place's zone: '2 pm' / '2:30 pm' (12 h) or '14:00' (24 h). */
    time,

    /** Compact hour label for chart axes: '2p' / '12a' (12 h) or '14' / '02' (24 h). */
    hourShort(ts) {
      const p = parts(ts);
      if (!p) return MISSING;
      return use12h ? `${p.hour % 12 || 12}${p.hour < 12 ? 'a' : 'p'}` : pad2(p.hour);
    },

    /**
     * Time span with an en dash: '2–5 pm' | '11 am–2 pm' | '14:00–17:00'.
     * A span ending at the end of the day reads '8 pm–midnight' | '20:00–24:00' (not '12 am' / '00:00').
     */
    timeRange(a, b) {
      const pa = parts(a);
      const pb = parts(b);
      if (!pa || !pb) return MISSING;
      const endsAtMidnight = pb.hour === 0 && pb.minute === 0 && b > a && b - a <= DAY_MS && pb.dateKey !== pa.dateKey;
      if (!use12h) return `${time(a)}${RANGE_DASH}${endsAtMidnight ? '24:00' : time(b)}`;
      if (endsAtMidnight) return `${time(a)}${RANGE_DASH}midnight`;
      // Share one 'am'/'pm' when both ends fall in the same half of the same day: '2–5 pm'.
      const sameHalf = pa.dateKey === pb.dateKey && meridiem(pa) === meridiem(pb) && b >= a;
      return sameHalf
        ? `${clock12(pa)}${RANGE_DASH}${clock12(pb)} ${meridiem(pb)}`
        : `${time(a)}${RANGE_DASH}${time(b)}`;
    },

    /** 'Wed'. */
    weekdayShort(ts) {
      const p = parts(ts);
      return p ? WEEKDAYS_SHORT[p.weekday] : MISSING;
    },

    /** 'Wednesday'. */
    weekdayLong,

    /**
     * Friendly day name relative to "now" (both in the place's zone):
     * 'Today' | 'Tomorrow' | 'Yesterday' | weekday name for 2–6 days ahead | 'Jun 28' otherwise.
     */
    dayLabel(ts, nowTs = Date.now()) {
      const p = parts(ts);
      const pNow = parts(nowTs ?? Date.now());
      if (!p || !pNow) return MISSING;
      const diff = dayDifference(p.dateKey, pNow.dateKey);
      if (diff === 0) return 'Today';
      if (diff === 1) return 'Tomorrow';
      if (diff === -1) return 'Yesterday';
      if (diff > 1 && diff <= 6) return WEEKDAYS_LONG[p.weekday];
      return dateShort(ts);
    },

    /** 'Jun 28, 2021'. */
    date(ts) {
      const p = parts(ts);
      return p ? `${MONTHS_SHORT[p.month - 1]} ${p.day}, ${p.year}` : MISSING;
    },

    /** 'Jun 28'. */
    dateShort,

    /** 'Mon, Jun 28 · 4 pm' (or '… · 16:00'). */
    dateTime(ts) {
      const p = parts(ts);
      return p ? `${WEEKDAYS_SHORT[p.weekday]}, ${MONTHS_SHORT[p.month - 1]} ${p.day} · ${time(ts)}` : MISSING;
    },

    /** How long ago: 'just now' | '5 min ago' | '2 h ago' | '3 days ago' (future: 'in 2 h'). */
    relative(ts, nowTs = Date.now()) {
      const now = nowTs ?? Date.now();
      if (!isNum(ts) || !isNum(now)) return MISSING;
      const diff = now - ts;
      const abs = Math.abs(diff);
      if (abs < MINUTE_MS) return 'just now';
      let span;
      if (abs < HOUR_MS) span = `${Math.floor(abs / MINUTE_MS)} min`;
      else if (abs < DAY_MS) span = `${Math.floor(abs / HOUR_MS)} h`;
      else {
        const days = Math.floor(abs / DAY_MS);
        span = `${days} ${days === 1 ? 'day' : 'days'}`;
      }
      return diff >= 0 ? `${span} ago` : `in ${span}`;
    },

    /** Drink amounts from millilitres: '250 ml' | '8 oz'. */
    volume(ml) {
      if (!isNum(ml)) return MISSING;
      return imperial ? `${fixed(ml / 29.5735, 0)} oz` : `${fixed(ml, 0)} ml`;
    },

    /** Plain number with digit grouping: number(1234.5, 1) → '1,234.5'. */
    number(n, decimals = 0) {
      if (!isNum(n)) return MISSING;
      const d = Math.min(20, Math.max(0, Math.trunc(isNum(decimals) ? decimals : 0)));
      return numberFormat(locale, d).format(roundTo(n, d));
    },

    /** Extra: wall-clock parts in the place's zone (see localParts), or null. */
    parts,

    /** Extra: the place's local 'YYYY-MM-DD' for a timestamp, or null. */
    dateKey(ts) {
      return parts(ts)?.dateKey ?? null;
    },
  };

  return Object.freeze(fmt);
}
