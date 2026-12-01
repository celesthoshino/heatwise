import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doyIndex, buildNormals, tmaxPercentile, anomalyLabel } from '../js/climate.js';
import { makeNormals } from './helpers.js';

const FIELDS = ['p10', 'p25', 'p50', 'p75', 'p90', 'p95', 'p99', 'max'];

/** Daily series for whole years: value(dateKey, i) gives each day's tempMax. */
function dailySeries(firstYear, lastYear, value) {
  const dates = [];
  const tempMax = [];
  const tempMin = [];
  for (let t = Date.UTC(firstYear, 0, 1); t <= Date.UTC(lastYear, 11, 31); t += 86400000) {
    const dateKey = new Date(t).toISOString().slice(0, 10);
    const v = value(dateKey, dates.length);
    dates.push(dateKey);
    tempMax.push(v);
    tempMin.push(v == null ? null : v - 10);
  }
  return { dates, tempMax, tempMin };
}

/** Deterministic pseudo-random numbers (so tests are repeatable). */
function seededRandom(seed) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

test('doyIndex maps dates onto a 365-day calendar', () => {
  assert.equal(doyIndex('2021-01-01'), 0);
  assert.equal(doyIndex('2021-02-28'), 58);
  assert.equal(doyIndex('2021-03-01'), 59);
  assert.equal(doyIndex('2021-12-31'), 364);
  assert.equal(doyIndex('2024-02-29'), 58, 'Feb 29 → Feb 28');
  assert.equal(doyIndex('2024-03-01'), 59, 'leap years line up after February');
  assert.equal(doyIndex('2024-12-31'), 364);
  assert.equal(doyIndex('2021-07-01'), 181);
});

test('doyIndex rejects invalid input', () => {
  assert.equal(doyIndex('2021-13-01'), null);
  assert.equal(doyIndex('2021-04-31'), null);
  assert.equal(doyIndex('July 1'), null);
  assert.equal(doyIndex(null), null);
  assert.equal(doyIndex(undefined), null);
});

test('buildNormals returns 365 entries with the baseline and window', () => {
  const series = dailySeries(2016, 2025, () => 25);
  const normals = buildNormals(series, { windowDays: 15, baseline: [2016, 2025] });
  assert.equal(normals.tmax.length, 365);
  assert.deepEqual(normals.baseline, [2016, 2025]);
  assert.equal(normals.windowDays, 15);
  assert.equal(normals.tmax[181].n, 10 * 31, '10 years × 31 pooled days');
  assert.equal(normals.tmax[181].p50, 25);
});

test('buildNormals pools Feb 29 with Feb 28', () => {
  const normals = buildNormals(dailySeries(2016, 2025, () => 20), { baseline: [2016, 2025] });
  // 2016, 2020 and 2024 add a Feb 29 value to the Feb 28 bucket (index 58).
  assert.equal(normals.tmax[73].n, 313, 'Mar 15 window (58…88) includes the leap days');
  assert.equal(normals.tmax[74].n, 310, 'Mar 16 window (59…89) does not');
});

test('buildNormals percentiles are monotonic for every calendar day', () => {
  const random = seededRandom(42);
  const series = dailySeries(2016, 2025, (dateKey) => {
    const doy = doyIndex(dateKey);
    return 18 + 10 * Math.sin((2 * Math.PI * (doy - 100)) / 365) + (random() - 0.5) * 12;
  });
  const normals = buildNormals(series, { windowDays: 15 });
  for (let d = 0; d < 365; d++) {
    const entry = normals.tmax[d];
    assert.ok(entry, `day ${d} has normals`);
    for (let i = 1; i < FIELDS.length; i++) {
      assert.ok(entry[FIELDS[i]] >= entry[FIELDS[i - 1]], `day ${d}: ${FIELDS[i]} ≥ ${FIELDS[i - 1]}`);
    }
  }
});

test('buildNormals window wraps around New Year', () => {
  // Each day's value is its own calendar index, so pooled values show which days were used.
  const series = dailySeries(2016, 2025, (dateKey) => doyIndex(dateKey));
  const normals = buildNormals(series, { windowDays: 15, baseline: [2016, 2025] });
  const jan1 = normals.tmax[0];
  assert.equal(jan1.n, 310, 'a full 31-day window on Jan 1');
  assert.equal(jan1.max, 364, 'Dec 31 is pooled into Jan 1');
  assert.equal(jan1.p10, 3, 'early January is pooled too');
  const dec31 = normals.tmax[364];
  assert.equal(dec31.n, 310);
  assert.equal(dec31.max, 364);
  assert.equal(dec31.p10, 3, 'early January is pooled into Dec 31 (without wrapping it would be ~350)');
});

