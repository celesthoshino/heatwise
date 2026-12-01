/**
 * HeatWise · risk.js — the personal heat & air risk engine.
 *
 * THE MODEL IN ONE SCREEN (full detail in METHODOLOGY.md; plain words in Learn → "How HeatWise works")
 *
 *  1. Feels-like. From 26.7 °C (80 °F) up we use the US National Weather Service heat index (air
 *     temperature + humidity). Below that we use Open-Meteo's apparent temperature. The number we show
 *     is the number we judge.
 *  2. Personal thresholds. Start from the NWS heat-index bands: Caution 26.7 °C, High 32.2 °C, Very high
 *     39.4 °C, Extreme 51.7 °C. Each vulnerability point lowers every band by 1.5 °C. Points: age (baby 2,
 *     child 1, 65–74 1, 75+ 2), pregnancy 1, a chronic condition 1, medicines that affect heat tolerance 1, no A/C 1
 *     (fan only 0.5), not used to the heat 1, living alone 0.5. The total is capped at 3 points (4.5 °C),
 *     and Caution never drops below 24 °C.
 *  3. Local climate and build-up (inspired by the NWS HeatRisk product). For every hour that is already
 *     at Caution or above:
 *       −1 on a day that is typical for this place and season (heat-adapted people with < 2 points);
 *       +1 on a day hotter than 95 % of local days for the date;
 *       +1 from the 3rd day in a row at High or above (heat stress builds up);
 *       +1 after a warm night before the day (low ≥ 24 °C) without air-conditioning (no overnight recovery).
 *     The net change is kept within −1…+2.
 *  4. Outdoor work. From 07:00 to 18:59 a worker's level is at least the WBGT (heat stress) level for
 *     moderate work. Bands are adapted from the Japan Sport Association heat-illness guidance (in line
 *     with ACSM ranges), lowered by half the personal shift.
 *  5. Air. US EPA AirNow AQI bands. Sensitive groups (children, teens, older adults, pregnancy, heart or
 *     lung disease, outdoor workers) reach each level one band earlier.
 *  6. UV (WHO categories) is reported and advised on, but it does not change the overall level, because
 *     shade and sunscreen deal with it.
 *  Overall hour level = max(heat, air). Day level = the day's worst hour.
 *
 * REFERENCES
 *  - NWS heat index: https://www.weather.gov/safety/heat-index
 *    and https://www.wpc.ncep.noaa.gov/html/heatindex_equation.shtml
 *  - NWS HeatRisk (inspiration for the climate-relative and build-up adjustments):
 *    https://www.wpc.ncep.noaa.gov/heatrisk/
 *  - Japan Sport Association, guidelines for preventing heat illness during sport (WBGT bands).
 *  - US EPA AirNow, AQI basics: https://www.airnow.gov/aqi/aqi-basics/
 *  - WHO, UV index:
 *    https://www.who.int/news-room/questions-and-answers/item/radiation-the-ultraviolet-(uv)-index
 *
 * Pure module: no DOM, storage or device time zone. computeRisk() never throws on missing values, and
 * it is fast (well under 5 ms for a 168-hour forecast).
 */

import { feelsLikeC, wbgtShadeC, wbgtSunC, aqiCategory, HEAT_INDEX_MIN_C } from './science.js';
import { doyIndex, tmaxPercentile, anomalyLabel } from './climate.js';
import { localParts, makeFormatter, shiftDateKey } from './format.js';

/* ------------------------------------------------------------------------------------------------
 * Public constants
 * --------------------------------------------------------------------------------------------- */

/** The five risk levels, used everywhere (badges, colours via .risk-N classes, advice). */
export const LEVELS = Object.freeze([
  Object.freeze({ level: 0, key: 'low', label: 'Low' }),
  Object.freeze({ level: 1, key: 'caution', label: 'Caution' }),
  Object.freeze({ level: 2, key: 'high', label: 'High' }),
  Object.freeze({ level: 3, key: 'very-high', label: 'Very high' }),
  Object.freeze({ level: 4, key: 'extreme', label: 'Extreme' }),
]);

/** Standard feels-like thresholds in °C (NWS heat-index categories: 80, 90, 103 and 125 °F). */
export const BASE_THRESHOLDS = Object.freeze({ caution: 26.7, high: 32.2, veryHigh: 39.4, extreme: 51.7 });

/** A healthy adult, used to heat, with air-conditioning at home. */
export const DEFAULT_PROFILE = Object.freeze({
  name: '',
  ageGroup: 'adult',
  pregnant: false,
  conditions: Object.freeze([]),
  medications: false,
  homeCooling: 'ac',
  livesAlone: false,
  outdoorWork: false,
  acclimatized: true,
});

/* ------------------------------------------------------------------------------------------------
 * Model constants (METHODOLOGY.md, sections 2–9)
 * --------------------------------------------------------------------------------------------- */

