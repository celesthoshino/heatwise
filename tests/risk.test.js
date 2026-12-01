import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LEVELS, BASE_THRESHOLDS, DEFAULT_PROFILE, vulnerability, personalThresholds, heatLevelFromFeels, wbgtLevel,
  airLevel, uvLevel, computeRisk, hourIndexAt, coversTime, normalizeProfile,
} from '../js/risk.js';
import { feelsLikeC } from '../js/science.js';
import { makeFormatter, localParts } from '../js/format.js';
import { makeBundle, makeNormals, diurnal, perDay, daylightBell, hourIndexOf, profileWith, HOUR } from './helpers.js';

const NOON = (bundle, day) => bundle.hours[hourIndexOf(bundle, bundle.days[day].date, 12)].ts;

/**
 * One-day bundle where feels-like is set exactly: below 26.7 °C feels-like is the apparent temperature,
 * so with air at 20 °C each hour feels like `feels[hour]` (later hours feel like 20 °C).
 */
function feelsBundle(feels, extra = {}) {
  return makeBundle({ days: 1, tempCurve: 20, apparent: ({ hour }) => feels[hour] ?? 20, uv: 0, ...extra });
}

/* ------------------------------------------------------------------------------------------------
 * Constants and profile → thresholds
 * --------------------------------------------------------------------------------------------- */

test('LEVELS, BASE_THRESHOLDS and DEFAULT_PROFILE match the documented model', () => {
  assert.deepEqual(LEVELS.map((l) => [l.level, l.key, l.label]), [
    [0, 'low', 'Low'], [1, 'caution', 'Caution'], [2, 'high', 'High'], [3, 'very-high', 'Very high'], [4, 'extreme', 'Extreme'],
  ]);
  assert.deepEqual({ ...BASE_THRESHOLDS }, { caution: 26.7, high: 32.2, veryHigh: 39.4, extreme: 51.7 });
  assert.deepEqual({ ...DEFAULT_PROFILE, conditions: [...DEFAULT_PROFILE.conditions] }, {
    name: '', ageGroup: 'adult', pregnant: false, conditions: [], medications: false,
    homeCooling: 'ac', livesAlone: false, outdoorWork: false, acclimatized: true,
  });
});

test('vulnerability: a default adult has no points', () => {
  const v = vulnerability(DEFAULT_PROFILE);
  assert.equal(v.points, 0);
  assert.equal(v.shift, 0);
  assert.deepEqual(v.factors, []);
  assert.equal(v.sensitiveAir, false);
  assert.deepEqual(v.airFactors, []);
  assert.deepEqual(vulnerability(undefined).factors, [], 'missing profile → default');
});

test('vulnerability: each factor has its documented label and points', () => {
  const only = (overrides) => vulnerability(profileWith(overrides)).factors;
  assert.deepEqual(only({ ageGroup: 'baby' }), [{ key: 'ageGroup', label: 'Child under 5', points: 2 }]);
  assert.deepEqual(only({ ageGroup: 'child' }), [{ key: 'ageGroup', label: 'Child 5–12', points: 1 }]);
  assert.deepEqual(only({ ageGroup: 'teen' }), []);
  assert.deepEqual(only({ ageGroup: 'older' }), [{ key: 'ageGroup', label: 'Age 65–74', points: 1 }]);
  assert.deepEqual(only({ ageGroup: 'senior' }), [{ key: 'ageGroup', label: 'Age 75+', points: 2 }]);
  assert.deepEqual(only({ pregnant: true }), [{ key: 'pregnant', label: 'Pregnancy', points: 1 }]);
  assert.deepEqual(only({ conditions: ['heart', 'kidney'] }), [{ key: 'conditions', label: 'Health condition', points: 1 }]);
  assert.deepEqual(only({ medications: true }), [{ key: 'medications', label: 'Medicines that affect heat tolerance', points: 1 }]);
  assert.deepEqual(only({ homeCooling: 'none' }), [{ key: 'homeCooling', label: 'No air-conditioning', points: 1 }]);
  assert.deepEqual(only({ homeCooling: 'fan' }), [{ key: 'homeCooling', label: 'Fan only', points: 0.5 }]);
  assert.deepEqual(only({ acclimatized: false }), [{ key: 'acclimatized', label: 'Not used to the heat yet', points: 1 }]);
  assert.deepEqual(only({ livesAlone: true }), [{ key: 'livesAlone', label: 'Lives alone', points: 0.5 }]);
  assert.deepEqual(only({ ageGroup: 'baby', pregnant: true }).map((f) => f.key), ['ageGroup'], 'pregnancy ignored for young children');
});

test('vulnerability: points are capped at 3 (shift 4.5 °C)', () => {
  const v = vulnerability(profileWith({
    ageGroup: 'older', conditions: ['diabetes'], medications: true, homeCooling: 'none', acclimatized: false,
  }));
  assert.equal(v.totalPoints, 5);
  assert.equal(v.points, 3);
  assert.equal(v.shift, 4.5);
  assert.equal(vulnerability(profileWith({ homeCooling: 'fan', livesAlone: true })).shift, 1.5);
});