test('buildNormals skips nulls and years outside the baseline', () => {
  const series = dailySeries(2014, 2025, (dateKey) => (dateKey.endsWith('-07-01') ? null : 25));
  const normals = buildNormals(series, { baseline: [2016, 2025] });
  assert.equal(normals.tmax[181].n, 300, '31 days × 10 years minus the 10 missing Jul 1 values');

  const derived = buildNormals(series, {});
  assert.deepEqual(derived.baseline, [2014, 2025], 'baseline derived from the data');
  assert.equal(derived.tmax[181].n, 12 * 30);
});

test('buildNormals handles empty and tiny inputs without throwing', () => {
  const empty = buildNormals({ dates: [], tempMax: [], tempMin: [] }, {});
  assert.equal(empty.tmax.length, 365);
  assert.ok(empty.tmax.every((e) => e === null));
  assert.equal(empty.baseline, null);

  const tiny = buildNormals({ dates: ['2020-07-01', '2020-07-02'], tempMax: [30, 31] }, {});
  assert.equal(tiny.tmax[181], null, 'too few values to describe a climate');
  assert.doesNotThrow(() => buildNormals(undefined, undefined));
});

test('tmaxPercentile interpolates through the stored percentiles', () => {
  // p10 20 · p25 23 · p50 26 · p75 29 · p90 32 · p95 34 · p99 37 · max 39
  const normals = makeNormals();
  const at = (v) => tmaxPercentile(normals, '2026-07-14', v);
  assert.equal(at(20), 10);
  assert.equal(at(26), 50);
  assert.equal(at(29), 75);
  assert.equal(at(24.5), 37.5, 'halfway between p25 and p50');
  assert.equal(at(33), 92.5, 'halfway between p90 and p95');
  assert.equal(at(35.5), 97);
  assert.equal(at(38), 99.5);
});

test('tmaxPercentile extremes: below p10 scales to 0, at or above max is 100', () => {
  const normals = makeNormals();
  const at = (v) => tmaxPercentile(normals, '2026-07-14', v);
  assert.equal(at(39), 100);
  assert.equal(at(45), 100);
  assert.equal(at(15), 5, '5 °C below p10');
  assert.equal(at(10), 0, '10 °C below p10');
  assert.equal(at(-5), 0, 'clamped at 0');
  let previous = -1;
  for (let v = 5; v <= 42; v += 0.25) {
    const p = at(v);
    assert.ok(p >= previous, `monotonic at ${v}`);
    previous = p;
  }
});

test('tmaxPercentile returns null without usable normals', () => {
  assert.equal(tmaxPercentile(null, '2026-07-14', 30), null);
  assert.equal(tmaxPercentile(makeNormals(), '2026-07-14', null), null);
  assert.equal(tmaxPercentile(makeNormals(), 'not-a-date', 30), null);
  assert.equal(tmaxPercentile(makeNormals(() => null), '2026-07-14', 30), null);
  assert.equal(tmaxPercentile({ tmax: [] }, '2026-07-14', 30), null);
});

test('tmaxPercentile uses the Feb 28 normals on Feb 29', () => {
  const normals = makeNormals((doy) => ({ p10: doy, p25: doy + 2, p50: doy + 4, p75: doy + 6, p90: doy + 8,
    p95: doy + 9, p99: doy + 10, max: doy + 11, n: 310 }));
  assert.equal(tmaxPercentile(normals, '2024-02-29', 62), tmaxPercentile(normals, '2023-02-28', 62));
  assert.equal(tmaxPercentile(normals, '2024-02-29', 62), 50);
});

test('anomalyLabel boundaries', () => {
  const cases = [
    [0, 'typical'], [75, 'typical'], [75.1, 'warm'], [90, 'warm'], [90.1, 'hot for here'], [94.9, 'hot for here'],
    [95, 'unusual'], [98.9, 'unusual'], [99, 'very unusual'], [99.9, 'very unusual'], [100, 'record'],
  ];
  for (const [p, label] of cases) assert.equal(anomalyLabel(p), label, `percentile ${p}`);
  assert.equal(anomalyLabel(null), null);
  assert.equal(anomalyLabel(NaN), null);
});