const HOUR_MS = 3600 * 1000;
const SHIFT_PER_POINT = 1.5; // °C lower thresholds per vulnerability point
const MAX_POINTS = 3; // so the largest shift is 4.5 °C
const CAUTION_FLOOR = 24; // °C, Caution never starts below this
const WARM_NIGHT_C = 24; // a night whose low stays at or above this gives little relief
const NIGHT_START_HOUR = 21; // "the night" = 21:00 the day before …
const NIGHT_END_HOUR = 7; // … to 07:00 (inclusive)
const WORK_START_HOUR = 7; // outdoor-work hours: 07:00–18:59 local
const WORK_END_HOUR = 19;
const MIN_ADJUSTMENT = -1;
const MAX_ADJUSTMENT = 2;

/** WBGT (°C) at or above which each level (1–4) starts, by how hard people work. */
const WBGT_BANDS = Object.freeze({ moderate: [23, 27, 30, 33], heavy: [21, 25, 28, 31] });

/** Which threshold starts each heat level. */
const THRESHOLD_KEYS = [null, 'caution', 'high', 'veryHigh', 'extreme'];

const AGE_GROUPS = ['baby', 'child', 'teen', 'adult', 'older', 'senior'];
const HOME_COOLING = ['ac', 'fan', 'none'];

/** Heat vulnerability points and labels by age group (teens and adults: 0). */
const AGE_FACTORS = {
  baby: { points: 2, label: 'Child under 5' },
  child: { points: 1, label: 'Child 5–12' },
  older: { points: 1, label: 'Age 65–74' },
  senior: { points: 2, label: 'Age 75+' },
};

/** Age groups that are more sensitive to polluted air (EPA sensitive groups). */
const AIR_AGE_LABELS = {
  baby: 'Child under 5',
  child: 'Child 5–12',
  teen: 'Age 13–17',
  older: 'Age 65–74',
  senior: 'Age 75+',
};

/* ------------------------------------------------------------------------------------------------
 * Small helpers
 * --------------------------------------------------------------------------------------------- */

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const clampLevel = (x) => clamp(x, 0, 4);
const round2 = (x) => Math.round(x * 100) / 100;

/** 'Age 75+' → 'age 75+' so labels read naturally inside a sentence. */
const lowerFirst = (s) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const joinLabels = (labels) => labels.map(lowerFirst).join(', ');

// Reasons need a formatter. Reuse one per time zone when the caller does not pass `fmt`.
const defaultFormatters = new Map();
function defaultFormatter(timeZone) {
  let fmt = defaultFormatters.get(timeZone);
  if (!fmt) {
    fmt = makeFormatter({ timeZone });
    defaultFormatters.set(timeZone, fmt);
  }
  return fmt;
}

/* ------------------------------------------------------------------------------------------------
 * Profile → vulnerability → personal thresholds
 * --------------------------------------------------------------------------------------------- */

/**
 * Fill in missing or invalid profile fields with defaults (old or corrupted saved data is fine).
 * @param {object} [profile]
 * @returns {object} A complete, valid profile (a new object).
 */
export function normalizeProfile(profile) {
  const p = { ...DEFAULT_PROFILE, ...(profile && typeof profile === 'object' ? profile : {}) };
  return {
    ...p,
    name: typeof p.name === 'string' ? p.name : '',
    ageGroup: AGE_GROUPS.includes(p.ageGroup) ? p.ageGroup : 'adult',
    homeCooling: HOME_COOLING.includes(p.homeCooling) ? p.homeCooling : 'ac',
    conditions: Array.isArray(p.conditions) ? p.conditions.filter((c) => typeof c === 'string' && c) : [],
    pregnant: Boolean(p.pregnant) && p.ageGroup !== 'baby' && p.ageGroup !== 'child',
    medications: Boolean(p.medications),
    livesAlone: Boolean(p.livesAlone),
    outdoorWork: Boolean(p.outdoorWork),
    acclimatized: p.acclimatized !== false,
  };
}

/**
 * Heat vulnerability points and air sensitivity for a person.
 * @param {object} profile See DEFAULT_PROFILE.
 * @returns {{points:number, totalPoints:number, shift:number, factors:{key:string,label:string,points:number}[],
 *   sensitiveAir:boolean, airFactors:string[]}}
 *   points is capped at 3 (totalPoints is the uncapped sum); shift = 1.5 °C × points.
 *   factors[].key is the profile field responsible ('ageGroup', 'pregnant', 'conditions', 'medications',
 *   'homeCooling', 'acclimatized', 'livesAlone').
 */
