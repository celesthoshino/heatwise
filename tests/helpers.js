/**
 * Test helpers: builders for synthetic forecast bundles, climate normals and profiles.
 * Used by tests/*.test.js (run with `node --test`). Not loaded by the app.
 *
 * Value specs accepted by makeBundle (tempCurve, humidity, aqi, uv, solar, wind, apparent, wetBulb, pollutant):
 *   - a constant:                    humidity: 40
 *   - 24 values by local hour:       aqi: [10, 10, …]  (index = local hour 0–23)
 *   - one 24-value array per day:    tempCurve: [[…day 0…], […day 1…]]
 *   - a function of the hour:        tempCurve: ({ hour, day, ts, dateKey, index }) => 20 + hour
 */

import { localParts, shiftDateKey } from '../js/format.js';
import { DEFAULT_PROFILE } from '../js/risk.js';

export const HOUR = 3600 * 1000;
export const DAY = 24 * HOUR;

/**
 * Epoch ms of a local wall-clock time in an IANA zone (e.g. local midnight in London).
 * @param {string} dateKey 'YYYY-MM-DD'
 * @param {number} [hour=0]
 * @param {string} [timeZone='UTC']
 * @param {number} [minute=0]
 */
export function zonedTs(dateKey, hour = 0, timeZone = 'UTC', minute = 0) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const wanted = Date.UTC(y, m - 1, d, hour, minute);
  let ts = wanted;
  for (let i = 0; i < 4; i++) {
    const p = localParts(ts, timeZone);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    if (shown === wanted) break;
    ts += wanted - shown;
  }
  return ts;
}

/**
 * Smooth daily temperature curve: `min` at `minHour`, `max` at `maxHour` (cosine ramps in between).
 * @returns {(ctx:{hour:number}) => number}
 */
export function diurnal(min, max, { minHour = 5, maxHour = 15 } = {}) {
  return ({ hour }) => {
    let phase;
    if (hour >= minHour && hour <= maxHour) {
      phase = (hour - minHour) / (maxHour - minHour); // rising 0 → 1
    } else {
      const h = hour < minHour ? hour + 24 : hour;
      phase = 1 - (h - maxHour) / (minHour + 24 - maxHour); // falling 1 → 0
    }
    return min + ((max - min) * (1 - Math.cos(Math.PI * phase))) / 2;
  };
}

/** Bell-shaped daytime value (sunshine, UV): 0 outside [rise, set], `peak` at midday. */
export function daylightBell(peak, { rise = 6, set = 19 } = {}) {
  return ({ hour }) => (hour >= rise && hour <= set ? Math.max(0, peak * Math.sin((Math.PI * (hour - rise)) / (set - rise))) : 0);
}

/** A different value spec for each day: perDay([specDay0, specDay1, …]) (the last one repeats). */
export function perDay(specs) {
  return (ctx) => valueAt(specs[Math.min(ctx.day, specs.length - 1)], ctx);
}

/** Resolve a value spec for one hour (see the header comment). */
export function valueAt(spec, ctx) {
  if (typeof spec === 'function') return spec(ctx);
  if (Array.isArray(spec)) {
    if (Array.isArray(spec[0])) return spec[Math.min(ctx.day, spec.length - 1)][ctx.hour] ?? null;
    return spec[ctx.hour] ?? null;
  }
  return spec;
}

/**
 * Build a ForecastBundle (the shape js/api.js produces) from simple value specs. Hours start at local midnight of `start`
 * and run to the end of the last day (so a DST day has 23 or 25 hours, as in real data).
 * @param {object} [options]
 * @param {number} [options.days=3]
 * @param {string} [options.start='2026-07-14'] First local date.
 * @param {string} [options.timeZone='UTC']
 * @param {*} [options.tempCurve] °C (default: 20 °C at 05:00 → 32 °C at 15:00).
 * @param {*} [options.humidity=40] %
 * @param {*} [options.apparent=null] °C; null → same as temp.
 * @param {*} [options.wetBulb=null] °C; null → science.js estimates it.
 * @param {*} [options.aqi=null] US AQI.
 * @param {*} [options.pollutant='pm2_5'] Main pollutant whenever aqi is known.
 * @param {*} [options.uv] UV index (default: daytime bell peaking at 2).
 * @param {*} [options.solar] W/m² (default: daytime bell peaking at 800).
 * @param {*} [options.wind=2] m/s.
 * @param {object|null} [options.normals=null] ClimateNormals.
 * @param {object} [options.place] Overrides for the Place.
 */