test('vulnerability: air sensitivity (age, pregnancy, heart or lung condition, outdoor work)', () => {
  const air = (overrides) => vulnerability(profileWith(overrides));
  assert.equal(air({}).sensitiveAir, false);
  assert.equal(air({ conditions: ['diabetes'] }).sensitiveAir, false, 'diabetes alone is not an air risk group');
  for (const ageGroup of ['baby', 'child', 'teen', 'older', 'senior']) assert.equal(air({ ageGroup }).sensitiveAir, true, ageGroup);
  assert.deepEqual(air({ pregnant: true }).airFactors, ['Pregnancy']);
  assert.deepEqual(air({ conditions: ['heart'] }).airFactors, ['Heart condition']);
  assert.deepEqual(air({ conditions: ['lung'] }).airFactors, ['Lung condition']);
  assert.deepEqual(air({ outdoorWork: true }).airFactors, ['Works or exercises outdoors']);
});

test('personalThresholds: 1.5 °C per point and the 24 °C caution floor', () => {
  assert.deepEqual(personalThresholds(DEFAULT_PROFILE),
    { caution: 26.7, high: 32.2, veryHigh: 39.4, extreme: 51.7, shift: 0, points: 0 });
  assert.deepEqual(personalThresholds(profileWith({ homeCooling: 'fan', livesAlone: true })),
    { caution: 25.2, high: 30.7, veryHigh: 37.9, extreme: 50.2, shift: 1.5, points: 1 });
  assert.deepEqual(personalThresholds(profileWith({ ageGroup: 'senior' })),
    { caution: 24, high: 29.2, veryHigh: 36.4, extreme: 48.7, shift: 3, points: 2 }, '23.7 → floor 24');
  assert.deepEqual(personalThresholds(profileWith({ ageGroup: 'senior', homeCooling: 'none', livesAlone: true })),
    { caution: 24, high: 27.7, veryHigh: 34.9, extreme: 47.2, shift: 4.5, points: 3 });
});

test('normalizeProfile repairs missing and invalid fields', () => {
  const p = normalizeProfile({ ageGroup: 'martian', homeCooling: 'igloo', conditions: 'heart', acclimatized: undefined });
  assert.equal(p.ageGroup, 'adult');
  assert.equal(p.homeCooling, 'ac');
  assert.deepEqual(p.conditions, []);
  assert.equal(p.acclimatized, true);
});

/* ------------------------------------------------------------------------------------------------
 * Level functions
 * --------------------------------------------------------------------------------------------- */

test('heatLevelFromFeels: levels start exactly at each threshold', () => {
  const cases = [[26.69, 0], [26.7, 1], [32.19, 1], [32.2, 2], [39.39, 2], [39.4, 3], [51.69, 3], [51.7, 4], [60, 4], [-10, 0]];
  for (const [feels, level] of cases) assert.equal(heatLevelFromFeels(feels, BASE_THRESHOLDS), level, `${feels} °C`);
  assert.equal(heatLevelFromFeels(30), 1, 'standard thresholds by default');
  assert.equal(heatLevelFromFeels(null), 0);
  const senior = personalThresholds(profileWith({ ageGroup: 'senior' }));
  assert.equal(heatLevelFromFeels(24, senior), 1);
  assert.equal(heatLevelFromFeels(29.2, senior), 2);
});

test('wbgtLevel: moderate and heavy exertion bands, with a personal shift', () => {
  const moderate = [[22.9, 0], [23, 1], [26.9, 1], [27, 2], [30, 3], [33, 4]];
  const heavy = [[20.9, 0], [21, 1], [25, 2], [28, 3], [31, 4]];
  for (const [w, level] of moderate) assert.equal(wbgtLevel(w, 'moderate'), level, `moderate ${w}`);
  for (const [w, level] of heavy) assert.equal(wbgtLevel(w, 'heavy'), level, `heavy ${w}`);
  assert.equal(wbgtLevel(21.5, 'moderate', 1.5), 1, 'bands lowered by the shift');
  assert.equal(wbgtLevel(21.4, 'moderate', 1.5), 0);
  assert.equal(wbgtLevel(null, 'heavy'), 0);
});