export function vulnerability(profile) {
  const p = normalizeProfile(profile);
  const factors = [];
  const add = (key, label, points) => factors.push({ key, label, points });

  const age = AGE_FACTORS[p.ageGroup];
  if (age) add('ageGroup', age.label, age.points);
  if (p.pregnant) add('pregnant', 'Pregnancy', 1);
  if (p.conditions.length) add('conditions', 'Health condition', 1);
  if (p.medications) add('medications', 'Medicines that affect heat tolerance', 1);
  if (p.homeCooling === 'none') add('homeCooling', 'No air-conditioning', 1);
  else if (p.homeCooling === 'fan') add('homeCooling', 'Fan only', 0.5);
  if (!p.acclimatized) add('acclimatized', 'Not used to the heat yet', 1);
  if (p.livesAlone) add('livesAlone', 'Lives alone', 0.5);

  const totalPoints = factors.reduce((sum, f) => sum + f.points, 0);
  const points = Math.min(MAX_POINTS, totalPoints);

  const airFactors = [];
  if (AIR_AGE_LABELS[p.ageGroup]) airFactors.push(AIR_AGE_LABELS[p.ageGroup]);
  if (p.pregnant) airFactors.push('Pregnancy');
  if (p.conditions.includes('heart')) airFactors.push('Heart condition');
  if (p.conditions.includes('lung')) airFactors.push('Lung condition');
  if (p.outdoorWork) airFactors.push('Works or exercises outdoors');

  return {
    points,
    totalPoints,
    shift: round2(points * SHIFT_PER_POINT),
    factors,
    sensitiveAir: airFactors.length > 0,
    airFactors,
  };
}

/**
 * The person's own feels-like thresholds in °C.
 * @param {object} profile
 * @returns {{caution:number, high:number, veryHigh:number, extreme:number, shift:number, points:number}}
 */
export function personalThresholds(profile) {
  const { points, shift } = vulnerability(profile);
  return {
    caution: round2(Math.max(CAUTION_FLOOR, BASE_THRESHOLDS.caution - shift)),
    high: round2(BASE_THRESHOLDS.high - shift),
    veryHigh: round2(BASE_THRESHOLDS.veryHigh - shift),
    extreme: round2(BASE_THRESHOLDS.extreme - shift),
    shift,
    points,
  };
}

/* ------------------------------------------------------------------------------------------------
 * Level functions
 * --------------------------------------------------------------------------------------------- */

/**
 * Heat level from a feels-like temperature: the highest threshold reached.
 * @param {number|null} feelsC °C
 * @param {object} [thresholds=BASE_THRESHOLDS] e.g. from personalThresholds()
 * @returns {number} 0–4 (0 when the value is missing).
 */
export function heatLevelFromFeels(feelsC, thresholds = BASE_THRESHOLDS) {
  if (!isNum(feelsC)) return 0;
  const t = thresholds || BASE_THRESHOLDS;
  if (feelsC >= t.extreme) return 4;
  if (feelsC >= t.veryHigh) return 3;
  if (feelsC >= t.high) return 2;
  if (feelsC >= t.caution) return 1;
  return 0;
}

/**
 * Heat-stress level for physical activity from WBGT.
 * Bands (level 1/2/3/4 at or above): moderate 23/27/30/33 °C, heavy 21/25/28/31 °C.
 * @param {number|null} wbgtC °C
 * @param {'moderate'|'heavy'} [exertion='moderate'] Anything other than 'heavy' uses the moderate bands.
 * @param {number} [shift=0] °C to lower every band by (callers pass half the personal heat shift).
 * @returns {number} 0–4 (0 when the value is missing).
 */
export function wbgtLevel(wbgtC, exertion = 'moderate', shift = 0) {
  if (!isNum(wbgtC)) return 0;
  const bands = exertion === 'heavy' ? WBGT_BANDS.heavy : WBGT_BANDS.moderate;
  const s = isNum(shift) ? shift : 0;
  let level = 0;
  bands.forEach((start, i) => {
    if (wbgtC >= start - s) level = i + 1;
  });
  return level;
}

/** Air level from an AQI value with the sensitivity already worked out (fast path for computeRisk). */
function airLevelFor(aqi, sensitive, lung) {
  if (!isNum(aqi)) return null;
  const v = Math.round(aqi); // AQI is reported in whole numbers
  if (!sensitive) return v >= 301 ? 4 : v >= 201 ? 3 : v >= 151 ? 2 : v >= 101 ? 1 : 0;
  if (v >= 201) return 4;
  if (v >= 151) return 3;
  if (v >= 101) return 2;
  return lung && v >= 51 ? 1 : 0;
}

/**
 * Air-quality level for a person from the US AQI.
 * General public: 1 at ≥ 101, 2 at ≥ 151, 3 at ≥ 201, 4 at ≥ 301.
 * Sensitive groups: 2 at ≥ 101, 3 at ≥ 151, 4 at ≥ 201; a lung condition also gives 1 at ≥ 51.
 * @param {number|null} aqi
 * @param {object} [profile=DEFAULT_PROFILE]
 * @returns {number|null} 0–4, or null when the AQI is unknown.
 */
