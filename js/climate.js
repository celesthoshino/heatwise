/**
 * HeatWise · climate.js
 * Local climate context: "is today's high normal for this place and time of year?"
 *
 * From about 10 years of daily maximum temperatures (Open-Meteo archive / ERA5) we build, for each
 * calendar day, the spread of highs seen within ±15 days of that date. A forecast high can then be
 * placed on that spread ("hotter than ~97% of days here at this time of year"). The NWS HeatRisk
 * product uses the same idea: the same temperature is more dangerous where it is rare.
 *
 * Pure module (no DOM or storage). Calendar: 365 days; Feb 29 is treated as Feb 28.
 */

/** Percentiles stored for every calendar day, plus the maximum. */
const PERCENTILES = [10, 25, 50, 75, 90, 95, 99];

/** Fewer pooled values than this and the percentiles would be noise, so that day gets null. */
const MIN_SAMPLES = 10;

/** Day of year (0-based) on which each month starts, in a 365-day year. */
const MONTH_START = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]; // Feb 29 allowed, mapped to Feb 28

/** Points the percentile curve passes through: [field, percentile]. */
const CURVE = [['p10', 10], ['p25', 25], ['p50', 50], ['p75', 75], ['p90', 90], ['p95', 95], ['p99', 99], ['max', 100]];

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const round2 = (x) => Math.round(x * 100) / 100;

/**
 * Calendar-day index on a 365-day calendar.
 * @param {string} dateKey 'YYYY-MM-DD'
 * @returns {number|null} 0 (Jan 1) … 364 (Dec 31). Feb 29 → 58 (same as Feb 28). Null if invalid.
 */
export function doyIndex(dateKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(typeof dateKey === 'string' ? dateKey : '');
  if (!match) return null;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > MONTH_DAYS[month - 1]) return null;
  if (month === 2 && day === 29) return MONTH_START[1] + 27;
  return MONTH_START[month - 1] + day - 1;
}

/** Linear-interpolated percentile of a sorted array (the common "type 7" definition). */
function percentileOfSorted(sorted, p) {
  const pos = (sorted.length - 1) * (p / 100);
  const lo = Math.floor(pos);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo] + (pos - lo) * (sorted[hi] - sorted[lo]);
}

function summarize(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const entry = {};
  for (const p of PERCENTILES) entry[`p${p}`] = round2(percentileOfSorted(sorted, p));
  entry.max = round2(sorted[sorted.length - 1]);
  entry.n = sorted.length;
  return entry;
}

/**
 * Build daily-maximum climate normals.
 * @param {{dates:string[], tempMax:(number|null)[], tempMin?:(number|null)[]}} series One value per date.
 *   tempMin is accepted for future use (night normals) and currently ignored.
 * @param {{windowDays?:number, baseline?:[number, number]}} [options]
 *   windowDays: ± days pooled around each calendar day (wraps around New Year).
 *   baseline: inclusive [firstYear, lastYear]; values outside it are ignored. Derived from the data if absent.
 * @returns {{baseline:[number, number]|null, windowDays:number, tmax:Array<{p10:number,p25:number,p50:number,p75:number,p90:number,p95:number,p99:number,max:number,n:number}|null>}}
 */
export function buildNormals({ dates = [], tempMax = [] } = {}, { windowDays = 15, baseline } = {}) {
  const hasBaseline = Array.isArray(baseline) && isNum(baseline[0]) && isNum(baseline[1]);
  const buckets = Array.from({ length: 365 }, () => []);
  let firstYear = Infinity;
  let lastYear = -Infinity;

  const count = Math.min(Array.isArray(dates) ? dates.length : 0, Array.isArray(tempMax) ? tempMax.length : 0);
  for (let i = 0; i < count; i++) {
    const value = tempMax[i];
    const doy = doyIndex(dates[i]);
    if (!isNum(value) || doy == null) continue; // skip gaps
    const year = Number(dates[i].slice(0, 4));
    if (hasBaseline && (year < baseline[0] || year > baseline[1])) continue;
    buckets[doy].push(value);
    firstYear = Math.min(firstYear, year);
    lastYear = Math.max(lastYear, year);
  }

  // Pool ±w calendar days around each day. w ≤ 182 so the window never overlaps itself.
  const w = Math.min(182, Math.max(0, Math.round(isNum(windowDays) ? windowDays : 15)));
  const tmax = new Array(365);
  for (let d = 0; d < 365; d++) {
    const pool = [];
    for (let k = -w; k <= w; k++) {
      for (const v of buckets[(d + k + 365) % 365]) pool.push(v);
    }
    tmax[d] = pool.length >= MIN_SAMPLES ? summarize(pool) : null;
  }

  let range = null;
  if (hasBaseline) range = [baseline[0], baseline[1]];
  else if (Number.isFinite(firstYear)) range = [firstYear, lastYear];
  return { baseline: range, windowDays: w, tmax };
}

/**
 * Where a daily high sits among this place's normal highs for the date, as a percentile.
 * Piecewise-linear through (p10→10, p25→25, p50→50, p75→75, p90→90, p95→95, p99→99, max→100).
 * Below p10 it falls 10 points per °C, reaching 0 at p10 − 10 °C. At or above the max it is 100.
 * @param {object|null} normals ClimateNormals from buildNormals().
 * @param {string} dateKey 'YYYY-MM-DD' of the day.
 * @param {number} value The day's maximum temperature in °C.
 * @returns {number|null} 0–100, or null without normals for that date.
 */
export function tmaxPercentile(normals, dateKey, value) {
  if (!isNum(value)) return null;
  const doy = doyIndex(dateKey);
  const entry = doy == null ? null : normals?.tmax?.[doy];
  if (!entry || !CURVE.every(([key]) => isNum(entry[key]))) return null;

  if (value >= entry.max) return 100;
  if (value < entry.p10) return round2(Math.max(0, 10 - (entry.p10 - value)));
  for (let i = 1; i < CURVE.length; i++) {
    const [key, pct] = CURVE[i];
    if (value <= entry[key]) {
      const [lowKey, lowPct] = CURVE[i - 1];
      const span = entry[key] - entry[lowKey];
      // Equal neighbouring percentiles (span 0) → the lower percentile.
      return round2(span > 0 ? lowPct + ((pct - lowPct) * (value - entry[lowKey])) / span : lowPct);
    }
  }
  return 100;
}

/**
 * Short words for a percentile.
 * @param {number|null} percentile 0–100
 * @returns {null|'typical'|'warm'|'hot for here'|'unusual'|'very unusual'|'record'}
 *   typical ≤ 75 · warm ≤ 90 · hot for here < 95 · unusual < 99 · very unusual < 100 · record = 100.
 */
export function anomalyLabel(percentile) {
  if (!isNum(percentile)) return null;
  if (percentile <= 75) return 'typical';
  if (percentile <= 90) return 'warm';
  if (percentile < 95) return 'hot for here';
  if (percentile < 99) return 'unusual';
  if (percentile < 100) return 'very unusual';
  return 'record';
}