test('airLevel: general public, sensitive groups and lung conditions', () => {
  const values = [0, 50, 51, 100, 101, 150, 151, 200, 201, 300, 301, 500];
  const general = values.map((aqi) => airLevel(aqi, DEFAULT_PROFILE));
  const sensitive = values.map((aqi) => airLevel(aqi, profileWith({ ageGroup: 'older' })));
  const lung = values.map((aqi) => airLevel(aqi, profileWith({ conditions: ['lung'] })));
  assert.deepEqual(general, [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
  assert.deepEqual(sensitive, [0, 0, 0, 0, 2, 2, 3, 3, 4, 4, 4, 4]);
  assert.deepEqual(lung, [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4, 4]);
  assert.equal(airLevel(120, profileWith({ outdoorWork: true })), 2, 'outdoor workers are sensitive');
  assert.equal(airLevel(120), 1, 'default profile');
  assert.equal(airLevel(null, DEFAULT_PROFILE), null);
});

test('uvLevel follows the WHO categories', () => {
  const cases = [[0, 0], [2.9, 0], [3, 1], [5.9, 1], [6, 2], [7.9, 2], [8, 3], [10.9, 3], [11, 4]];
  for (const [uv, level] of cases) assert.equal(uvLevel(uv), level, `UV ${uv}`);
  assert.equal(uvLevel(null), null);
});

/* ------------------------------------------------------------------------------------------------
 * computeRisk — hours
 * --------------------------------------------------------------------------------------------- */

test('computeRisk returns one HourRisk per hour and one DayRisk per day', () => {
  const bundle = makeBundle({ days: 3 });
  const risk = computeRisk(bundle, DEFAULT_PROFILE, { now: bundle.hours[30].ts });
  assert.equal(risk.hours.length, 72);
  assert.equal(risk.days.length, 3);
  assert.equal(risk.nowIndex, 30);
  risk.hours.forEach((hr, i) => {
    const h = bundle.hours[i];
    assert.equal(hr.ts, h.ts);
    assert.equal(hr.dayIndex, Math.floor(i / 24));
    assert.equal(hr.feelsLike, feelsLikeC(h));
    assert.equal(hr.wbgt, h.isDay ? hr.wbgtSun : hr.wbgtShade);
    assert.ok(hr.wbgtSun >= hr.wbgtShade);
    assert.equal(hr.level, Math.max(hr.heatLevel, hr.airLevel ?? 0));
  });
  assert.deepEqual(risk.profileSummary.thresholds, personalThresholds(DEFAULT_PROFILE));
});

test('computeRisk: hour levels at exact feels-like boundaries', () => {
  const bundle = feelsBundle([26.69, 26.7, 32.19, 32.2, 39.39, 39.4, 51.69, 51.7]);
  const risk = computeRisk(bundle, DEFAULT_PROFILE, { now: bundle.hours[0].ts });
  assert.deepEqual(risk.hours.slice(0, 8).map((h) => h.heatLevel), [0, 1, 1, 2, 2, 3, 3, 4]);
  assert.deepEqual(risk.hours.slice(0, 8).map((h) => h.driver), ['none', 'heat', 'heat', 'heat', 'heat', 'heat', 'heat', 'heat']);
});

test('computeRisk: the profile shifts personal thresholds (3-point cap, caution floor 24 °C)', () => {
  const bundle = feelsBundle([25.2, 24, 23.99, 27.7, 30.7]);
  const levels = (profile) => computeRisk(bundle, profile).hours.slice(0, 5).map((h) => h.heatLevel);
  assert.deepEqual(levels(DEFAULT_PROFILE), [0, 0, 0, 1, 1]);
  assert.deepEqual(levels(profileWith({ homeCooling: 'fan', livesAlone: true })), [1, 0, 0, 1, 2]);
  assert.deepEqual(levels(profileWith({ ageGroup: 'senior', homeCooling: 'none', livesAlone: true, medications: true })),
    [1, 1, 0, 2, 2], 'capped at 3 points: caution 24, high 27.7');

  const risk = computeRisk(bundle, profileWith({ ageGroup: 'senior', homeCooling: 'none' }));
  const profileReason = risk.hours[1].reasons.find((r) => r.code === 'profile');
  assert.ok(profileReason, 'explains why the personal level is higher');
  assert.equal(profileReason.effect, 1);
  assert.match(profileReason.text, /age 75\+, no air-conditioning/);
  assert.equal(risk.hours[3].reasons.find((r) => r.code === 'profile')?.effect, 1);
});

test('computeRisk: air levels for general, sensitive and lung profiles', () => {
  const aqi = [50, 51, 100, 101, 150, 151, 200, 201, 300, 301];
  const bundle = makeBundle({ days: 1, tempCurve: 20, aqi: ({ hour }) => aqi[hour] ?? 20 });
  const run = (profile) => computeRisk(bundle, profile).hours.slice(0, 10);
  const general = run(DEFAULT_PROFILE);
  assert.deepEqual(general.map((h) => h.airLevel), [0, 0, 0, 1, 1, 2, 2, 3, 3, 4]);
  assert.deepEqual(general.map((h) => h.level), [0, 0, 0, 1, 1, 2, 2, 3, 3, 4]);
  assert.deepEqual(general.map((h) => h.driver), ['none', 'none', 'none', 'air', 'air', 'air', 'air', 'air', 'air', 'air']);
  assert.deepEqual(run(profileWith({ ageGroup: 'older' })).map((h) => h.airLevel), [0, 0, 0, 2, 2, 3, 3, 4, 4, 4]);
  assert.deepEqual(run(profileWith({ conditions: ['lung'] })).map((h) => h.airLevel), [0, 1, 1, 2, 2, 3, 3, 4, 4, 4]);
  assert.deepEqual(run(profileWith({ outdoorWork: true })).map((h) => h.airLevel), [0, 0, 0, 2, 2, 3, 3, 4, 4, 4]);

  const sensitive = run(profileWith({ ageGroup: 'older' }));
  assert.ok(sensitive[3].reasons.some((r) => r.code === 'air-sensitive' && r.effect === 1));
  assert.ok(!general[3].reasons.some((r) => r.code === 'air-sensitive'));
  assert.ok(general[3].reasons.some((r) => r.code === 'air' && r.text === 'Air quality: Unhealthy for sensitive groups (AQI 101).'));
});

test('computeRisk: overall level is max(heat, air); ties go to heat', () => {
  const smoke = computeRisk(makeBundle({ days: 1, tempCurve: 20, aqi: 180 })).hours[12];
  assert.deepEqual([smoke.heatLevel, smoke.airLevel, smoke.level, smoke.driver], [0, 2, 2, 'air']);

  const tie = computeRisk(feelsBundle([33], { aqi: 160 })).hours[0];
  assert.deepEqual([tie.heatLevel, tie.airLevel, tie.level, tie.driver], [2, 2, 2, 'heat']);

  const airWins = computeRisk(feelsBundle([28], { aqi: 210 })).hours[0];
  assert.deepEqual([airWins.heatLevel, airWins.airLevel, airWins.level, airWins.driver], [1, 3, 3, 'air']);

  const calm = computeRisk(feelsBundle([20], { aqi: 20 })).hours[0];
  assert.deepEqual([calm.level, calm.driver], [0, 'none']);
});

test('computeRisk: null air quality and UV are handled everywhere', () => {
  const bundle = makeBundle({ days: 2, tempCurve: diurnal(22, 34), aqi: null, uv: null });
  const risk = computeRisk(bundle);
  for (const hr of risk.hours) {
    assert.equal(hr.airLevel, null);
    assert.equal(hr.uvLevel, null);
    assert.equal(hr.level, hr.heatLevel);
    assert.ok(hr.reasons.some((r) => r.code === 'air-none'));
  }
  for (const day of risk.days) {
    assert.equal(day.airLevel, null);
    assert.equal(day.aqiMax, null);
    assert.equal(day.aqiMaxTs, null);
    assert.equal(day.uvMax, null);
    assert.equal(day.uvLevel, null);
  }
});

test('computeRisk: outdoor work uses the WBGT level from 07:00 to 18:59', () => {
  const bundle = makeBundle({ days: 1, tempCurve: 28, humidity: 70, solar: daylightBell(900), wind: 0 });
  const office = computeRisk(bundle, DEFAULT_PROFILE);
  const worker = computeRisk(bundle, profileWith({ outdoorWork: true }));
  let raised = 0;
  worker.hours.forEach((hr, i) => {
    const hour = localParts(hr.ts, 'UTC').hour;
    const base = office.hours[i].heatLevel;
    const expected = hour >= 7 && hour < 19 ? Math.max(base, wbgtLevel(hr.wbgt, 'moderate', 0)) : base;
    assert.equal(hr.heatLevel, expected, `hour ${hour}`);
    if (hr.heatLevel > base) {
      raised++;
      assert.ok(hr.reasons.some((r) => r.code === 'work' && r.effect === 1), 'work reason');
    }
  });
  assert.ok(raised > 0, 'sunny midday work is riskier than the feels-like suggests');
  assert.equal(worker.hours[12].heatLevel, 2);
  assert.equal(office.hours[12].heatLevel, 1);

  // A senior worker's WBGT bands are lowered by half of their 3 °C shift.
  const senior = computeRisk(bundle, profileWith({ outdoorWork: true, ageGroup: 'senior' }));
  const hr = senior.hours[12];
  assert.ok(hr.heatLevel >= wbgtLevel(hr.wbgt, 'moderate', 1.5));
});

/* ------------------------------------------------------------------------------------------------
 * computeRisk — day adjustments
 * --------------------------------------------------------------------------------------------- */

const TYPICAL = { p10: 25, p25: 29, p50: 32, p75: 35, p90: 37, p95: 38, p99: 40, max: 42 };
const RARE = { p10: 15, p25: 18, p50: 21, p75: 24, p90: 28, p95: 33, p99: 35, max: 36 };

test('typical heat lowers the level by one for heat-adapted, low-vulnerability people', () => {
  const plain = computeRisk(makeBundle({ days: 1, tempCurve: diurnal(24, 34) }));
  const bundle = makeBundle({ days: 1, tempCurve: diurnal(24, 34), normals: makeNormals(TYPICAL) });
  const typical = computeRisk(bundle);
  assert.equal(plain.days[0].heatLevel, 2);
  assert.equal(typical.days[0].heatLevel, 1);
  assert.deepEqual(typical.days[0].adjustments.map((a) => [a.code, a.effect]), [['typical', -1]]);
  assert.equal(typical.days[0].anomaly, 'typical');
  typical.hours.forEach((hr, i) => {
    const before = plain.hours[i].heatLevel;
    assert.equal(hr.heatLevel, before >= 1 ? before - 1 : 0, `hour ${i}`);
  });
  assert.ok(typical.hours[15].reasons.some((r) => r.code === 'typical' && r.effect === -1));

  // Not for people who are not used to the heat, or who have 2+ points.
  assert.deepEqual(computeRisk(bundle, profileWith({ acclimatized: false })).days[0].adjustments, []);
  assert.deepEqual(computeRisk(bundle, profileWith({ ageGroup: 'senior' })).days[0].adjustments, []);
});

test('unusual heat (≥ local p95) raises the level by one and reports the percentile', () => {
  const plain = computeRisk(makeBundle({ days: 1, tempCurve: diurnal(24, 34) }));
  const risk = computeRisk(makeBundle({ days: 1, tempCurve: diurnal(24, 34), normals: makeNormals(RARE) }));
  const day = risk.days[0];
  assert.equal(day.percentile, 97);
  assert.equal(day.anomaly, 'unusual');
  assert.deepEqual(day.adjustments.map((a) => [a.code, a.effect]), [['unusual', 1]]);
  assert.equal(day.adjustments[0].text, 'Hotter than ~97% of days here at this time of year.');
  assert.equal(day.heatLevel, plain.days[0].heatLevel + 1);

  const record = computeRisk(makeBundle({ days: 1, tempCurve: diurnal(24, 34), normals: makeNormals({ ...RARE, max: 33.5 }) }));
  assert.equal(record.days[0].percentile, 100);
  assert.equal(record.days[0].anomaly, 'record');
  assert.equal(record.days[0].adjustments[0].text, 'Hotter than any day here at this time of year in 2016–2025.');
});

test('a hot spell adds one level from its 3rd day', () => {
  const hot = diurnal(22, 34);
  const risk = computeRisk(makeBundle({ days: 4, tempCurve: hot }));
  assert.deepEqual(risk.days.map((d) => d.streakDay), [1, 2, 3, 4]);
  assert.deepEqual(risk.days.map((d) => d.heatLevel), [2, 2, 3, 3]);
  assert.deepEqual(risk.days[2].adjustments.map((a) => a.code), ['streak']);
  assert.equal(risk.days[2].adjustments[0].text, 'Day 3 of a hot spell — heat stress builds up.');
  assert.deepEqual(risk.days[1].adjustments, []);

  const broken = computeRisk(makeBundle({ days: 4, tempCurve: perDay([hot, diurnal(15, 24), hot, hot]) }));
  assert.deepEqual(broken.days.map((d) => d.streakDay), [1, 0, 1, 2]);
  assert.ok(broken.days.every((d) => !d.adjustments.some((a) => a.code === 'streak')));
});

test('a warm night (low ≥ 24 °C) without A/C raises the next day', () => {
  const day0 = [18, 18, 18, 18, 18, 18, 20, 22, 24, 26, 28, 30, 32, 33, 34, 34, 33, 32, 30, 29, 28, 27, 26, 26];
  const day1 = [25, 25, 24.5, 24.5, 24, 24, 25, 26, 27, 28, 30, 31, 32, 33, 34, 34, 33, 32, 30, 29, 28, 27, 26, 26];
  const bundle = makeBundle({ days: 2, tempCurve: [day0, day1] });
  const fan = computeRisk(bundle, profileWith({ homeCooling: 'fan' }));
  assert.equal(fan.days[0].nightMin, 18);
  assert.equal(fan.days[1].nightMin, 24, '21:00 the day before → 07:00');
  assert.deepEqual(fan.days[0].adjustments, []);
  assert.deepEqual(fan.days[1].adjustments.map((a) => [a.code, a.effect]), [['warmNight', 1]]);
  assert.equal(fan.days[1].adjustments[0].text, 'Little relief the night before (low of 24°C).');

  const noAdjustment = computeRisk(makeBundle({ days: 2, tempCurve: [day0, day0] }), profileWith({ homeCooling: 'fan' }));
  assert.equal(fan.days[1].heatLevel, noAdjustment.days[1].heatLevel + 1);

  const ac = computeRisk(bundle, DEFAULT_PROFILE);
  assert.ok(!ac.days[1].adjustments.some((a) => a.code === 'warmNight'), 'A/C gives relief');

  const imperial = computeRisk(bundle, profileWith({ homeCooling: 'none' }), { fmt: makeFormatter({ units: 'imperial' }) });
  assert.equal(imperial.days[1].adjustments.find((a) => a.code === 'warmNight').text, 'Little relief the night before (low of 75°F).');
});

test('net day adjustment is clamped to +2 and levels stay within 0–4', () => {
  const bundle = makeBundle({ days: 3, tempCurve: diurnal(26, 38), normals: makeNormals({ ...RARE, p95: 30, p99: 32, max: 33 }) });
  const profile = profileWith({ homeCooling: 'none' });
  const thresholds = personalThresholds(profile);
  const risk = computeRisk(bundle, profile);
  const day2 = risk.days[2];
  assert.deepEqual(day2.adjustments.map((a) => a.code), ['unusual', 'streak', 'warmNight'], '+3 before clamping');
  assert.equal(day2.adjustment, 2);
  for (let i = day2.startIndex; i <= day2.endIndex; i++) {
    const base = heatLevelFromFeels(risk.hours[i].feelsLike, thresholds);
    assert.equal(risk.hours[i].heatLevel, base >= 1 ? Math.min(4, base + 2) : base, `hour ${i}`);
  }
  assert.equal(day2.heatLevel, 4);
  assert.ok(risk.hours.every((h) => h.heatLevel >= 0 && h.heatLevel <= 4 && h.level <= 4));
});

/* ------------------------------------------------------------------------------------------------
 * computeRisk — days, peak windows, heatwaves, now
 * --------------------------------------------------------------------------------------------- */

test('day aggregation: worst hour, feels-like and AQI peaks with their times, temperatures, UV', () => {
  const aqi = ({ hour, day }) => (day === 0 && hour === 17 ? 135 : 30 + hour);
  const bundle = makeBundle({ days: 2, tempCurve: diurnal(21, 33), aqi, uv: daylightBell(7) });
  const risk = computeRisk(bundle);
  const day = risk.days[0];
  const own = risk.hours.slice(0, 24);
  const top = own.reduce((best, h) => (h.feelsLike > best.feelsLike ? h : best));
  assert.equal(day.level, Math.max(...own.map((h) => h.level)));
  assert.equal(day.heatLevel, Math.max(...own.map((h) => h.heatLevel)));
  assert.equal(day.feelsMax, top.feelsLike);
  assert.equal(day.feelsMaxTs, top.ts);
  assert.equal(day.tempMax, bundle.days[0].tempMax);
  assert.equal(day.tempMin, bundle.days[0].tempMin);
  assert.equal(day.aqiMax, 135);
  assert.equal(day.aqiMaxTs, bundle.hours[17].ts);
  assert.equal(day.airLevel, 1);
  assert.equal(day.uvMax, bundle.days[0].uvMax);
  assert.equal(day.uvLevel, 2);
  assert.equal(day.date, bundle.days[0].date);
  assert.equal(day.ts, bundle.days[0].ts);
  assert.deepEqual([day.startIndex, day.endIndex], [0, 23]);
  assert.equal(risk.days[1].nightMin, Math.min(...bundle.hours.slice(21, 32).map((h) => h.temp)));
  assert.ok(Array.isArray(day.reasons) && day.reasons.length > 0, 'reasons of the worst hour');
});

test('peakWindow: contiguous High-or-above hours around the hottest hour', () => {
  const feels = [20, 20, 20, 20, 20, 20, 33, 33, 25, 20, 33, 34, 35, 36, 38, 35, 33, 30];
  const bundle = feelsBundle(feels);
  const day = computeRisk(bundle).days[0];
  assert.deepEqual(day.peakWindow, {
    startTs: bundle.hours[10].ts, endTs: bundle.hours[16].ts + HOUR, startIndex: 10, endIndex: 16,
  });
  assert.equal(computeRisk(feelsBundle([20, 30, 31])).days[0].peakWindow, null, 'no High hours → null');
});

test('heatwave: a future run of 3+ High days is reported with its peak', () => {
  const cool = diurnal(15, 24);
  const hot = diurnal(24, 35);
  const bundle = makeBundle({ days: 5, tempCurve: perDay([cool, cool, hot, hot, hot]) });
  const risk = computeRisk(bundle, DEFAULT_PROFILE, { now: NOON(bundle, 0) });
  const hw = risk.heatwave;
  assert.ok(hw, 'heatwave found');
  assert.equal(hw.startDate, bundle.days[2].date);
  assert.equal(hw.endDate, bundle.days[4].date);
  assert.equal(hw.days, 3);
  assert.equal(hw.ongoing, false);
  assert.equal(hw.startTs, bundle.days[2].ts);
  assert.equal(hw.endTs, bundle.days[4].ts + 24 * HOUR);
  assert.equal(hw.peakTs, bundle.hours[hourIndexOf(bundle, bundle.days[2].date, 15)].ts);
  assert.equal(hw.peakFeels, Math.max(...risk.hours.map((h) => h.feelsLike)));
});

test('heatwave: ongoing vs future vs none', () => {
  const cool = diurnal(15, 24);
  const hot = diurnal(24, 35);
  const future = makeBundle({ days: 5, tempCurve: perDay([cool, cool, hot, hot, hot]) });
  assert.equal(computeRisk(future, DEFAULT_PROFILE, { now: NOON(future, 3) }).heatwave.ongoing, true);

  const past = makeBundle({ days: 5, tempCurve: perDay([hot, hot, hot, cool, cool]) });
  assert.equal(computeRisk(past, DEFAULT_PROFILE, { now: NOON(past, 4) }).heatwave, null, 'already over');
  assert.equal(computeRisk(past, DEFAULT_PROFILE, { now: NOON(past, 1) }).heatwave.ongoing, true);

  const short = makeBundle({ days: 5, tempCurve: perDay([cool, cool, cool, hot, hot]) });
  assert.equal(computeRisk(short, DEFAULT_PROFILE, { now: NOON(short, 0) }).heatwave, null, 'two hot days are not enough');
});

test('heatwave: 2+ days above the local p95 also count', () => {
  // Highs of 30 °C feel like 29.7 °C (Caution) but are above this place's p95 of 28 °C.
  const normals = makeNormals({ p10: 10, p25: 14, p50: 18, p75: 22, p90: 26, p95: 28, p99: 31, max: 33 });
  const warm = diurnal(20, 30);
  const bundle = makeBundle({ days: 3, tempCurve: perDay([warm, warm, diurnal(12, 20)]), normals });
  const hw = computeRisk(bundle, DEFAULT_PROFILE, { now: NOON(bundle, 0) }).heatwave;
  assert.ok(hw);
  assert.equal(hw.days, 2);
  assert.equal(hw.ongoing, true);
  assert.equal(hw.startDate, bundle.days[0].date);

  const oneDay = makeBundle({ days: 3, tempCurve: perDay([warm, diurnal(12, 20), warm]), normals });
  assert.equal(computeRisk(oneDay, DEFAULT_PROFILE, { now: NOON(oneDay, 0) }).heatwave, null, 'the two days must be consecutive');
});

test('heatwave detection is environmental (standard adult), not personal', () => {
  const bundle = makeBundle({ days: 3, tempCurve: diurnal(22, 31) });
  const senior = computeRisk(bundle, profileWith({ ageGroup: 'senior' }), { now: NOON(bundle, 0) });
  assert.ok(senior.days.every((d) => d.heatLevel >= 2), 'High for the senior every day');
  assert.equal(senior.heatwave, null, 'but not a heatwave for a standard adult');
});

test('nowIndex is the hour containing now, clamped to the available hours', () => {
  const bundle = makeBundle({ days: 2 });
  const at = (now) => computeRisk(bundle, DEFAULT_PROFILE, { now }).nowIndex;
  assert.equal(at(bundle.hours[0].ts - 5 * HOUR), 0);
  assert.equal(at(bundle.hours[47].ts + 10 * HOUR), 47);
  assert.equal(at(bundle.hours[5].ts), 5);
  assert.equal(at(bundle.hours[5].ts + 59 * 60 * 1000), 5);
  assert.equal(hourIndexAt(bundle.hours, bundle.hours[6].ts), 6);
  assert.equal(hourIndexAt([], Date.now()), 0);
});

test('coversTime: false once a saved forecast has run out, so its last hour is never shown as "now"', () => {
  const bundle = makeBundle({ days: 2 });
  const last = bundle.hours[47].ts;
  assert.equal(coversTime(bundle.hours, bundle.hours[0].ts), true);
  assert.equal(coversTime(bundle.hours, last + 59 * 60 * 1000), true, 'the last hour lasts until it ends');
  assert.equal(coversTime(bundle.hours, last + HOUR), false);
  assert.equal(coversTime(bundle.hours, last + 9 * 24 * HOUR), false);
  assert.equal(coversTime(bundle.hours, bundle.hours[0].ts - 1), false, 'not before the first hour either');
  assert.equal(coversTime([], Date.now()), false);
  assert.equal(coversTime(null, Date.now()), false);
});

test('heatwave: ordinary days in the humid tropics are not a heatwave, unusual ones are', () => {
  // Heat index ≈ 43.5 °C (Very high) every afternoon.
  const run = (normals) => {
    const bundle = makeBundle({ days: 4, tempCurve: diurnal(26, 33), humidity: 70, normals });
    return computeRisk(bundle, DEFAULT_PROFILE, { now: NOON(bundle, 0) });
  };
  const usual = makeNormals({ p10: 30, p25: 31, p50: 32.5, p75: 34, p90: 35, p95: 35.5, p99: 36.5, max: 37 });
  const tropical = run(usual);
  assert.ok(tropical.days.every((d) => d.heatLevel >= 2 && d.percentile <= 75), 'High for you, but typical highs here');
  assert.equal(tropical.heatwave, null, 'no false heatwave alarm');

  assert.equal(run(null).heatwave?.days, 4, 'without local normals the absolute rule applies');
  const cooler = makeNormals({ p10: 27, p25: 28, p50: 29, p75: 30.5, p90: 31.5, p95: 34, p99: 35, max: 36 });
  assert.equal(run(cooler).heatwave?.days, 4, 'hotter than usual here (above p75): a heatwave');
});

test('an hour without temperature data takes the higher level of the nearest hours with data', () => {
  const temps = ({ hour }) => (hour === 13 || hour === 14 ? null : hour >= 10 && hour <= 18 ? 42 : 24);
  const bundle = makeBundle({ days: 1, tempCurve: temps, humidity: 40 });
  const risk = computeRisk(bundle);
  const at = (hour) => hourIndexOf(bundle, bundle.days[0].date, hour);
  const before = risk.hours[at(12)];
  const after = risk.hours[at(15)];
  assert.ok(before.heatLevel >= 3, `a dangerous afternoon (level ${before.heatLevel})`);
  for (const gap of [risk.hours[at(13)], risk.hours[at(14)]]) {
    assert.equal(gap.feelsLike, null);
    assert.equal(gap.heatLevel, Math.max(before.heatLevel, after.heatLevel), 'never "Low" because data is missing');
    assert.deepEqual([gap.level, gap.driver, gap.estimated], [gap.heatLevel, 'heat', true]);
    assert.equal(gap.reasons[0].code, 'no-data');
    assert.equal(gap.reasons[0].text, 'No temperature data for this hour. The level shown is from the nearest hours with data.');
  }
  assert.ok(risk.days[0].peakWindow.startIndex <= at(12) && risk.days[0].peakWindow.endIndex >= at(15), 'the peak runs through the gap');
  assert.ok(!risk.hours[at(12)].estimated, 'hours with data are not estimated');

  const empty = computeRisk(makeBundle({ days: 1, tempCurve: null }));
  assert.ok(empty.hours.every((h) => h.level === 0 && !h.estimated), 'no temperature data at all: nothing to go on');
});

/* ------------------------------------------------------------------------------------------------
 * Robustness, units, time zones, speed
 * --------------------------------------------------------------------------------------------- */

test('computeRisk never throws on missing or broken data', () => {
  for (const bundle of [null, undefined, {}, { hours: null, days: null }, { hours: [{}], days: [{}] }]) {
    const risk = computeRisk(bundle);
    assert.ok(Array.isArray(risk.hours) && Array.isArray(risk.days));
    assert.equal(risk.nowIndex, 0);
  }
  assert.equal(computeRisk(null).heatwave, null);

  const bundle = makeBundle({ days: 1, tempCurve: ({ hour }) => (hour === 3 ? null : 30), humidity: ({ hour }) => (hour === 4 ? null : 40) });
  const risk = computeRisk(bundle, { ageGroup: 'nonsense' });
  assert.equal(risk.hours[3].feelsLike, null);
  assert.equal(risk.hours[3].heatLevel, 1, 'a gap takes the level of the hours around it');
  assert.equal(risk.hours[3].estimated, true);
  assert.equal(risk.hours[3].reasons[0].code, 'no-data');
  assert.equal(risk.hours[4].feelsLike, 30, 'no humidity → apparent temperature');

  const noDays = computeRisk({ ...bundle, days: [] });
  assert.equal(noDays.days.length, 0);
  assert.ok(noDays.hours.every((h) => h.dayIndex === -1));
});

test('reasons are short, plain and use the formatter units', () => {
  const bundle = makeBundle({ days: 3, tempCurve: diurnal(25, 37), aqi: 120, normals: makeNormals(RARE) });
  const profile = profileWith({ ageGroup: 'older', homeCooling: 'fan', outdoorWork: true });
  const metric = computeRisk(bundle, profile);
  const imperial = computeRisk(bundle, profile, { fmt: makeFormatter({ units: 'imperial' }) });
  const texts = (risk) => [
    ...risk.hours.flatMap((h) => h.reasons),
    ...risk.days.flatMap((d) => d.adjustments),
  ];
  for (const r of texts(metric)) {
    assert.equal(typeof r.code, 'string');
    assert.ok([-1, 0, 1].includes(r.effect), `effect of ${r.code}`);
    assert.ok(r.text.length > 0 && r.text.length < 120, `short: ${r.text}`);
    assert.ok(!r.text.includes('°F'), `metric text: ${r.text}`);
  }
  for (const r of texts(imperial)) assert.ok(!r.text.includes('°C'), `imperial text: ${r.text}`);
  assert.ok(texts(imperial).some((r) => r.text.includes('°F')));
  assert.ok(texts(metric).some((r) => r.text.includes('°C')));
});

test('a London DST day has 23 hours and every hour maps to its local day', () => {
  const bundle = makeBundle({ days: 3, start: '2026-03-28', timeZone: 'Europe/London' });
  assert.equal(bundle.hours.length, 24 + 23 + 24);
  const risk = computeRisk(bundle, DEFAULT_PROFILE, { now: bundle.hours[30].ts });
  const day1 = risk.days[1];
  assert.equal(day1.endIndex - day1.startIndex + 1, 23);
  risk.hours.forEach((hr) => {
    assert.equal(risk.days[hr.dayIndex].date, localParts(hr.ts, 'Europe/London').dateKey);
  });
});

test('performance: computeRisk takes < 5 ms for 168 hours (average of 100 runs)', () => {
  const bundle = makeBundle({
    days: 7,
    tempCurve: perDay([diurnal(20, 30), diurnal(22, 33), diurnal(24, 36), diurnal(26, 39), diurnal(27, 41), diurnal(24, 35), diurnal(20, 29)]),
    aqi: ({ index }) => (index < 120 ? 40 + (index % 90) : null),
    uv: daylightBell(9),
    normals: makeNormals(RARE),
  });
  assert.equal(bundle.hours.length, 168);
  const profile = profileWith({ ageGroup: 'senior', homeCooling: 'fan', livesAlone: true, conditions: ['lung'], outdoorWork: true });
  const fmt = makeFormatter({ units: 'imperial', hour12: true });
  const now = bundle.hours[40].ts;
  for (let i = 0; i < 5; i++) computeRisk(bundle, profile, { now, fmt }); // warm up
  const start = performance.now();
  for (let i = 0; i < 100; i++) computeRisk(bundle, profile, { now, fmt });
  const average = (performance.now() - start) / 100;
  assert.ok(average < 5, `average ${average.toFixed(3)} ms`);
});
