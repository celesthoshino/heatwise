/**
 * HeatWise · planner.js — "When is it safest to…?"
 *
 * Scans the coming hours for the best time windows for an activity. Harder activities are judged with
 * the WBGT heat-stress estimate as well as feels-like, and polluted air counts for more when you breathe
 * hard. See METHODOLOGY.md, section 11.
 *
 * Pure module (no DOM or storage).
 */

import { vulnerability, wbgtLevel } from './risk.js';
import { aqiCategory } from './science.js';
import { localParts, makeFormatter } from './format.js';

/** Activities people can plan for. `icon` names come from js/icons.js. */
export const ACTIVITIES = Object.freeze([
  Object.freeze({ id: 'walk', label: 'Walk or errands', exertion: 'light', icon: 'walk' }),
  Object.freeze({ id: 'kids', label: 'Kids playing outside', exertion: 'moderate', icon: 'child' }),
  Object.freeze({ id: 'garden', label: 'Gardening or yard work', exertion: 'moderate', icon: 'leaf' }),
  Object.freeze({ id: 'cycle', label: 'Bike ride', exertion: 'moderate', icon: 'bike' }),
  Object.freeze({ id: 'run', label: 'Run or sports', exertion: 'heavy', icon: 'run' }),
  Object.freeze({ id: 'work', label: 'Outdoor work shift', exertion: 'heavy', icon: 'hardhat' }),
]);

const HOUR_MS = 3600 * 1000;
const HALF_HOUR_MS = HOUR_MS / 2;

/** Heat stress (WBGT, °C) below which a cooler hour is no safer: only the excess above it counts. */
const COMFORT_WBGT_C = 18;
/** Feels-like (°C) below which an hour counts as cold, so a milder hour is the better time to go. */
const COLD_FEELS_C = 12;
/** Score points per hour of waiting, so a window today beats a similar one a day or two later. */
const WAIT_POINTS_PER_HOUR = 1;

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const round2 = (x) => Math.round(x * 100) / 100;
const maxOrNull = (a, b) => (b == null ? a : a == null ? b : Math.max(a, b));
const minOrNull = (a, b) => (b == null ? a : a == null ? b : Math.min(a, b));

/** Heat and air levels of an activity for one hour, given the WBGT shift already worked out (see activityLevel). */
function levelsForActivity(hourRisk, hourPoint, exertion, wbgtShift) {
  let heat = isNum(hourRisk?.heatLevel) ? hourRisk.heatLevel : 0;
  if (exertion !== 'light') heat = Math.max(heat, wbgtLevel(hourRisk?.wbgt, exertion, wbgtShift));
  let air = isNum(hourRisk?.airLevel) ? hourRisk.airLevel : null;
  if (air != null && exertion !== 'light' && isNum(hourPoint?.aqi) && hourPoint.aqi > 100) air = Math.min(4, air + 1);
  return { heat, air: air ?? 0 };
}

/** Activity level for one hour given the WBGT shift already worked out (see activityLevel). */
function levelForActivity(hourRisk, hourPoint, exertion, wbgtShift) {
  const { heat, air } = levelsForActivity(hourRisk, hourPoint, exertion, wbgtShift);
  return Math.max(heat, air);
}

/**
 * Risk level (0–4) of doing an activity during one hour.
 * Light: the hour's heat level. Moderate/heavy: also the WBGT level for that effort (bands lowered by half
 * the personal shift). Air: the hour's air level, one higher for non-light effort when the AQI is above 100.
 * @param {object} hourRisk HourRisk from computeRisk().
 * @param {object} hourPoint The matching HourPoint (for the AQI value).
 * @param {object} profile The person's profile.
 * @param {'light'|'moderate'|'heavy'} exertion
 * @returns {number} 0–4
 */
export function activityLevel(hourRisk, hourPoint, profile, exertion = 'light') {
  return levelForActivity(hourRisk, hourPoint, exertion, vulnerability(profile).shift / 2);
}