export function makeBundle({
  days = 3,
  start = '2026-07-14',
  timeZone = 'UTC',
  tempCurve = diurnal(20, 32),
  humidity = 40,
  apparent = null,
  wetBulb = null,
  aqi = null,
  pollutant = 'pm2_5',
  uv = daylightBell(2),
  solar = daylightBell(800),
  wind = 2,
  normals = null,
  kind = 'live',
  place = {},
} = {}) {
  const lastDate = shiftDateKey(start, days - 1);
  if (!lastDate) throw new Error(`makeBundle: invalid start date ${start}`);
  const hours = [];
  const dates = [];
  for (let ts = zonedTs(start, 0, timeZone), index = 0; ; ts += HOUR, index++) {
    const p = localParts(ts, timeZone);
    if (p.dateKey > lastDate) break;
    if (dates[dates.length - 1] !== p.dateKey) dates.push(p.dateKey);
    const ctx = { hour: p.hour, day: dates.length - 1, ts, dateKey: p.dateKey, index };
    const temp = valueAt(tempCurve, ctx);
    const aqiValue = valueAt(aqi, ctx);
    hours.push({
      ts,
      temp,
      humidity: valueAt(humidity, ctx),
      dewPoint: null,
      apparent: valueAt(apparent, ctx) ?? temp,
      wetBulb: valueAt(wetBulb, ctx),
      windSpeed: valueAt(wind, ctx),
      solar: valueAt(solar, ctx),
      cloudCover: 0,
      isDay: p.hour >= 6 && p.hour < 20,
      weatherCode: 0,
      uv: valueAt(uv, ctx),
      aqi: aqiValue,
      pm25: null,
      pm10: null,
      ozone: null,
      no2: null,
      aqiPollutant: aqiValue == null ? null : valueAt(pollutant, ctx),
    });
  }

  const dayPoints = dates.map((date) => {
    const own = hours.filter((h) => localParts(h.ts, timeZone).dateKey === date);
    const values = (key) => own.map((h) => h[key]).filter((v) => typeof v === 'number');
    const maxOf = (key) => (values(key).length ? Math.max(...values(key)) : null);
    const minOf = (key) => (values(key).length ? Math.min(...values(key)) : null);
    return {
      ts: own[0].ts,
      date,
      tempMax: maxOf('temp'),
      tempMin: minOf('temp'),
      apparentMax: maxOf('apparent'),
      apparentMin: minOf('apparent'),
      uvMax: maxOf('uv'),
      sunrise: zonedTs(date, 6, timeZone),
      sunset: zonedTs(date, 20, timeZone),
    };
  });

  const offsetMinutes = (() => {
    const p = localParts(hours[0].ts, timeZone);
    return (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - hours[0].ts) / 60000;
  })();

  return {
    kind,
    source: 'file',
    stale: false,
    fetchedAt: null,
    place: {
      id: '0.00,0.00',
      name: 'Testville',
      admin1: null,
      country: 'Testland',
      countryCode: 'US',
      latitude: 0,
      longitude: 0,
      timezone: timeZone,
      source: 'search',
      ...place,
    },
    timezone: timeZone,
    utcOffsetSeconds: offsetMinutes * 60,
    hours,
    days: dayPoints,
    normals,
    replay: null,
  };
}

/** The same percentile entry for every calendar day, or entry(doy) when a function is given. */
export function makeNormals(entry = {}, { baseline = [2016, 2025], windowDays = 15 } = {}) {
  const base = { p10: 20, p25: 23, p50: 26, p75: 29, p90: 32, p95: 34, p99: 37, max: 39, n: 310 };
  return {
    baseline,
    windowDays,
    tmax: Array.from({ length: 365 }, (_, doy) => (typeof entry === 'function' ? entry(doy) : { ...base, ...entry })),
  };
}

/** Index of the hour at a local date and hour (−1 if absent). */
export function hourIndexOf(bundle, dateKey, hour) {
  return bundle.hours.findIndex((h) => {
    const p = localParts(h.ts, bundle.timezone);
    return p.dateKey === dateKey && p.hour === hour;
  });
}

/** DEFAULT_PROFILE with overrides. */
export function profileWith(overrides = {}) {
  return { ...DEFAULT_PROFILE, conditions: [], ...overrides };
}
