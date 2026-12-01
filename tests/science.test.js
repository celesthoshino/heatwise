import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cToF, fToC, heatIndexC, wetBulbStullC, feelsLikeC, globeTempC, wbgtShadeC, wbgtSunC,
  aqiCategory, uvCategory, POLLUTANT_LABELS, AQI_CATEGORIES, UV_CATEGORIES,
} from '../js/science.js';

/** Fails with a readable message when |actual − expected| > tolerance. */
function assertNear(actual, expected, tolerance, label = '') {
  assert.ok(
    typeof actual === 'number' && Math.abs(actual - expected) <= tolerance,
    `${label} expected ${expected} ± ${tolerance}, got ${actual}`,
  );
}

/** Heat index with °F in and out, to compare with the NWS table. */
const heatIndexF = (tempF, rh) => cToF(heatIndexC(fToC(tempF), rh));

test('cToF / fToC convert and round-trip', () => {
  assert.equal(cToF(0), 32);
  assert.equal(cToF(100), 212);
  assert.equal(fToC(212), 100);
  assert.equal(fToC(32), 0);
  assertNear(fToC(cToF(37.3)), 37.3, 1e-9);
});

test('heat index matches the NWS heat index table within ±1.5 °F', () => {
  const table = [
    [90, 50, 95],
    [100, 40, 109],
    [96, 65, 121],
    [80, 40, 80],
    [86, 90, 105],
    [92, 70, 112],
    [104, 55, 137],
  ];
  for (const [tempF, rh, expected] of table) {
    assertNear(heatIndexF(tempF, rh), expected, 1.5, `${tempF} °F at ${rh} %:`);
  }
});

test('heat index applies the NWS dry-air and humid-air adjustments', () => {
  // Rothfusz alone gives 94.75 °F at 100 °F / 10 %; the dry-air adjustment subtracts 0.63 °F.
  assertNear(heatIndexF(100, 10), 94.12, 0.05, 'dry air:');
  // Rothfusz alone gives 105.28 °F at 86 °F / 90 %; the humid-air adjustment adds 0.10 °F.
  assertNear(heatIndexF(86, 90), 105.38, 0.05, 'humid air:');
});

test('heat index equals the air temperature below 26.7 °C', () => {
  assert.equal(heatIndexC(25, 90), 25);
  assert.equal(heatIndexC(26.69, 80), 26.69);
  assert.equal(heatIndexC(-5, 50), -5);
});

test('heat index rises with humidity in hot weather', () => {
  let previous = -Infinity;
  for (let rh = 20; rh <= 90; rh += 10) {
    const hi = heatIndexC(35, rh);
    assert.ok(hi > previous, `HI should rise with RH (at ${rh} %)`);
    previous = hi;
  }
});

test('heat index is null-safe', () => {
  assert.equal(heatIndexC(null, 50), null);
  assert.equal(heatIndexC(undefined, 50), null);
  assert.equal(heatIndexC(NaN, 50), null);
  assert.equal(heatIndexC(35, null), 35, 'unknown humidity → air temperature');
  assert.ok(Number.isFinite(heatIndexC(35, 150)), 'humidity above 100 % is clamped');
});

test('Stull wet-bulb: 20 °C at 50 % is 13.7 °C', () => {
  assertNear(wetBulbStullC(20, 50), 13.7, 0.15);
});

test('Stull wet-bulb never exceeds the air temperature and approaches it when saturated', () => {
  for (let t = -10; t <= 45; t += 5) {
    for (let rh = 5; rh <= 100; rh += 5) {
      assert.ok(wetBulbStullC(t, rh) <= t, `Tw ≤ T at ${t} °C, ${rh} %`);
    }
  }
  assertNear(wetBulbStullC(25, 100), 25, 0.5, 'saturated air:');
  assert.ok(wetBulbStullC(35, 20) < wetBulbStullC(35, 80), 'drier air → lower wet bulb');
});

test('Stull wet-bulb is null-safe', () => {
  assert.equal(wetBulbStullC(null, 50), null);
  assert.equal(wetBulbStullC(20, null), null);
  assert.equal(wetBulbStullC(20, NaN), null);
  assert.ok(Number.isFinite(wetBulbStullC(30, 0)), 'zero humidity stays finite');
});

test('feelsLikeC uses the heat index from 26.7 °C, otherwise the apparent temperature', () => {
  assert.equal(feelsLikeC({ temp: 20, humidity: 50, apparent: 18 }), 18);
  assert.equal(feelsLikeC({ temp: 20, humidity: 50, apparent: null }), 20);
  assert.equal(feelsLikeC({ temp: 20, humidity: 50 }), 20);
  assert.equal(feelsLikeC({ temp: 32, humidity: 60, apparent: 40 }), heatIndexC(32, 60));
  assert.equal(feelsLikeC({ temp: 26.7, humidity: 40, apparent: 30 }), heatIndexC(26.7, 40));
  assert.equal(feelsLikeC({ temp: 32, humidity: null, apparent: 34 }), 34, 'no humidity → apparent');
  assert.equal(feelsLikeC({ temp: 32, humidity: null, apparent: null }), 32);
});

test('feelsLikeC is null-safe', () => {
  assert.equal(feelsLikeC({ temp: null, humidity: 50, apparent: 30 }), 30);
  assert.equal(feelsLikeC({ temp: null, humidity: 50, apparent: null }), null);
  assert.equal(feelsLikeC({}), null);
  assert.equal(feelsLikeC(), null);
});