/** Plain tips for a window, most important first. */
function windowTips(win, activity, fmt) {
  const tips = [];
  if (win.level >= 3) tips.push('Risky even at the best time. Choose an indoor option or another day.');
  // Shade and water are heat advice: leave them out when only polluted air makes the window risky.
  const airOnly = win.level >= 2 && win.heatLevel === 0;
  if ((activity.exertion === 'heavy' || win.level >= 2) && !airOnly) {
    tips.push(`Take breaks in the shade and drink about ${fmt.volume(250)} of water every 15–20 minutes.`);
  }
  if (win.maxAqi != null && win.maxAqi > 100) {
    const category = aqiCategory(win.maxAqi).label.toLowerCase();
    tips.push(`Air quality is ${category} (AQI ${Math.round(win.maxAqi)}): keep it shorter and easier, and take more breaks.`);
    // N95 masks filter particles, not gases such as ozone, and are not made to fit young children.
    if (win.aqiPollutant === 'pm2_5' && activity.id !== 'kids') {
      tips.push('Smoke or fine particles: a well-fitted N95 mask helps if you need to be outside.');
    }
  }
  if (win.maxUv != null && win.maxUv >= 3) {
    tips.push(`UV up to ${fmt.number(win.maxUv)}: wear sunscreen, a hat and sunglasses.`);
  }
  if (!tips.length && win.level === 1) tips.push('Bring water and take it easy.');
  return tips;
}

/**
 * Find the safest time windows for an activity.
 * Only hours in [fromIndex, fromIndex + horizonHours) whose local hour is in [earliestHour, latestHour)
 * are used (any hour when includeNight). A window is ceil(durationMinutes / 60) whole hours.
 * Score (lower is better) = level·1000 + max(0, maxWbgt − comfort)·10 + max(0, 12 − minFeels)·3
 *   + Σ max(0, uv − 5)·3 + maxAqi/25 + hoursFromNow·1.
 * The level always comes first. Within a level, heat stress only counts above a comfortable WBGT
 * (18 °C, lowered by half the personal shift), so on a cold or mild day HeatWise never prefers a
 * freezing dawn: it picks a milder hour, and sooner beats a slightly cooler hour a day or two later.
 *
 * @param {object} bundle ForecastBundle.
 * @param {object} risk RiskResult from computeRisk() for the same bundle.
 * @param {object} profile The person's profile.
 * @param {object} [options]
 * @param {string} [options.activityId='walk'] One of ACTIVITIES (unknown ids fall back to 'walk').
 * @param {number} [options.durationMinutes=60]
 * @param {number} [options.fromIndex=risk.nowIndex]
 * @param {number} [options.horizonHours=72]
 * @param {number} [options.earliestHour=5] Local hour, inclusive.
 * @param {number} [options.latestHour=22] Local hour, exclusive (windows end by then).
 * @param {boolean} [options.includeNight=false]
 * @param {number} [options.maxResults=3]
 * @param {object} [options.fmt] Formatter for units in tips.
 * @param {number} [options.now] Extra: if given and more than half of the starting hour has already
 *   passed, the search starts at the next hour (so we never suggest a window that is nearly over).
 * @returns {{activity:object, windows:object[], bestLevel:number|null, noSafeWindow:boolean, consideredHours:number}}
 *   windows are best first and never overlap. bestLevel is null (and noSafeWindow false) when no window fits.
 *   Each window also has heatLevel and airLevel (its worst hour for each), so callers can tell which one
 *   makes it risky.
 */
