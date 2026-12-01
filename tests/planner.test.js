import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIVITIES, activityLevel, findWindows } from '../js/planner.js';
import { computeRisk, DEFAULT_PROFILE } from '../js/risk.js';
import { makeFormatter, localParts } from '../js/format.js';
import { makeBundle, diurnal, daylightBell, perDay, profileWith, hourIndexOf, HOUR } from './helpers.js';

/** Risk + planner result for a bundle, with "now" at the first hour unless given. */
function plan(bundle, options = {}, { profile = DEFAULT_PROFILE, now = bundle.hours[0].ts } = {}) {
  const risk = computeRisk(bundle, profile, { now });
  return { risk, result: findWindows(bundle, risk, profile, options) };
}

const localHour = (bundle, ts) => localParts(ts, bundle.timezone).hour;

test('ACTIVITIES match the documented list', () => {
  assert.deepEqual(ACTIVITIES.map((a) => [a.id, a.label, a.exertion, a.icon]), [
    ['walk', 'Walk or errands', 'light', 'walk'],
    ['kids', 'Kids playing outside', 'moderate', 'child'],
    ['garden', 'Gardening or yard work', 'moderate', 'leaf'],
    ['cycle', 'Bike ride', 'moderate', 'bike'],
    ['run', 'Run or sports', 'heavy', 'run'],
    ['work', 'Outdoor work shift', 'heavy', 'hardhat'],
  ]);
});

test('activityLevel: light uses the heat level; harder effort adds the WBGT level', () => {
  const hourRisk = { heatLevel: 1, airLevel: 0, wbgt: 28 };
  const hourPoint = { aqi: 20 };
  assert.equal(activityLevel(hourRisk, hourPoint, DEFAULT_PROFILE, 'light'), 1);
  assert.equal(activityLevel(hourRisk, hourPoint, DEFAULT_PROFILE, 'moderate'), 2, 'WBGT 28 is level 2 for moderate effort');
  assert.equal(activityLevel(hourRisk, hourPoint, DEFAULT_PROFILE, 'heavy'), 3, 'WBGT 28 is level 3 for heavy effort');
  // A senior's bands are 1.5 °C lower (half of a 3 °C shift).
  assert.equal(activityLevel({ ...hourRisk, wbgt: 26.5 }, hourPoint, profileWith({ ageGroup: 'senior' }), 'heavy'), 3);
  assert.equal(activityLevel({ ...hourRisk, wbgt: 26.5 }, hourPoint, DEFAULT_PROFILE, 'heavy'), 2);
});

test('activityLevel: unhealthy air (AQI > 100) counts one level more for exertion', () => {
  const hourRisk = { heatLevel: 0, airLevel: 1, wbgt: 15 };
  assert.equal(activityLevel(hourRisk, { aqi: 120 }, DEFAULT_PROFILE, 'light'), 1);
  assert.equal(activityLevel(hourRisk, { aqi: 120 }, DEFAULT_PROFILE, 'moderate'), 2);
  assert.equal(activityLevel(hourRisk, { aqi: 120 }, DEFAULT_PROFILE, 'heavy'), 2);
  assert.equal(activityLevel({ ...hourRisk, airLevel: 0 }, { aqi: 100 }, DEFAULT_PROFILE, 'heavy'), 0, 'AQI 100 is not > 100');
  assert.equal(activityLevel({ ...hourRisk, airLevel: 4 }, { aqi: 400 }, DEFAULT_PROFILE, 'heavy'), 4, 'capped at 4');
  assert.equal(activityLevel({ ...hourRisk, airLevel: null }, { aqi: null }, DEFAULT_PROFILE, 'heavy'), 0);
  assert.equal(activityLevel(null, null, DEFAULT_PROFILE, 'heavy'), 0, 'missing data');
});