test('globeTempC follows the simplified energy balance', () => {
  assert.equal(globeTempC({ temp: 30, solar: 0, windSpeed: 2 }), 30);
  assert.equal(globeTempC({ temp: 30, solar: null, windSpeed: 2 }), 30);
  // Calm: v = 1 m/s → hc = 13.46 → ΔTg = 0.3 · 800 / 19.76
  assertNear(globeTempC({ temp: 30, solar: 800, windSpeed: 1 }), 30 + 240 / 19.76, 1e-9);
  assert.ok(globeTempC({ temp: 30, solar: 800, windSpeed: 6 }) < globeTempC({ temp: 30, solar: 800, windSpeed: 1 }),
    'wind cools the globe');
  assert.equal(globeTempC({ temp: 30, solar: 800, windSpeed: null }), globeTempC({ temp: 30, solar: 800, windSpeed: 0 }),
    'unknown wind counts as calm');
  assert.equal(globeTempC({ temp: null, solar: 800, windSpeed: 1 }), null);
});

test('wbgtShadeC = 0.7·Tw + 0.3·Ta, preferring the forecast wet bulb', () => {
  assertNear(wbgtShadeC({ temp: 30, humidity: 50, wetBulb: 25 }), 0.7 * 25 + 0.3 * 30, 1e-9);
  assertNear(wbgtShadeC({ temp: 30, humidity: 50 }), 0.7 * wetBulbStullC(30, 50) + 0.3 * 30, 1e-9);
  assert.equal(wbgtShadeC({ temp: 30, humidity: null, wetBulb: null }), null);
  assert.equal(wbgtShadeC({ temp: null, humidity: 50 }), null);
});

test('wbgtSunC matches the documented formula', () => {
  const temp = 35;
  const tw = 25;
  const v = Math.max(1, 0.75 * 2);
  const dTg = (0.3 * 800) / (13.46 * v ** 0.6 + 6.3);
  const expected = 0.7 * (tw + 0.1 * dTg) + 0.2 * (temp + dTg) + 0.1 * temp;
  assertNear(wbgtSunC({ temp, humidity: 40, wetBulb: tw, solar: 800, windSpeed: 2 }), expected, 1e-9);
});

test('WBGT in the sun is never below WBGT in the shade', () => {
  for (const temp of [15, 25, 30, 35, 40, 45]) {
    for (const humidity of [10, 30, 50, 70, 90]) {
      for (const solar of [0, 49, 50, 200, 600, 1000]) {
        for (const windSpeed of [0, 1, 3, 8, null]) {
          const sun = wbgtSunC({ temp, humidity, solar, windSpeed });
          const shade = wbgtShadeC({ temp, humidity });
          assert.ok(sun >= shade, `sun ${sun} < shade ${shade} at ${temp} °C ${humidity} % ${solar} W/m² ${windSpeed} m/s`);
        }
      }
    }
  }
});

test('wbgtSunC falls back to the shade value when solar < 50 W/m² or unknown', () => {
  const hour = { temp: 32, humidity: 55, windSpeed: 2 };
  const shade = wbgtShadeC(hour);
  assert.equal(wbgtSunC({ ...hour, solar: 49.9 }), shade);
  assert.equal(wbgtSunC({ ...hour, solar: null }), shade);
  assert.equal(wbgtSunC({ ...hour, solar: undefined }), shade);
  assert.ok(wbgtSunC({ ...hour, solar: 50 }) > shade);
  assert.equal(wbgtSunC({ temp: null, humidity: 50, solar: 800 }), null);
  assert.equal(wbgtSunC({}), null);
});

test('aqiCategory boundaries follow EPA AirNow', () => {
  const cases = [
    [0, 'good'], [50, 'good'], [50.4, 'good'], [51, 'moderate'], [100, 'moderate'], [101, 'usg'], [150, 'usg'],
    [151, 'unhealthy'], [200, 'unhealthy'], [201, 'very-unhealthy'], [300, 'very-unhealthy'], [301, 'hazardous'],
    [500, 'hazardous'], [999, 'hazardous'],
  ];
  for (const [aqi, key] of cases) assert.equal(aqiCategory(aqi).key, key, `AQI ${aqi}`);
  assert.deepEqual(aqiCategory(120), { index: 2, key: 'usg', label: 'Unhealthy for sensitive groups' });
  assert.deepEqual(aqiCategory(301), { index: 5, key: 'hazardous', label: 'Hazardous' });
  assert.equal(aqiCategory(null), null);
  assert.equal(aqiCategory(undefined), null);
  assert.equal(aqiCategory(NaN), null);
  assert.equal(AQI_CATEGORIES.length, 6);
});

test('uvCategory boundaries follow the WHO UV index', () => {
  const cases = [
    [0, 'low'], [2.9, 'low'], [3, 'moderate'], [5.9, 'moderate'], [6, 'high'], [7.9, 'high'],
    [8, 'very-high'], [10.9, 'very-high'], [11, 'extreme'], [14, 'extreme'],
  ];
  for (const [uv, key] of cases) assert.equal(uvCategory(uv).key, key, `UV ${uv}`);
  assert.deepEqual(uvCategory(8), { index: 3, key: 'very-high', label: 'Very high' });
  assert.equal(uvCategory(null), null);
  assert.equal(uvCategory(NaN), null);
  assert.equal(UV_CATEGORIES.length, 5);
});

test('POLLUTANT_LABELS has plain names for every pollutant key', () => {
  assert.deepEqual(POLLUTANT_LABELS, {
    pm2_5: 'fine particles (PM2.5)',
    pm10: 'coarse particles (PM10)',
    ozone: 'ozone',
    nitrogen_dioxide: 'nitrogen dioxide',
  });
});