export function findWindows(bundle, risk, profile, {
  activityId = 'walk',
  durationMinutes = 60,
  fromIndex = risk?.nowIndex ?? 0,
  horizonHours = 72,
  earliestHour = 5,
  latestHour = 22,
  includeNight = false,
  maxResults = 3,
  fmt,
  now,
} = {}) {
  const activity = ACTIVITIES.find((a) => a.id === activityId) || ACTIVITIES[0];
  const hours = Array.isArray(bundle?.hours) ? bundle.hours : [];
  const hourRisks = Array.isArray(risk?.hours) ? risk.hours : [];
  const total = Math.min(hours.length, hourRisks.length);
  const timeZone = bundle?.timezone || bundle?.place?.timezone || 'UTC';
  const f = fmt || makeFormatter({ timeZone });
  const minutes = isNum(durationMinutes) && durationMinutes > 0 ? durationMinutes : 60;
  const length = Math.max(1, Math.ceil(minutes / 60));
  const wbgtShift = vulnerability(profile).shift / 2;
  const comfortWbgt = COMFORT_WBGT_C - wbgtShift;

  let start = Math.min(total, Math.max(0, Math.floor(isNum(fromIndex) ? fromIndex : 0)));
  const startTs = hours[start]?.ts;
  if (isNum(now) && isNum(startTs) && now >= startTs + HALF_HOUR_MS && now < startTs + HOUR_MS) start += 1;
  const end = Math.min(total, start + Math.max(0, Math.floor(isNum(horizonHours) ? horizonHours : 72)));

  // 1. Judge every hour in range once.
  const slots = [];
  let consideredHours = 0;
  for (let i = start; i < end; i++) {
    const point = hours[i] || {};
    const hr = hourRisks[i];
    const hour = localParts(point.ts, timeZone)?.hour;
    const allowedTime = includeNight || (hour != null && hour >= earliestHour && hour < latestHour);
    const ok = Boolean(allowedTime && hr && isNum(hr.feelsLike)); // unknown weather is never "safe"
    if (ok) consideredHours += 1;
    const levels = ok ? levelsForActivity(hr, point, activity.exertion, wbgtShift) : { heat: 0, air: 0 };
    slots.push({
      ok,
      level: Math.max(levels.heat, levels.air),
      heatLevel: levels.heat,
      airLevel: levels.air,
      feels: ok ? hr.feelsLike : null,
      wbgt: ok && isNum(hr.wbgt) ? hr.wbgt : null,
      aqi: isNum(point.aqi) ? point.aqi : null,
      pollutant: isNum(point.aqi) ? point.aqiPollutant ?? null : null,
      uv: isNum(point.uv) ? point.uv : null,
    });
  }

  // 2. Every run of `length` allowed hours is a candidate.
  const candidates = [];
  for (let s = 0; s + length <= slots.length; s++) {
    const span = slots.slice(s, s + length);
    if (!span.every((slot) => slot.ok)) continue;
    let level = 0;
    let heatLevel = 0;
    let airLevel = 0;
    let maxFeels = null;
    let minFeels = null;
    let maxWbgt = null;
    let maxAqi = null;
    let aqiPollutant = null;
    let maxUv = null;
    let uvLoad = 0;
    for (const slot of span) {
      level = Math.max(level, slot.level);
      heatLevel = Math.max(heatLevel, slot.heatLevel);
      airLevel = Math.max(airLevel, slot.airLevel);
      maxFeels = maxOrNull(maxFeels, slot.feels);
      minFeels = minOrNull(minFeels, slot.feels);
      maxWbgt = maxOrNull(maxWbgt, slot.wbgt);
      if (slot.aqi != null && (maxAqi == null || slot.aqi > maxAqi)) aqiPollutant = slot.pollutant;
      maxAqi = maxOrNull(maxAqi, slot.aqi);
      maxUv = maxOrNull(maxUv, slot.uv);
      uvLoad += Math.max(0, (slot.uv ?? 0) - 5);
    }
    const heatExcess = maxWbgt == null ? 0 : Math.max(0, maxWbgt - comfortWbgt);
    const cold = minFeels == null ? 0 : Math.max(0, COLD_FEELS_C - minFeels);
    const score = level * 1000 + heatExcess * 10 + cold * 3 + uvLoad * 3 + (maxAqi ?? 0) / 25
      + s * WAIT_POINTS_PER_HOUR;
    const startIndex = start + s;
    const endIndex = startIndex + length - 1;
    candidates.push({
      startIndex,
      endIndex,
      startTs: hours[startIndex].ts,
      endTs: hours[endIndex].ts + HOUR_MS,
      level,
      heatLevel,
      airLevel,
      maxFeels,
      maxWbgt,
      maxAqi,
      aqiPollutant,
      maxUv,
      score: round2(score),
      tips: [],
    });
  }

  // 3. Best first (then earliest), skipping any that overlap one already chosen.
  candidates.sort((a, b) => a.score - b.score || a.startIndex - b.startIndex);
  const limit = Math.max(0, Math.floor(isNum(maxResults) ? maxResults : 3));
  const windows = [];
  for (const c of candidates) {
    if (windows.length >= limit) break;
    if (windows.some((w) => c.startIndex <= w.endIndex && w.startIndex <= c.endIndex)) continue;
    c.tips = windowTips(c, activity, f);
    windows.push(c);
  }

  const bestLevel = windows.length ? windows[0].level : null;
  return {
    activity,
    windows,
    bestLevel,
    noSafeWindow: bestLevel != null && bestLevel >= 3,
    consideredHours,
  };
}