test('findWindows picks the coolest allowed window first, then by score', () => {
  const bundle = makeBundle({ days: 3, tempCurve: diurnal(20, 34) });
  const { result } = plan(bundle, { horizonHours: 72 });
  assert.equal(result.activity.id, 'walk');
  assert.equal(result.windows.length, 3);
  assert.equal(result.windows[0].startIndex, hourIndexOf(bundle, bundle.days[0].date, 5), '05:00 is the coolest allowed hour');
  assert.equal(result.windows[0].level, 0);
  assert.equal(result.bestLevel, 0);
  assert.equal(result.noSafeWindow, false);
  for (let i = 1; i < result.windows.length; i++) {
    assert.ok(result.windows[i].score >= result.windows[i - 1].score, 'best first');
  }
  const w = result.windows[0];
  assert.equal(w.startTs, bundle.hours[w.startIndex].ts);
  assert.equal(w.endTs, bundle.hours[w.endIndex].ts + HOUR);
  for (const key of ['maxFeels', 'maxWbgt', 'score']) assert.equal(typeof w[key], 'number', key);
  assert.ok(Array.isArray(w.tips));
});

test('findWindows respects earliestHour and latestHour', () => {
  const bundle = makeBundle({ days: 3, tempCurve: diurnal(20, 34) });
  const { result } = plan(bundle, { earliestHour: 8, latestHour: 20, maxResults: 10, durationMinutes: 120 });
  assert.ok(result.windows.length > 0);
  for (const w of result.windows) {
    assert.ok(localHour(bundle, w.startTs) >= 8, 'starts at 08:00 or later');
    assert.ok(localHour(bundle, bundle.hours[w.endIndex].ts) <= 19, 'finished by 20:00');
  }
  assert.equal(localHour(bundle, result.windows[0].startTs), 8);
});

test('findWindows includes night hours only when asked', () => {
  // Warm enough at night that the coolest hour (03:00) is still the best one.
  const bundle = makeBundle({ days: 2, tempCurve: diurnal(27, 40, { minHour: 3 }), solar: 0 });
  const day = plan(bundle, { horizonHours: 24 }).result;
  const night = plan(bundle, { horizonHours: 24, includeNight: true }).result;
  assert.equal(localHour(bundle, day.windows[0].startTs), 5);
  assert.equal(localHour(bundle, night.windows[0].startTs), 3);
  assert.ok(night.consideredHours > day.consideredHours);
});

test('findWindows returns non-overlapping windows', () => {
  const bundle = makeBundle({ days: 3, tempCurve: diurnal(20, 34) });
  const { result } = plan(bundle, { durationMinutes: 120, maxResults: 6 });
  assert.equal(result.windows.length, 6);
  for (const w of result.windows) assert.equal(w.endIndex - w.startIndex, 1, '2-hour windows');
  for (let i = 0; i < result.windows.length; i++) {
    for (let j = i + 1; j < result.windows.length; j++) {
      const a = result.windows[i];
      const b = result.windows[j];
      assert.ok(a.endIndex < b.startIndex || b.endIndex < a.startIndex, `windows ${i} and ${j} overlap`);
    }
  }
});

test('durations round up to whole hours (30 min → 1 h window)', () => {
  const bundle = makeBundle({ days: 2 });
  const length = (durationMinutes) => {
    const w = plan(bundle, { durationMinutes }).result.windows[0];
    return { hours: w.endIndex - w.startIndex + 1, span: w.endTs - w.startTs };
  };
  assert.deepEqual(length(30), { hours: 1, span: HOUR });
  assert.deepEqual(length(60), { hours: 1, span: HOUR });
  assert.deepEqual(length(90), { hours: 2, span: 2 * HOUR });
  assert.deepEqual(length(240), { hours: 4, span: 4 * HOUR });
  assert.deepEqual(length(0), { hours: 1, span: HOUR }, 'invalid → 60 minutes');
});

test('unhealthy air bumps exertion activities and adds a mask tip', () => {
  const bundle = makeBundle({ days: 2, tempCurve: 20, aqi: 120 });
  const walk = plan(bundle, { activityId: 'walk' }).result;
  const run = plan(bundle, { activityId: 'run' }).result;
  assert.equal(walk.bestLevel, 1);
  assert.equal(run.bestLevel, 2);
  assert.ok(run.windows[0].tips.some((t) => t.includes('N95')));
  assert.ok(walk.windows[0].tips.includes(
    'Air quality is unhealthy for sensitive groups (AQI 120): keep it shorter and easier, and take more breaks.'));
  assert.equal(run.windows[0].maxAqi, 120);
  assert.equal(run.windows[0].aqiPollutant, 'pm2_5');
});