export function airLevel(aqi, profile = DEFAULT_PROFILE) {
  if (!isNum(aqi)) return null;
  const p = normalizeProfile(profile);
  return airLevelFor(aqi, vulnerability(p).sensitiveAir, p.conditions.includes('lung'));
}

/**
 * UV level (WHO categories): 1 at ≥ 3, 2 at ≥ 6, 3 at ≥ 8, 4 at ≥ 11.
 * Shown and advised on, but not part of the overall level.
 * @param {number|null} uv
 * @returns {number|null} 0–4, or null when unknown.
 */
export function uvLevel(uv) {
  if (!isNum(uv)) return null;
  if (uv >= 11) return 4;
  if (uv >= 8) return 3;
  if (uv >= 6) return 2;
  if (uv >= 3) return 1;
  return 0;
}

/**
 * Index of the hour that contains `ts` (binary search), clamped to the available hours.
 * Handy for moving "now" every minute without recomputing the risk.
 * @param {{ts:number}[]} hours Ascending hourly points.
 * @param {number} ts Epoch ms.
 * @returns {number} 0 … hours.length − 1 (0 for an empty list).
 */
export function hourIndexAt(hours, ts) {
  const n = Array.isArray(hours) ? hours.length : 0;
  if (!n || !isNum(ts)) return 0;
  if (!(ts > hours[0]?.ts)) return 0;
  if (ts >= hours[n - 1]?.ts) return n - 1;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (hours[mid].ts <= ts) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Does the forecast contain the hour of `ts`? hourIndexAt() clamps, so a saved forecast that has run out
 * (opened offline a week later) would otherwise show its last hour as "now".
 * @param {{ts:number}[]} hours Ascending hourly points.
 * @param {number} ts Epoch ms.
 * @returns {boolean} true when hours[0].ts ≤ ts < (last hour).ts + 1 h.
 */
export function coversTime(hours, ts) {
  const n = Array.isArray(hours) ? hours.length : 0;
  if (!n || !isNum(ts) || !isNum(hours[0]?.ts) || !isNum(hours[n - 1]?.ts)) return false;
  return ts >= hours[0].ts && ts < hours[n - 1].ts + HOUR_MS;
}

/* ------------------------------------------------------------------------------------------------
 * computeRisk — the whole forecast, hour by hour and day by day
 * --------------------------------------------------------------------------------------------- */

/**
 * Personal risk for every hour and day of a forecast bundle.
 * @param {object} bundle ForecastBundle (from js/api.js or js/replay.js).
 * @param {object} [profile=DEFAULT_PROFILE]
 * @param {{now?:number, fmt?:object}} [options] now: epoch ms. fmt: formatter from makeFormatter(),
 *   used for the units in reason texts (defaults to metric).
 * @returns {{profileSummary:object, nowIndex:number, hours:object[], days:object[], heatwave:object|null}}
 *   RiskResult. It also includes: day.startIndex/endIndex/peakIndex (hour indices),
 *   day.adjustment (net, clamped), day.reasons (reasons of the day's worst hour), adjustments[].text,
 *   peakWindow.startIndex/endIndex, heatwave.startDayIndex/endDayIndex/level.
 */
export function computeRisk(bundle, profile = DEFAULT_PROFILE, { now = Date.now(), fmt } = {}) {
  const person = normalizeProfile(profile);
  const vul = vulnerability(person);
  const thresholds = personalThresholds(person);
  const hoursIn = Array.isArray(bundle?.hours) ? bundle.hours : [];
  const daysIn = Array.isArray(bundle?.days) ? bundle.days : [];
  const timeZone = bundle?.timezone || bundle?.place?.timezone || 'UTC';

  const model = {
    person,
    vul,
    thresholds,
    timeZone,
    normals: bundle?.normals && Array.isArray(bundle.normals.tmax) ? bundle.normals : null,
    f: fmt || defaultFormatter(timeZone),
    lung: person.conditions.includes('lung'),
  };

  const base = hoursIn.map((hour) => assessHour(hour, model));
  const groups = groupByLocalDay(base, daysIn, timeZone);
  scoreDays(groups, base, daysIn, model);
  const hours = base.map((b) => finishHour(b, model));
  fillHeatGaps(hours, base);
  const days = daysIn.map((day, i) => summarizeDay(day, i, groups, hours, base, model));
  const nowKey = localParts(now, timeZone)?.dateKey ?? null;

  return {
    profileSummary: {
      points: vul.points,
      shift: vul.shift,
      factors: vul.factors,
      sensitiveAir: vul.sensitiveAir,
      airFactors: vul.airFactors,
      thresholds,
    },
    nowIndex: hourIndexAt(hoursIn, now),
    hours,
    days,
    heatwave: findHeatwave(groups, hours, daysIn, nowKey),
  };
}

/** Step 1 — physics and unadjusted levels for one hour. */
function assessHour(hour, model) {
  const h = hour && typeof hour === 'object' ? hour : {};
  const ts = isNum(h.ts) ? h.ts : null;
  const parts = localParts(ts, model.timeZone);
  const feels = feelsLikeC(h);
  const wbgtShade = wbgtShadeC(h);
  const wbgtSun = wbgtSunC(h);
  return {
    h,
    ts,
    dateKey: parts?.dateKey ?? null,
    localHour: parts?.hour ?? null,
    feels,
    wbgtShade,
    wbgtSun,
    wbgt: h.isDay === false ? wbgtShade : wbgtSun,
    heatBase: heatLevelFromFeels(feels, model.thresholds), // personal, before day adjustments
    heatEnv: heatLevelFromFeels(feels, BASE_THRESHOLDS), // standard adult, for heatwave detection
    air: airLevelFor(h.aqi, model.vul.sensitiveAir, model.lung),
    airGeneral: airLevelFor(h.aqi, false, false),
    uv: uvLevel(h.uv),
    group: null,
  };
}

/** Step 2 — split the (contiguous, ascending) hours into local calendar days. */
function groupByLocalDay(base, daysIn, timeZone) {
  const dayIndexByDate = new Map();
  daysIn.forEach((day, i) => {
    const key = typeof day?.date === 'string' ? day.date : localParts(day?.ts, timeZone)?.dateKey;
    if (key && !dayIndexByDate.has(key)) dayIndexByDate.set(key, i);
  });

  const groups = [];
  let current = null;
  base.forEach((b, i) => {
    if (!b.dateKey) return; // an hour without a timestamp belongs to no day
    if (!current || current.date !== b.dateKey) {
      const previous = groups[groups.length - 1];
      current = {
        date: b.dateKey,
        dayIndex: dayIndexByDate.get(b.dateKey) ?? -1,
        start: i,
        end: i,
        consecutive: Boolean(previous) && shiftDateKey(previous.date, 1) === b.dateKey,
      };
      groups.push(current);
    }
    current.end = i;
    b.group = current;
  });
  return groups;
}

/** Step 3 — day-level context: temperatures, warm nights, climate, streaks and the net adjustment. */
function scoreDays(groups, base, daysIn, model) {
  const { person, vul, normals } = model;

  groups.forEach((g, gi) => {
    const day = g.dayIndex >= 0 ? daysIn[g.dayIndex] : null;
    const previous = g.consecutive ? groups[gi - 1] : null;

    let hourlyMax = null;
    let hourlyMin = null;
    let nightMin = null;
    for (let i = g.start; i <= g.end; i++) {
      const t = base[i].h.temp;
      if (!isNum(t)) continue;
      hourlyMax = hourlyMax == null ? t : Math.max(hourlyMax, t);
      hourlyMin = hourlyMin == null ? t : Math.min(hourlyMin, t);
      if (base[i].localHour <= NIGHT_END_HOUR) nightMin = nightMin == null ? t : Math.min(nightMin, t);
    }
    if (previous) {
      for (let i = previous.start; i <= previous.end; i++) {
        const t = base[i].h.temp;
        if (isNum(t) && base[i].localHour >= NIGHT_START_HOUR) nightMin = nightMin == null ? t : Math.min(nightMin, t);
      }
    }
    g.tempMax = isNum(day?.tempMax) ? day.tempMax : hourlyMax;
    g.tempMin = isNum(day?.tempMin) ? day.tempMin : hourlyMin;
    g.nightMin = nightMin;

    // Local climate: how today's high compares with this place's normal highs for the date.
    const doy = doyIndex(g.date);
    const normal = doy == null ? null : normals?.tmax?.[doy] ?? null;
    const known = Boolean(normal) && isNum(g.tempMax);
    g.percentile = known ? tmaxPercentile(normals, g.date, g.tempMax) : null;
    g.unusual = known && g.tempMax >= normal.p95;
    const typicalHere = known && g.tempMax <= normal.p75;
    g.typicalHere = typicalHere; // whatever the profile (used for heatwaves)
    g.typical = typicalHere && person.acclimatized && vul.points < 2;
    const climateAdj = (g.typical ? -1 : 0) + (g.unusual ? 1 : 0);
    const climateAdjEnv = (typicalHere ? -1 : 0) + (g.unusual ? 1 : 0); // default profile: adapted, 0 points

    // Day levels after the climate adjustment (used for streaks and heatwaves).
    g.hasHeat = false;
    g.levelClimate = 0;
    g.levelEnv = 0;
    for (let i = g.start; i <= g.end; i++) {
      const b = base[i];
      if (b.heatBase >= 1) {
        g.hasHeat = true;
        g.levelClimate = Math.max(g.levelClimate, clampLevel(b.heatBase + climateAdj));
      }
      if (b.heatEnv >= 1) g.levelEnv = Math.max(g.levelEnv, clampLevel(b.heatEnv + climateAdjEnv));
    }
    g.climateAdj = climateAdj;
  });

  // Hot spells: count consecutive days at High or above (after the climate adjustment).
  let run = 0;
  groups.forEach((g) => {
    run = g.levelClimate >= 2 ? (g.consecutive ? run + 1 : 1) : 0;
    g.streakDay = run;
  });

  groups.forEach((g) => {
    g.streak = g.streakDay >= 3;
    g.warmNight = isNum(g.nightMin) && g.nightMin >= WARM_NIGHT_C && person.homeCooling !== 'ac';
    const raw = g.climateAdj + (g.streak ? 1 : 0) + (g.warmNight ? 1 : 0);
    g.net = clamp(raw, MIN_ADJUSTMENT, MAX_ADJUSTMENT);
    g.adjustments = g.hasHeat ? describeAdjustments(g, model) : [];
  });
}

/** Human-readable day adjustments (only for days with at least one hour at Caution or above). */
function describeAdjustments(g, { f, normals }) {
  const list = [];
  if (g.typical) list.push({ code: 'typical', effect: -1, text: 'Typical heat for this place and season.' });
  if (g.unusual) list.push({ code: 'unusual', effect: 1, text: unusualText(g.percentile, normals) });
  if (g.streak) list.push({ code: 'streak', effect: 1, text: `Day ${g.streakDay} of a hot spell — heat stress builds up.` });
  // The night *before* this day (21:00 → 07:00), not tonight: that is what the body had to recover.
  if (g.warmNight) list.push({ code: 'warmNight', effect: 1, text: `Little relief the night before (low of ${f.temp(g.nightMin)}).` });
  return list;
}

function unusualText(percentile, normals) {
  if (isNum(percentile) && percentile < 100) {
    return `Hotter than ~${Math.min(99, Math.round(percentile))}% of days here at this time of year.`;
  }
  const years = normals?.baseline;
  return Array.isArray(years) && years.length === 2
    ? `Hotter than any day here at this time of year in ${years[0]}–${years[1]}.`
    : 'Hotter than any recent day here at this time of year.';
}

/** Step 4 — final hour level: day adjustments, outdoor work, air, driver and reasons. */
function finishHour(b, model) {
  const g = b.group;
  let heat = b.heatBase;
  if (g && heat >= 1 && g.net) heat = clampLevel(heat + g.net);

  let workLevel = null;
  if (model.person.outdoorWork && b.localHour != null && b.localHour >= WORK_START_HOUR && b.localHour < WORK_END_HOUR) {
    const level = wbgtLevel(b.wbgt, 'moderate', model.vul.shift / 2);
    if (level > heat) {
      heat = level;
      workLevel = level;
    }
  }

  const air = b.air;
  const level = Math.max(heat, air ?? 0);
  let driver = 'none';
  if (level > 0) driver = heat >= (air ?? 0) ? 'heat' : 'air';

  return {
    ts: b.ts,
    dayIndex: g ? g.dayIndex : -1,
    feelsLike: b.feels,
    wbgtShade: b.wbgtShade,
    wbgtSun: b.wbgtSun,
    wbgt: b.wbgt,
    heatLevel: heat,
    airLevel: air,
    uvLevel: b.uv,
    level,
    driver,
    reasons: hourReasons(b, workLevel, model),
  };
}

/**
 * Step 4b — an hour without temperature data must never read as "Low" (green) in the middle of a hot
 * spell. It takes the higher heat level of the nearest hours with data on either side (conservative),
 * gets `estimated: true`, and its reasons say so. Without any temperature data there is nothing to go on.
 */
function fillHeatGaps(hours, base) {
  const n = hours.length;
  const nextKnown = new Array(n).fill(-1);
  for (let i = n - 1, next = -1; i >= 0; i--) {
    nextKnown[i] = next;
    if (base[i].feels != null) next = i;
  }
  let prevKnown = -1;
  for (let i = 0; i < n; i++) {
    if (base[i].feels != null) {
      prevKnown = i;
      continue;
    }
    const around = [prevKnown, nextKnown[i]].filter((k) => k >= 0).map((k) => hours[k].heatLevel);
    if (!around.length) continue;
    const hr = hours[i];
    const heat = Math.max(...around);
    const air = hr.airLevel ?? 0;
    hr.heatLevel = heat;
    hr.level = Math.max(heat, air);
    hr.driver = hr.level > 0 ? (heat >= air ? 'heat' : 'air') : 'none';
    hr.estimated = true;
    const note = hr.reasons.find((r) => r.code === 'no-data');
    if (note) note.text = 'No temperature data for this hour. The level shown is from the nearest hours with data.';
  }
}

/**
 * Short, plain explanations for one hour. effect: +1 raises the level, −1 lowers it, 0 is context.
 * Codes: feels, threshold, profile, typical, unusual, streak, warmNight, work, air, air-sensitive,
 * air-none, no-data. Day-adjustment codes match DayRisk.adjustments[].code, so views can de-duplicate.
 */
function hourReasons(b, workLevel, { f, thresholds, vul }) {
  const { h } = b;
  const reasons = [];

  if (b.feels == null) {
    reasons.push({ code: 'no-data', text: 'No temperature data for this hour.', effect: 0 });
  } else {
    let feels = `Feels like ${f.temp(b.feels)}`;
    if (isNum(h.temp) && h.temp >= HEAT_INDEX_MIN_C && isNum(h.humidity)) {
      feels += ` (air ${f.temp(h.temp)}, humidity ${f.percent(h.humidity)})`;
    } else if (isNum(h.temp)) {
      feels += ` (air ${f.temp(h.temp)})`;
    }
    reasons.push({ code: 'feels', text: `${feels}.`, effect: 0 });

    const shown = Math.max(1, b.heatBase); // below Caution, say where Caution starts
    reasons.push({
      code: 'threshold',
      text: `Your ${LEVELS[shown].label} level starts at ${f.temp(thresholds[THRESHOLD_KEYS[shown]])}.`,
      effect: 0,
    });

    if (b.heatBase > b.heatEnv) {
      reasons.push({
        code: 'profile',
        text: `Your personal levels are lower because of: ${joinLabels(vul.factors.map((x) => x.label))}.`,
        effect: 1,
      });
    }
    if (b.group && b.heatBase >= 1) {
      for (const a of b.group.adjustments) reasons.push({ code: a.code, text: a.text, effect: a.effect });
    }
  }

  if (workLevel != null) {
    reasons.push({ code: 'work', text: `Outdoor work: heat stress (WBGT) is about ${f.temp(b.wbgt)}.`, effect: 1 });
  }

  if (isNum(h.aqi)) {
    reasons.push({ code: 'air', text: `Air quality: ${aqiCategory(h.aqi).label} (AQI ${Math.round(h.aqi)}).`, effect: 0 });
    if ((b.air ?? 0) > (b.airGeneral ?? 0)) {
      reasons.push({ code: 'air-sensitive', text: `Polluted air affects you more: ${joinLabels(vul.airFactors)}.`, effect: 1 });
    }
  } else {
    reasons.push({ code: 'air-none', text: 'No air-quality forecast for this hour.', effect: 0 });
  }
  return reasons;
}

/** Step 5 — one DayRisk per bundle day. */
function summarizeDay(day, dayIndex, groups, hours, base, model) {
  const d = day && typeof day === 'object' ? day : {};
  const g = groups.find((x) => x.dayIndex === dayIndex) || null;

  let level = 0;
  let heatLevel = 0;
  let air = null;
  let feelsMax = null;
  let feelsMaxTs = null;
  let aqiMax = null;
  let aqiMaxTs = null;
  let hourlyUvMax = null;
  let worst = -1; // the day's worst hour: highest level, then highest feels-like

  if (g) {
    for (let i = g.start; i <= g.end; i++) {
      const hr = hours[i];
      const h = base[i].h;
      level = Math.max(level, hr.level);
      heatLevel = Math.max(heatLevel, hr.heatLevel);
      if (hr.airLevel != null) air = Math.max(air ?? 0, hr.airLevel);
      if (hr.feelsLike != null && (feelsMax == null || hr.feelsLike > feelsMax)) {
        feelsMax = hr.feelsLike;
        feelsMaxTs = hr.ts;
      }
      if (isNum(h.aqi) && (aqiMax == null || h.aqi > aqiMax)) {
        aqiMax = h.aqi;
        aqiMaxTs = hr.ts;
      }
      if (isNum(h.uv)) hourlyUvMax = Math.max(hourlyUvMax ?? 0, h.uv);
      const w = hours[worst];
      if (!w || hr.level > w.level || (hr.level === w.level && (hr.feelsLike ?? -Infinity) > (w.feelsLike ?? -Infinity))) {
        worst = i;
      }
    }
  }

  const date = typeof d.date === 'string' ? d.date : g?.date ?? null;
  const tempMax = g ? g.tempMax : isNum(d.tempMax) ? d.tempMax : null;
  const uvMax = isNum(d.uvMax) ? d.uvMax : hourlyUvMax;
  const percentileRaw = g ? g.percentile : tmaxPercentile(model.normals, date, tempMax);
  const percentile = isNum(percentileRaw) ? Math.round(percentileRaw * 10) / 10 : null;

  return {
    ts: isNum(d.ts) ? d.ts : g ? hours[g.start].ts : null,
    date,
    level,
    heatLevel,
    airLevel: air,
    uvLevel: uvLevel(uvMax),
    feelsMax,
    feelsMaxTs,
    tempMax,
    tempMin: g ? g.tempMin : isNum(d.tempMin) ? d.tempMin : null,
    nightMin: g ? g.nightMin : null,
    aqiMax,
    aqiMaxTs,
    uvMax,
    percentile,
    anomaly: anomalyLabel(percentile),
    adjustments: g ? g.adjustments.map((a) => ({ ...a })) : [],
    adjustment: g && g.hasHeat ? g.net : 0,
    streakDay: g ? g.streakDay : 0,
    peakWindow: g ? findPeakWindow(g, hours) : null,
    startIndex: g ? g.start : null,
    endIndex: g ? g.end : null,
    peakIndex: worst >= 0 ? worst : null,
    reasons: worst >= 0 ? hours[worst].reasons : [],
  };
}

/** The contiguous hours around the day's highest feels-like where the heat level is High (2) or more. */
function findPeakWindow(g, hours) {
  let peak = -1;
  for (let i = g.start; i <= g.end; i++) {
    const feels = hours[i].feelsLike;
    if (feels != null && (peak < 0 || feels > hours[peak].feelsLike)) peak = i;
  }
  if (peak < 0 || hours[peak].heatLevel < 2) return null;
  let s = peak;
  let e = peak;
  while (s - 1 >= g.start && hours[s - 1].heatLevel >= 2) s--;
  while (e + 1 <= g.end && hours[e + 1].heatLevel >= 2) e++;
  return { startTs: hours[s].ts, endTs: hours[e].ts + HOUR_MS, startIndex: s, endIndex: e };
}

/**
 * Step 6 — heatwave: an environmental signal judged for a standard adult (after the climate adjustment).
 * Either ≥ 3 days in a row at High or above that are not typical for the place (above the local p75, when
 * local normals are known), or ≥ 2 days in a row hotter than 95 % of local days and at Caution or above.
 * Returns the first such run that is ongoing or still ahead of `now`.
 * (A heatwave is unusual heat for the place. In the humid tropics the heat index reaches High on ordinary
 * days; those days still get their own levels, but they are not called a heatwave.)
 */
function findHeatwave(groups, hours, daysIn, nowKey) {
  const flagged = new Array(groups.length).fill(false);
  markRuns(groups, (g) => g.levelEnv >= 2 && !g.typicalHere, 3, flagged);
  markRuns(groups, (g) => g.unusual && g.levelEnv >= 1, 2, flagged);

  const dayStart = (g) => (g.dayIndex >= 0 && isNum(daysIn[g.dayIndex]?.ts) ? daysIn[g.dayIndex].ts : hours[g.start].ts);

  for (let i = 0; i < groups.length; i++) {
    if (!flagged[i]) continue;
    let j = i;
    while (j + 1 < groups.length && flagged[j + 1] && groups[j + 1].consecutive) j++;
    const first = groups[i];
    const last = groups[j];
    if (nowKey && last.date < nowKey) {
      i = j; // this one is already over
      continue;
    }

    let peakTs = null;
    let peakFeels = null;
    let level = 0;
    for (let k = first.start; k <= last.end; k++) {
      const feels = hours[k].feelsLike;
      if (feels != null && (peakFeels == null || feels > peakFeels)) {
        peakFeels = feels;
        peakTs = hours[k].ts;
      }
    }
    for (let k = i; k <= j; k++) level = Math.max(level, groups[k].levelEnv);
    const next = groups[j + 1];

    return {
      startTs: dayStart(first),
      endTs: next && next.consecutive ? dayStart(next) : hours[last.end].ts + HOUR_MS,
      startDate: first.date,
      endDate: last.date,
      days: j - i + 1,
      peakTs,
      peakFeels,
      ongoing: Boolean(nowKey) && first.date <= nowKey && nowKey <= last.date,
      startDayIndex: first.dayIndex,
      endDayIndex: last.dayIndex,
      level,
    };
  }
  return null;
}

/** Flag every day that belongs to a run of ≥ minLength consecutive days passing `test`. */
function markRuns(groups, test, minLength, flagged) {
  let start = -1;
  const close = (end) => {
    if (start >= 0 && end - start + 1 >= minLength) {
      for (let k = start; k <= end; k++) flagged[k] = true;
    }
    start = -1;
  };
  groups.forEach((g, i) => {
    if (!test(g)) {
      close(i - 1);
      return;
    }
    if (start >= 0 && !g.consecutive) close(i - 1);
    if (start < 0) start = i;
  });
  close(groups.length - 1);
}