test('mask tips: only for fine particles (not ozone), and never for kids playing outside', () => {
  const tips = (pollutant, activityId) => plan(makeBundle({ days: 1, tempCurve: 20, aqi: 170, pollutant }), { activityId })
    .result.windows[0].tips;
  assert.ok(tips('pm2_5', 'walk').some((t) => t.startsWith('Smoke or fine particles: a well-fitted N95 mask helps')));
  assert.ok(!tips('ozone', 'walk').some((t) => t.includes('N95')), 'N95 masks do not filter ozone');
  assert.ok(!tips('pm2_5', 'kids').some((t) => /mask|N95/.test(t)), 'no masks for young children');
  assert.ok(tips('ozone', 'kids').some((t) => t.startsWith('Air quality is unhealthy (AQI 170)')));
});

test('cold days: a milder daytime hour, not the coldest one', () => {
  // Winter: −3 °C at 05:00, 5 °C at 15:00 (every hour is Low).
  const bundle = makeBundle({ days: 3, tempCurve: diurnal(-3, 5) });
  const from = hourIndexOf(bundle, bundle.days[0].date, 7);
  const { result } = plan(bundle, { fromIndex: from, horizonHours: 72 });
  const best = result.windows[0];
  assert.equal(best.level, 0);
  assert.equal(localParts(best.startTs, bundle.timezone).dateKey, bundle.days[0].date, 'today, not a later day');
  assert.ok(localHour(bundle, best.startTs) >= 12, `the afternoon, not dawn (got ${localHour(bundle, best.startTs)}:00)`);
});

test('sooner wins: an equal-level window today beats a slightly cooler one tomorrow', () => {
  // Humid tropics: Caution all day, tomorrow only half a degree cooler.
  const bundle = makeBundle({ days: 2, tempCurve: perDay([diurnal(28, 31), diurnal(27.5, 30.5)]), humidity: 75 });
  const from = hourIndexOf(bundle, bundle.days[0].date, 6);
  const { result } = plan(bundle, { fromIndex: from, horizonHours: 48, maxResults: 10 });
  const best = result.windows[0];
  assert.equal(best.level, 1);
  const tomorrow = result.windows.find((w) => localParts(w.startTs, bundle.timezone).dateKey === bundle.days[1].date);
  assert.ok(tomorrow && tomorrow.level === best.level && tomorrow.maxWbgt < best.maxWbgt, 'tomorrow has a cooler hour at the same level');
  assert.equal(localParts(best.startTs, bundle.timezone).dateKey, bundle.days[0].date, 'but today wins');
});

test('noSafeWindow when even the best window is Very high or worse', () => {
  const scorching = plan(makeBundle({ days: 2, tempCurve: 40 })).result;
  assert.ok(scorching.bestLevel >= 3);
  assert.equal(scorching.noSafeWindow, true);
  assert.ok(scorching.windows[0].tips[0].includes('indoor'));
  assert.equal(plan(makeBundle({ days: 2 })).result.noSafeWindow, false);
});

test('tips: shade and water for heavy effort (unit-aware), sunscreen when UV ≥ 3', () => {
  const bundle = makeBundle({ days: 1, tempCurve: diurnal(18, 24), uv: daylightBell(9) });
  const options = { activityId: 'run', earliestHour: 11, latestHour: 14 };
  const metric = plan(bundle, options).result.windows[0].tips;
  const imperial = plan(bundle, { ...options, fmt: makeFormatter({ units: 'imperial' }) }).result.windows[0].tips;
  assert.ok(metric.some((t) => t.includes('250 ml')), metric.join(' | '));
  assert.ok(imperial.some((t) => t.includes('8 oz')), imperial.join(' | '));
  assert.ok(metric.some((t) => t.includes('sunscreen')));

  const calmWalk = plan(makeBundle({ days: 1, tempCurve: 18, uv: 1 })).result.windows[0];
  assert.deepEqual(calmWalk.tips, [], 'nothing to warn about');
  const warmWalk = plan(makeBundle({ days: 1, tempCurve: 30, uv: 1, solar: 0 })).result.windows[0];
  assert.equal(warmWalk.level, 1);
  assert.deepEqual(warmWalk.tips, ['Bring water and take it easy.']);
});

test('harder activities are judged on WBGT in the sun', () => {
  const bundle = makeBundle({ days: 1, tempCurve: 28, humidity: 70, solar: daylightBell(900), wind: 0 });
  const at = (activityId) => plan(bundle, { activityId, earliestHour: 12, latestHour: 13 }).result.windows[0].level;
  assert.equal(at('walk'), 1, 'feels-like only');
  assert.equal(at('garden'), 2, 'moderate effort: WBGT ≈ 28.7 °C');
  assert.equal(at('run'), 3, 'heavy effort: WBGT ≈ 28.7 °C');
});

test('the search stays within [fromIndex, fromIndex + horizonHours)', () => {
  const bundle = makeBundle({ days: 3 });
  const { result } = plan(bundle, { fromIndex: 30, horizonHours: 12, maxResults: 10 });
  assert.ok(result.windows.length > 0);
  for (const w of result.windows) assert.ok(w.startIndex >= 30 && w.endIndex < 42);
  assert.equal(plan(bundle, { horizonHours: 24 }).result.consideredHours, 17, 'hours 05:00–21:00');
});

test('fromIndex defaults to risk.nowIndex', () => {
  const bundle = makeBundle({ days: 3 });
  const { risk, result } = plan(bundle, {}, { now: bundle.hours[40].ts });
  assert.equal(risk.nowIndex, 40);
  for (const w of result.windows) assert.ok(w.startIndex >= 40);
});

test('the optional now skips an hour that is already half over', () => {
  const bundle = makeBundle({ days: 2, tempCurve: 20, solar: 0 });
  const idx = hourIndexOf(bundle, bundle.days[0].date, 10);
  const first = (minutes) => plan(bundle, { fromIndex: idx, now: bundle.hours[idx].ts + minutes * 60000 }).result.windows[0];
  assert.equal(first(10).startIndex, idx);
  assert.equal(first(40).startIndex, idx + 1);
});

test('unknown activities fall back to walk; missing data gives no windows', () => {
  const bundle = makeBundle({ days: 1 });
  assert.equal(plan(bundle, { activityId: 'skydiving' }).result.activity.id, 'walk');
  assert.deepEqual(findWindows(null, null, DEFAULT_PROFILE), {
    activity: ACTIVITIES[0], windows: [], bestLevel: null, noSafeWindow: false, consideredHours: 0,
  });
  const gaps = makeBundle({ days: 1, tempCurve: null });
  assert.equal(plan(gaps).result.windows.length, 0, 'hours without temperature are never suggested');
});

test('windows say whether heat or air sets their level; smoky air alone gets no shade-and-water tip', () => {
  // Mild but smoky: the heat is Low, the air is what makes it risky.
  const smoky = plan(makeBundle({ days: 1, tempCurve: 18, uv: 1, aqi: 170 }), {}, { profile: profileWith({ ageGroup: 'senior' }) })
    .result.windows[0];
  assert.equal(smoky.heatLevel, 0);
  assert.equal(smoky.airLevel, smoky.level);
  assert.ok(smoky.level >= 2, `level ${smoky.level}`);
  assert.ok(!smoky.tips.some((t) => t.includes('shade')), smoky.tips.join(' | '));
  assert.ok(smoky.tips.some((t) => t.startsWith('Air quality is unhealthy (AQI 170)')));

  // Hot with clean air: heat sets the level and the shade-and-water tip stays.
  const hot = plan(makeBundle({ days: 1, tempCurve: 36, humidity: 40, aqi: 20 })).result.windows[0];
  assert.equal(hot.airLevel, 0);
  assert.equal(hot.heatLevel, hot.level);
  assert.ok(hot.level >= 2, `level ${hot.level}`);
  assert.ok(hot.tips.some((t) => t.startsWith('Take breaks in the shade')), hot.tips.join(' | '));
});
