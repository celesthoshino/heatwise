/**
 * Tests for the data layer: js/api.js, js/geo.js and js/replay.js.
 * Network and storage are replaced with in-memory doubles. Raw API responses come from
 * tests/fixtures (Alice Springs, captured with `node tools/build-replays.mjs --fixtures`).
 */

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import {
  AIR_HOURLY, ATTRIBUTION, ENDPOINTS, FORECAST_DAILY, FORECAST_HOURLY,
  airQualityUrl, archiveDailyUrl, consecutiveDates, fetchJson, fetchLiveBundle, forecastUrl,
  getCachedBundle, isAbortError, loadLiveBundle, loadNormals, localMidnight, normalizeForecast,
  normalsFromInput, normalsInputFromArchive, pruneSavedData, zoneOffsetSeconds, zonedParts,
} from '../js/api.js';
import { locateMe, makePlaceId, placeLabel, searchPlaces } from '../js/geo.js';
import { REPLAY_PRESETS, getReplayPreset, loadReplay, formatReplayFact } from '../js/replay.js';
import { makeFormatter } from '../js/format.js';

const ROOT = new URL('../', import.meta.url);
const readJson = (relative) => JSON.parse(readFileSync(new URL(relative, ROOT), 'utf8'));
const FORECAST = readJson('tests/fixtures/forecast.json');
const AIR = readJson('tests/fixtures/air.json');
const GEOCODE = readJson('tests/fixtures/geocode.json');
const ARCHIVE = readJson('tests/fixtures/archive-daily.json');
const HAS_CLIMATE = existsSync(new URL('js/climate.js', ROOT));
// js/science.js (LOGIC) is optional here: it is only used to cross-check the replay peaks.
const science = existsSync(new URL('js/science.js', ROOT)) ? await import('../js/science.js').catch(() => null) : null;

const HOUR = 3600 * 1000;
const BUNDLE_KEY = 'heatwise:bundle:v1:-23.70,133.88';

/** The place the fixtures were captured for. */
const ALICE = Object.freeze({
  id: '-23.70,133.88',
  name: 'Alice Springs',
  admin1: 'Northern Territory',
  country: 'Australia',
  countryCode: 'AU',
  latitude: -23.7,
  longitude: 133.88,
  timezone: 'Australia/Darwin',
  source: 'search',
});

/* ---------------------------------------------------------------------------------------- */
/* Test doubles                                                                              */
/* ---------------------------------------------------------------------------------------- */

/** A minimal in-memory Web Storage. */
function createStorage() {
  const data = new Map();
  return {
    get length() { return data.size; },
    key: (i) => [...data.keys()][i] ?? null,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
    clear: () => data.clear(),
  };
}

function setGlobal(name, descriptor) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, ...descriptor });
  return () => {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else delete globalThis[name];
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Answers like the real APIs, from the fixtures. Pass `fail` to make some hosts fail. */
function fixtureFetch({ fail = [] } = {}) {
  return async (input) => {
    const url = new URL(String(input));
    if (fail.includes(url.hostname)) throw new TypeError('fetch failed');
    switch (url.hostname) {
      case 'api.open-meteo.com': return jsonResponse(FORECAST);
      case 'air-quality-api.open-meteo.com': return jsonResponse(AIR);
      case 'geocoding-api.open-meteo.com': return jsonResponse(GEOCODE);
      case 'archive-api.open-meteo.com': return jsonResponse(ARCHIVE);
      default: return jsonResponse({ error: true, reason: 'unexpected host' }, 404);
    }
  };
}

/** A fetch that never answers until it is aborted (for timeout tests). */
function hangingFetch(_url, { signal } = {}) {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason ?? new DOMException('aborted', 'AbortError')));
  });
}

/** Reads replay files from disk for file: URLs (Node's fetch does not support them). */
async function fileFetch(input) {
  const url = new URL(String(input));
  if (url.protocol !== 'file:') return jsonResponse({}, 404);
  try {
    return new Response(await readFile(fileURLToPath(url), 'utf8'), { status: 200 });
  } catch {
    return new Response('not found', { status: 404 });
  }
}

/** Minimal forecast JSON with `n` hours from `startSec`, for synthetic cases. */
function syntheticForecast({ startSec = 1767225600, n = 4, timezone = 'UTC', offset = 0, temps } = {}) {
  const time = Array.from({ length: n }, (_, i) => startSec + i * 3600);
  return {
    latitude: 10, longitude: 20, timezone, utc_offset_seconds: offset,
    hourly: {
      time,
      temperature_2m: temps ?? time.map(() => 30),
      relative_humidity_2m: time.map(() => 40),
      is_day: time.map(() => 1),
    },
  };
}

/* ---------------------------------------------------------------------------------------- */
/* Request URLs and time-zone helpers                                                        */
/* ---------------------------------------------------------------------------------------- */

describe('request URLs', () => {
  test('forecast request asks for the documented variables with the common parameters', () => {
    const url = new URL(forecastUrl(ALICE));
    assert.equal(url.origin + url.pathname, ENDPOINTS.forecast);
    assert.equal(url.searchParams.get('latitude'), '-23.70');
    assert.equal(url.searchParams.get('longitude'), '133.88');
    assert.deepEqual(url.searchParams.get('hourly').split(','), [...FORECAST_HOURLY]);
    assert.deepEqual(url.searchParams.get('daily').split(','), [...FORECAST_DAILY]);
    assert.equal(url.searchParams.get('forecast_days'), '7');
    assert.equal(url.searchParams.get('timezone'), 'auto');
    assert.equal(url.searchParams.get('timeformat'), 'unixtime');
    assert.equal(url.searchParams.get('wind_speed_unit'), 'ms');
  });

  test('air-quality and archive requests', () => {
    const air = new URL(airQualityUrl(ALICE));
    assert.equal(air.origin + air.pathname, ENDPOINTS.airQuality);
    assert.deepEqual(air.searchParams.get('hourly').split(','), [...AIR_HOURLY]);
    assert.equal(air.searchParams.get('forecast_days'), '7');

    const archive = new URL(archiveDailyUrl(ALICE, '2016-01-01', '2025-12-31'));
    assert.equal(archive.origin + archive.pathname, ENDPOINTS.archive);
    assert.equal(archive.searchParams.get('latitude'), '-23.7'); // 0.1° cell for the normals cache
    assert.equal(archive.searchParams.get('longitude'), '133.9');
    assert.equal(archive.searchParams.get('daily'), 'temperature_2m_max,temperature_2m_min');
  });

  test('attribution text is exact', () => {
    assert.equal(ATTRIBUTION, 'Weather data by Open-Meteo.com (CC BY 4.0). Contains modified Copernicus Climate Change Service and Atmosphere Monitoring Service information.');
  });
});

describe('time-zone helpers', () => {
  test('zoneOffsetSeconds handles DST, half-hour zones and unknown zones', () => {
    assert.equal(zoneOffsetSeconds(Date.UTC(2021, 5, 28, 12), 'America/Los_Angeles'), -25200);
    assert.equal(zoneOffsetSeconds(Date.UTC(2021, 11, 28, 12), 'America/Los_Angeles'), -28800);
    assert.equal(zoneOffsetSeconds(Date.UTC(2024, 4, 29, 12), 'Asia/Kolkata'), 19800);
    assert.equal(zoneOffsetSeconds(Date.UTC(2026, 11, 1), 'Australia/Darwin'), 34200);
    assert.equal(zoneOffsetSeconds(Date.UTC(2026, 11, 1), 'Not/AZone'), null);
  });

  test('localMidnight returns the true start of a local day', () => {
    assert.equal(localMidnight('2021-06-28', 'America/Los_Angeles'), Date.UTC(2021, 5, 28, 7));
    assert.equal(localMidnight('2026-11-02', 'America/Los_Angeles'), Date.UTC(2026, 10, 2, 8)); // after DST ends
    assert.equal(localMidnight('2026-12-01', 'Australia/Darwin'), Date.UTC(2026, 10, 30, 14, 30));
    assert.equal(localMidnight('2026-12-01', 'Not/AZone'), null);
  });

  test('localMidnight: where DST starts at midnight, the day starts at 01:00 (never on the day before)', () => {
    // 00:00 does not exist on these dates: clocks jump from 23:59:59 to 01:00.
    assert.equal(localMidnight('2026-09-06', 'America/Santiago'), Date.UTC(2026, 8, 6, 4)); // 01:00 −03
    assert.equal(localMidnight('2026-03-08', 'America/Havana'), Date.UTC(2026, 2, 8, 5)); // 01:00 −04
    assert.equal(localMidnight('2026-03-29', 'Asia/Beirut'), Date.UTC(2026, 2, 28, 22)); // 01:00 +03
    // The days around them, and a midnight fall-back (23:00–23:59 happens twice the evening before).
    assert.equal(localMidnight('2026-09-05', 'America/Santiago'), Date.UTC(2026, 8, 5, 4));
    assert.equal(localMidnight('2026-09-07', 'America/Santiago'), Date.UTC(2026, 8, 7, 3));
    assert.equal(localMidnight('2026-04-05', 'America/Santiago'), Date.UTC(2026, 3, 5, 4));
    for (const [date, zone] of [['2026-09-06', 'America/Santiago'], ['2026-03-08', 'America/Havana'], ['2026-04-05', 'America/Santiago']]) {
      const ts = localMidnight(date, zone);
      assert.equal(zonedParts(ts, zone).dateKey, date);
      assert.notEqual(zonedParts(ts - 1000, zone).dateKey, date, `${zone} ${date}: the first instant of the day`);
    }
  });

  test('zonedParts and consecutiveDates', () => {
    const parts = zonedParts(Date.UTC(2021, 5, 28, 22), 'America/Los_Angeles');
    assert.equal(parts.dateKey, '2021-06-28');
    assert.equal(parts.hour, 15);
    assert.deepEqual(consecutiveDates('2020-02-27', 4), ['2020-02-27', '2020-02-28', '2020-02-29', '2020-03-01']);
  });
});

/* ---------------------------------------------------------------------------------------- */
/* normalizeForecast                                                                         */
/* ---------------------------------------------------------------------------------------- */

describe('normalizeForecast', () => {
  const bundle = normalizeForecast(FORECAST, AIR, ALICE);

  test('returns a live ForecastBundle', () => {
    assert.equal(bundle.kind, 'live');
    assert.equal(bundle.source, 'network');
    assert.equal(bundle.stale, false);
    assert.equal(bundle.fetchedAt, null);
    assert.equal(bundle.timezone, 'Australia/Darwin');
    assert.equal(bundle.utcOffsetSeconds, 34200);
    assert.equal(bundle.normals, null);
    assert.equal(bundle.replay, null);
  });

  test('uses millisecond timestamps, ascending and contiguous', () => {
    assert.equal(bundle.hours.length, 168);
    assert.equal(bundle.hours[0].ts, FORECAST.hourly.time[0] * 1000);
    bundle.hours.forEach((hour, i) => {
      if (i > 0) assert.equal(hour.ts - bundle.hours[i - 1].ts, HOUR, `gap before hour ${i}`);
    });
    assert.equal(zonedParts(bundle.hours[0].ts, bundle.timezone).hour, 0, 'starts at local midnight');
  });

  test('maps every hourly field', () => {
    const i = 15;
    const raw = FORECAST.hourly;
    const hour = bundle.hours[i];
    assert.equal(hour.temp, raw.temperature_2m[i]);
    assert.equal(hour.humidity, raw.relative_humidity_2m[i]);
    assert.equal(hour.dewPoint, raw.dew_point_2m[i]);
    assert.equal(hour.apparent, raw.apparent_temperature[i]);
    assert.equal(hour.wetBulb, raw.wet_bulb_temperature_2m[i]);
    assert.equal(hour.windSpeed, raw.wind_speed_10m[i]);
    assert.equal(hour.solar, raw.shortwave_radiation[i]);
    assert.equal(hour.cloudCover, raw.cloud_cover[i]);
    assert.equal(hour.weatherCode, raw.weather_code[i]);
    assert.equal(hour.uv, raw.uv_index[i]);
    bundle.hours.forEach((h, k) => assert.equal(h.isDay, raw.is_day[k] === 1));
    assert.deepEqual(Object.keys(hour), [
      'ts', 'temp', 'humidity', 'dewPoint', 'apparent', 'wetBulb', 'windSpeed', 'solar', 'cloudCover',
      'isDay', 'weatherCode', 'uv', 'aqi', 'pm25', 'pm10', 'ozone', 'no2', 'aqiPollutant',
    ]);
  });

  test('joins air quality by timestamp', () => {
    const airIndex = new Map(AIR.hourly.time.map((t, j) => [t * 1000, j]));
    let joined = 0;
    for (const hour of bundle.hours) {
      const j = airIndex.get(hour.ts);
      assert.equal(hour.aqi, j === undefined ? null : AIR.hourly.us_aqi[j]);
      if (j !== undefined) {
        assert.equal(hour.pm25, AIR.hourly.pm2_5[j]);
        assert.equal(hour.pm10, AIR.hourly.pm10[j]);
        assert.equal(hour.ozone, AIR.hourly.ozone[j]);
        assert.equal(hour.no2, AIR.hourly.nitrogen_dioxide[j]);
        joined += hour.aqi === null ? 0 : 1;
      }
    }
    assert.ok(joined >= 96, `expected about 5 days of AQI, got ${joined} hours`);
  });

  test('joins by timestamp, not by position, when the air data starts later', () => {
    const skip = 5;
    const shifted = { ...AIR, hourly: Object.fromEntries(Object.entries(AIR.hourly).map(([k, v]) => [k, v.slice(skip)])) };
    const result = normalizeForecast(FORECAST, shifted, ALICE);
    for (let i = 0; i < skip; i += 1) assert.equal(result.hours[i].aqi, null);
    assert.equal(result.hours[skip].aqi, AIR.hourly.us_aqi[skip]);
    assert.equal(result.hours[skip + 10].pm25, AIR.hourly.pm2_5[skip + 10]);
  });

  test('keeps air quality null beyond the forecast horizon', () => {
    const lastKnown = AIR.hourly.us_aqi.findLastIndex((v) => v !== null);
    assert.ok(lastKnown > 48 && lastKnown < 167, 'fixture should end its AQI before the last hour');
    for (const hour of bundle.hours.slice(lastKnown + 1)) {
      assert.equal(hour.aqi, null);
      assert.equal(hour.aqiPollutant, null);
    }
    assert.equal(typeof bundle.hours[0].aqi, 'number');
  });

  test('treats a missing air-quality response as null values', () => {
    const result = normalizeForecast(FORECAST, null, ALICE);
    assert.ok(result.hours.every((h) => h.aqi === null && h.pm25 === null && h.aqiPollutant === null));
  });

  test('names the pollutant with the highest US AQI sub-index', () => {
    const forecast = syntheticForecast({ n: 4 });
    const air = {
      utc_offset_seconds: 0,
      hourly: {
        time: forecast.hourly.time,
        us_aqi: [80, 55, null, 5],
        us_aqi_pm2_5: [40, 55, null, null],
        us_aqi_pm10: [20, 55, null, null],
        us_aqi_ozone: [80, 30, null, null],
        us_aqi_nitrogen_dioxide: [10, 5, null, 5],
      },
    };
    const pollutants = normalizeForecast(forecast, air, ALICE).hours.map((h) => h.aqiPollutant);
    assert.deepEqual(pollutants, ['ozone', 'pm2_5', null, 'nitrogen_dioxide']); // ties → PM2.5
    const fixtureHour = bundle.hours.find((h) => h.aqi !== null);
    assert.ok(['pm2_5', 'pm10', 'ozone', 'nitrogen_dioxide'].includes(fixtureHour.aqiPollutant));
  });

  test('fills the place time zone from the forecast', () => {
    const noZone = normalizeForecast(FORECAST, AIR, { ...ALICE, timezone: null, countryCode: 'au' });
    assert.equal(noZone.place.timezone, 'Australia/Darwin');
    assert.equal(noZone.place.countryCode, 'AU');
    assert.equal(noZone.place.name, 'Alice Springs');

    const gps = normalizeForecast(FORECAST, AIR, { ...ALICE, source: 'gps', timezone: 'Europe/Berlin' });
    assert.equal(gps.place.timezone, 'Australia/Darwin', 'GPS places take the forecast zone');

    const bare = normalizeForecast(FORECAST, null, { name: 'Somewhere', latitude: -23.7, longitude: 133.88 });
    assert.equal(bare.place.id, '-23.70,133.88');
    assert.equal(bare.place.source, 'search');
    assert.equal(bare.place.admin1, null);
  });

  test('maps daily values onto local calendar days', () => {
    const raw = FORECAST.daily;
    assert.equal(bundle.days.length, raw.time.length);
    bundle.days.forEach((day, i) => {
      const expectedDate = new Date((raw.time[i] + FORECAST.utc_offset_seconds) * 1000).toISOString().slice(0, 10);
      assert.equal(day.date, expectedDate);
      assert.equal(day.ts, localMidnight(expectedDate, 'Australia/Darwin'));
      assert.equal(day.tempMax, raw.temperature_2m_max[i]);
      assert.equal(day.tempMin, raw.temperature_2m_min[i]);
      assert.equal(day.apparentMax, raw.apparent_temperature_max[i]);
      assert.equal(day.apparentMin, raw.apparent_temperature_min[i]);
      assert.equal(day.uvMax, raw.uv_index_max[i]);
      assert.equal(day.sunrise, raw.sunrise[i] * 1000);
      assert.equal(day.sunset, raw.sunset[i] * 1000);
      assert.ok(day.sunrise > day.ts && day.sunset < day.ts + 24 * HOUR, `${day.date}: sun times inside the day`);
    });
    assert.equal(bundle.days[0].ts, bundle.hours[0].ts);
    assert.equal(bundle.days[0].date, '2026-12-01');
  });

  test('puts days on true local midnights when DST ends inside the response', () => {
    // Open-Meteo stamps a whole response with the offset that applies "now" (here PDT, -7 h).
    const offset = -25200;
    const dayTimes = [Date.UTC(2026, 9, 31, 7), Date.UTC(2026, 10, 1, 7), Date.UTC(2026, 10, 2, 7)].map((ms) => ms / 1000);
    const forecast = {
      ...syntheticForecast({ startSec: dayTimes[0], n: 72, timezone: 'America/Los_Angeles', offset }),
      daily: { time: dayTimes, temperature_2m_max: [20, 21, 22] },
    };
    const result = normalizeForecast(forecast, null, { ...ALICE, timezone: null });
    assert.deepEqual(result.days.map((d) => d.date), ['2026-10-31', '2026-11-01', '2026-11-02']);
    assert.equal(result.days[1].ts, Date.UTC(2026, 10, 1, 7), '1 Nov starts on PDT');
    assert.equal(result.days[2].ts, Date.UTC(2026, 10, 2, 8), '2 Nov starts on PST');
    assert.equal(result.place.timezone, 'America/Los_Angeles');
  });

  test('fills gaps so hours stay contiguous', () => {
    const forecast = syntheticForecast({ n: 6, temps: [30, 31, 32, 33, 34, 35] });
    for (const values of Object.values(forecast.hourly)) values.splice(2, 1); // drop hour 2
    const result = normalizeForecast(forecast, null, ALICE);
    assert.equal(result.hours.length, 6);
    assert.equal(result.hours[2].temp, null);
    assert.equal(result.hours[3].temp, 33);
  });

  test('rejects a response without hourly data', () => {
    assert.throws(() => normalizeForecast({ hourly: {} }, null, ALICE), { code: 'bad-response' });
    assert.throws(() => normalizeForecast(null, null, ALICE), { code: 'bad-response' });
  });
});

/* ---------------------------------------------------------------------------------------- */
/* fetchJson                                                                                 */
/* ---------------------------------------------------------------------------------------- */

describe('fetchJson', () => {
  test('retries once after a server error', async (t) => {
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      calls += 1;
      return calls === 1 ? jsonResponse({ error: true }, 503) : jsonResponse({ ok: 1 });
    });
    assert.deepEqual(await fetchJson('https://example.test/a', { retryDelayMs: 1 }), { ok: 1 });
    assert.equal(calls, 2);
  });

  test('does not retry a client error and keeps the reason', async (t) => {
    const fetchMock = t.mock.method(globalThis, 'fetch', async () => jsonResponse({ error: true, reason: 'Bad variable' }, 400));
    await assert.rejects(fetchJson('https://example.test/b', { retryDelayMs: 1 }), { code: 'http', status: 400, detail: 'Bad variable' });
    assert.equal(fetchMock.mock.callCount(), 1);
  });

  test('times out, retries once, then reports a timeout', async (t) => {
    const fetchMock = t.mock.method(globalThis, 'fetch', hangingFetch);
    await assert.rejects(fetchJson('https://example.test/c', { timeoutMs: 20, retryDelayMs: 1 }), { code: 'timeout', name: 'TimeoutError' });
    assert.equal(fetchMock.mock.callCount(), 2);
  });

  test('stops at once when the caller aborts (no retry)', async (t) => {
    const fetchMock = t.mock.method(globalThis, 'fetch', hangingFetch);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 15);
    await assert.rejects(fetchJson('https://example.test/d', { signal: controller.signal }), (error) => {
      assert.equal(error.name, 'AbortError');
      assert.ok(isAbortError(error));
      return true;
    });
    assert.equal(fetchMock.mock.callCount(), 1);
  });

  test('does not start when the signal is already aborted', async (t) => {
    const fetchMock = t.mock.method(globalThis, 'fetch', fixtureFetch());
    await assert.rejects(fetchJson('https://example.test/e', { signal: AbortSignal.abort() }), { name: 'AbortError' });
    assert.equal(fetchMock.mock.callCount(), 0);
  });

  test('reports network failures after one retry', async (t) => {
    const fetchMock = t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed'); });
    await assert.rejects(fetchJson('https://example.test/f', { retryDelayMs: 1 }), { code: 'network' });
    assert.equal(fetchMock.mock.callCount(), 2);
  });

  test('reports unreadable JSON', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response('<html>oops</html>', { status: 200 }));
    await assert.rejects(fetchJson('https://example.test/g'), { code: 'bad-response' });
  });
});

/* ---------------------------------------------------------------------------------------- */
/* Live bundle + cache                                                                        */
/* ---------------------------------------------------------------------------------------- */

describe('loadLiveBundle and the on-device cache', () => {
  let storage;
  let restoreStorage;

  beforeEach(() => {
    storage = createStorage();
    restoreStorage = setGlobal('localStorage', { value: storage, writable: true });
  });
  afterEach(() => restoreStorage());

  /** Rewrite the saved bundle's fetchedAt to make it older. */
  function ageCache(ms) {
    const saved = JSON.parse(storage.getItem(BUNDLE_KEY));
    saved.fetchedAt -= ms;
    storage.setItem(BUNDLE_KEY, JSON.stringify(saved));
  }

  test('fetches from the network and caches the bundle', async (t) => {
    const fetchMock = t.mock.method(globalThis, 'fetch', fixtureFetch());
    const before = Date.now();
    const { bundle, error } = await loadLiveBundle(ALICE);
    assert.equal(error, null);
    assert.equal(bundle.source, 'network');
    assert.equal(bundle.stale, false);
    assert.ok(bundle.fetchedAt >= before && bundle.fetchedAt <= Date.now());
    assert.equal(bundle.hours.length, 168);
    assert.equal(fetchMock.mock.callCount(), 2, 'forecast + air quality');
    const saved = JSON.parse(storage.getItem(BUNDLE_KEY));
    assert.equal(saved.place.id, ALICE.id);
    assert.equal(saved.hours.length, 168);
  });

  test('serves a fresh cache (< 30 min) without touching the network', async (t) => {
    const fetchMock = t.mock.method(globalThis, 'fetch', fixtureFetch());
    await loadLiveBundle(ALICE);
    ageCache(20 * 60 * 1000);
    const { bundle, error } = await loadLiveBundle(ALICE);
    assert.equal(error, null);
    assert.equal(bundle.source, 'cache');
    assert.equal(bundle.stale, false);
    assert.equal(fetchMock.mock.callCount(), 2, 'no extra requests');
  });

  test('refreshes a cache older than 30 minutes', async (t) => {
    const fetchMock = t.mock.method(globalThis, 'fetch', fixtureFetch());
    await loadLiveBundle(ALICE);
    ageCache(31 * 60 * 1000);
    const { bundle } = await loadLiveBundle(ALICE);
    assert.equal(bundle.source, 'network');
    assert.equal(fetchMock.mock.callCount(), 4);
  });

  test('force refresh goes to the network even with a fresh cache', async (t) => {
    const fetchMock = t.mock.method(globalThis, 'fetch', fixtureFetch());
    await loadLiveBundle(ALICE);
    const { bundle, error } = await loadLiveBundle(ALICE, { force: true });
    assert.equal(error, null);
    assert.equal(bundle.source, 'network');
    assert.equal(fetchMock.mock.callCount(), 4);
  });

  test('falls back to the cached bundle, marked stale, when the refresh fails', async (t) => {
    const fetchMock = t.mock.method(globalThis, 'fetch', fixtureFetch());
    await loadLiveBundle(ALICE);
    ageCache(2 * 3600 * 1000);
    fetchMock.mock.mockImplementation(fixtureFetch({ fail: ['api.open-meteo.com', 'air-quality-api.open-meteo.com'] }));
    const { bundle, error } = await loadLiveBundle(ALICE);
    assert.equal(bundle.source, 'cache');
    assert.equal(bundle.stale, true);
    assert.equal(bundle.hours.length, 168);
    assert.equal(error.code, 'network');
    assert.match(error.message, /weather service/);
  });

  test('returns a null bundle with the error when nothing is cached', async (t) => {
    t.mock.method(globalThis, 'fetch', fixtureFetch({ fail: ['api.open-meteo.com', 'air-quality-api.open-meteo.com'] }));
    const result = await loadLiveBundle(ALICE);
    assert.equal(result.bundle, null);
    assert.equal(result.error.code, 'network');
  });

  test('still loads when only air quality fails', async (t) => {
    t.mock.method(globalThis, 'fetch', fixtureFetch({ fail: ['air-quality-api.open-meteo.com'] }));
    const warn = t.mock.method(console, 'warn', () => {});
    const { bundle, error } = await loadLiveBundle(ALICE);
    assert.equal(error, null);
    assert.ok(bundle.hours.every((h) => h.aqi === null));
    assert.equal(typeof bundle.hours[0].temp, 'number');
    assert.equal(warn.mock.callCount(), 1);
  });

  test('getCachedBundle flags data older than 3 hours as stale', async (t) => {
    t.mock.method(globalThis, 'fetch', fixtureFetch());
    assert.equal(getCachedBundle(ALICE), null);
    await loadLiveBundle(ALICE);
    ageCache(60 * 60 * 1000);
    assert.equal(getCachedBundle(ALICE).stale, false);
    assert.equal(getCachedBundle(ALICE).source, 'cache');
    ageCache(3 * 3600 * 1000);
    assert.equal(getCachedBundle(ALICE).stale, true);
    assert.equal(getCachedBundle({ ...ALICE, name: 'Mparntwe' }).place.name, 'Mparntwe', 'labels follow the current place');
    storage.setItem(BUNDLE_KEY, '{ not json');
    assert.equal(getCachedBundle(ALICE), null, 'corrupt cache is ignored');
  });

  test('fetchLiveBundle rejects a place without coordinates', async () => {
    await assert.rejects(fetchLiveBundle({ name: 'Nowhere' }), { code: 'no-place' });
  });
});

describe('loadLiveBundle without usable storage', () => {
  test('works when localStorage does not exist', async (t) => {
    assert.equal(globalThis.localStorage, undefined);
    t.mock.method(globalThis, 'fetch', fixtureFetch());
    const { bundle, error } = await loadLiveBundle(ALICE);
    assert.equal(error, null);
    assert.equal(bundle.source, 'network');
    assert.equal(getCachedBundle(ALICE), null);
  });

  test('works when touching localStorage throws', async (t) => {
    const restore = setGlobal('localStorage', { get() { throw new Error('SecurityError'); } });
    try {
      t.mock.method(globalThis, 'fetch', fixtureFetch());
      const { bundle, error } = await loadLiveBundle(ALICE);
      assert.equal(error, null);
      assert.equal(bundle.source, 'network');
      assert.equal(getCachedBundle(ALICE), null);
    } finally {
      restore();
    }
  });

  test('works when storage is full', async (t) => {
    const full = { ...createStorage(), setItem() { throw new Error('QuotaExceededError'); } };
    const restore = setGlobal('localStorage', { value: full, writable: true });
    try {
      t.mock.method(globalThis, 'fetch', fixtureFetch());
      const { bundle, error } = await loadLiveBundle(ALICE);
      assert.equal(error, null);
      assert.equal(bundle.source, 'network');
    } finally {
      restore();
    }
  });
});

describe('pruneSavedData', () => {
  test('removes saved forecasts and climate history of places that are no longer saved', () => {
    const storage = createStorage();
    const restore = setGlobal('localStorage', { value: storage, writable: true });
    try {
      storage.setItem('heatwise:state:v1', '{}');
      storage.setItem('heatwise:bundle:v1:-23.70,133.88', '{}'); // Alice Springs (kept)
      storage.setItem('heatwise:normals:v1:-23.7,133.9:2016-2025', '{}');
      storage.setItem('heatwise:bundle:v1:33.45,-112.07', '{}'); // Phoenix (removed earlier)
      storage.setItem('heatwise:normals:v1:33.5,-112.1:2016-2025', '{}');
      storage.setItem('other-app:key', 'x');
      assert.equal(pruneSavedData([ALICE]), 2);
      assert.deepEqual([...Array(storage.length).keys()].map((i) => storage.key(i)).sort(), [
        'heatwise:bundle:v1:-23.70,133.88', 'heatwise:normals:v1:-23.7,133.9:2016-2025', 'heatwise:state:v1', 'other-app:key',
      ]);
      assert.equal(pruneSavedData([]), 2, 'no places: every forecast and normals entry goes');
      assert.equal(storage.getItem('heatwise:state:v1'), '{}', 'never the saved settings');
    } finally {
      restore();
    }
    assert.equal(pruneSavedData([ALICE]), 0, 'no storage: nothing to do');
  });
});

/* ---------------------------------------------------------------------------------------- */
/* Climate normals                                                                            */
/* ---------------------------------------------------------------------------------------- */

describe('climate normals', () => {
  test('normalsInputFromArchive keeps one value per consecutive day', () => {
    const input = normalsInputFromArchive(ARCHIVE, [2016, 2025]);
    assert.equal(input.startDate, '2016-01-01');
    assert.deepEqual(input.baseline, [2016, 2025]);
    assert.equal(input.tempMax.length, 3653); // 2016–2025 has 3 leap years
    assert.equal(input.tempMin.length, 3653);
    assert.equal(input.tempMax[0], ARCHIVE.daily.temperature_2m_max[0]);
    assert.equal(input.tempMin.at(-1), ARCHIVE.daily.temperature_2m_min.at(-1));
  });

  test('normalsFromInput returns null for unusable input', async () => {
    assert.equal(await normalsFromInput(null), null);
    assert.equal(await normalsFromInput({ startDate: 'x', baseline: [1, 2], tempMax: [], tempMin: [] }), null);
  });

  test('loadNormals builds normals from 10 years of history and caches them', { skip: !HAS_CLIMATE && 'js/climate.js not present yet' }, async (t) => {
    const storage = createStorage();
    const restore = setGlobal('localStorage', { value: storage, writable: true });
    try {
      const fetchMock = t.mock.method(globalThis, 'fetch', fixtureFetch());
      const normals = await loadNormals(ALICE, { endYear: 2025 });
      assert.deepEqual(normals.baseline, [2016, 2025]);
      assert.equal(normals.windowDays, 15);
      assert.equal(normals.tmax.length, 365);
      const dec1 = normals.tmax[334]; // 1 December on a 365-day calendar
      assert.ok(dec1.p10 <= dec1.p50 && dec1.p50 <= dec1.p95 && dec1.p95 <= dec1.max);
      assert.ok(dec1.p50 > 28 && dec1.p50 < 42, `Alice Springs early-summer median high ${dec1.p50}`);

      const url = new URL(String(fetchMock.mock.calls[0].arguments[0]));
      assert.equal(url.searchParams.get('start_date'), '2016-01-01');
      assert.equal(url.searchParams.get('end_date'), '2025-12-31');
      assert.ok(storage.getItem('heatwise:normals:v1:-23.7,133.9:2016-2025'), 'history cached under the documented key');

      const again = await loadNormals({ ...ALICE, latitude: -23.71 }, { endYear: 2025 });
      assert.deepEqual(again, normals, 'same 0.1° cell → cached');
      assert.equal(fetchMock.mock.callCount(), 1);
    } finally {
      restore();
    }
  });

  test('loadNormals returns null instead of throwing when the archive fails', async (t) => {
    t.mock.method(globalThis, 'fetch', fixtureFetch({ fail: ['archive-api.open-meteo.com'] }));
    t.mock.method(console, 'warn', () => {});
    assert.equal(await loadNormals(ALICE, { endYear: 2019 }), null);
    assert.equal(await loadNormals({ name: 'No coordinates' }), null);
  });
});

/* ---------------------------------------------------------------------------------------- */
/* geo.js                                                                                     */
/* ---------------------------------------------------------------------------------------- */

describe('places (geo.js)', () => {
  test('makePlaceId uses 2 decimals', () => {
    assert.equal(makePlaceId(45.5234, -122.6789), '45.52,-122.68');
    assert.equal(makePlaceId(-23.7, 133.88), '-23.70,133.88');
    assert.equal(makePlaceId(51.51, -0.13), '51.51,-0.13');
    assert.equal(makePlaceId(-0.001, 0.004), '0.00,0.00', 'no "-0.00"');
  });

  test('placeLabel builds full and short labels', () => {
    const portland = { name: 'Portland', admin1: 'Oregon', country: 'United States' };
    assert.equal(placeLabel(portland), 'Portland, Oregon, United States');
    assert.equal(placeLabel(portland, { short: true }), 'Portland, Oregon');
    assert.equal(placeLabel({ ...portland, admin1: null }, { short: true }), 'Portland, United States');
    assert.equal(placeLabel({ name: 'Singapore', admin1: 'Singapore', country: 'Singapore' }), 'Singapore');
    assert.equal(placeLabel({ name: 'New York', admin1: 'New York', country: 'United States' }, { short: true }), 'New York, United States');
    assert.equal(placeLabel({ name: '', latitude: 1.234, longitude: -5.678 }), '1.23, -5.68');
    assert.equal(placeLabel({ name: 'Lytton' }), 'Lytton');
    assert.equal(placeLabel(null), '');
  });

  test('searchPlaces maps geocoding results to places', async (t) => {
    const fetchMock = t.mock.method(globalThis, 'fetch', fixtureFetch());
    const places = await searchPlaces('Alice Springs');
    const url = new URL(String(fetchMock.mock.calls[0].arguments[0]));
    assert.equal(url.searchParams.get('name'), 'Alice Springs');
    assert.equal(url.searchParams.get('count'), '8');
    assert.equal(places.length, 2, 'the city centre rounds to the same id as the town and is dropped');
    assert.deepEqual(places[0], {
      id: '-23.70,133.88',
      name: 'Alice Springs',
      admin1: 'Northern Territory',
      country: 'Australia',
      countryCode: 'AU',
      latitude: -23.6975,
      longitude: 133.8836,
      timezone: 'Australia/Darwin',
      source: 'search',
    });
    assert.equal(places[1].name, 'Alice Springs Airport');
  });

  test('searchPlaces skips the network for short queries and coordinates', async (t) => {
    const fetchMock = t.mock.method(globalThis, 'fetch', fixtureFetch());
    assert.deepEqual(await searchPlaces(' a '), []);
    const [place] = await searchPlaces('45.52, -122.68');
    assert.equal(place.id, '45.52,-122.68');
    assert.equal(place.timezone, null);
    assert.equal(fetchMock.mock.callCount(), 0);
  });

  test('searchPlaces returns [] when nothing matches', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => jsonResponse({ generationtime_ms: 0.1 }));
    assert.deepEqual(await searchPlaces('Xyzzyville'), []);
  });

  describe('locateMe', () => {
    let restoreNavigator = () => {};
    afterEach(() => restoreNavigator());

    function fakeNavigator(geolocation) {
      restoreNavigator = setGlobal('navigator', { value: { onLine: true, geolocation }, writable: true });
    }

    test('reports "unsupported" without the geolocation API', async () => {
      fakeNavigator(undefined);
      await assert.rejects(locateMe(), { code: 'unsupported' });
    });

    test('maps permission errors to "denied"', async () => {
      fakeNavigator({ getCurrentPosition: (_ok, fail) => fail({ code: 1 }) });
      await assert.rejects(locateMe(), (error) => error.code === 'denied' && /search/i.test(error.message));
    });

    test('rounds coordinates and names the place', async (t) => {
      fakeNavigator({ getCurrentPosition: (ok) => ok({ coords: { latitude: 45.523456, longitude: -122.676543 } }) });
      const fetchMock = t.mock.method(globalThis, 'fetch', async () => jsonResponse({
        city: 'Portland', locality: 'Downtown', principalSubdivision: 'Oregon',
        countryCode: 'US', countryName: 'United States of America (the)',
      }));
      const place = await locateMe();
      assert.equal(place.source, 'gps');
      assert.equal(place.latitude, 45.52);
      assert.equal(place.longitude, -122.68);
      assert.equal(place.id, '45.52,-122.68');
      assert.equal(place.name, 'Portland');
      assert.equal(place.admin1, 'Oregon');
      assert.equal(place.country, 'United States');
      assert.equal(place.countryCode, 'US');
      assert.equal(place.timezone, null, 'the forecast supplies the zone (the device may be elsewhere)');
      const url = new URL(String(fetchMock.mock.calls[0].arguments[0]));
      assert.equal(url.hostname, 'api.bigdatacloud.net');
      assert.equal(url.searchParams.get('latitude'), '45.52', 'only rounded coordinates leave the device');
      assert.equal(url.searchParams.get('localityLanguage'), 'en');
    });

    test('falls back to "My location" when the name lookup fails', async (t) => {
      fakeNavigator({ getCurrentPosition: (ok) => ok({ coords: { latitude: -23.7, longitude: 133.88 } }) });
      t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed'); });
      const place = await locateMe();
      assert.equal(place.name, 'My location');
      assert.equal(place.countryCode, null);
      assert.equal(place.timezone, null, 'never the device zone');
      assert.equal(place.id, '-23.70,133.88');
    });
  });
});

/* ---------------------------------------------------------------------------------------- */
/* Replays                                                                                    */
/* ---------------------------------------------------------------------------------------- */

describe('replay presets and files', () => {
  const EXPECTED_PRESETS = {
    'pnw-2021': { title: 'Pacific Northwest heat dome', hazard: 'heat', lat: 45.52, lon: -122.68, cc: 'US', tz: 'America/Los_Angeles', from: '2021-06-25', days: 6, start: '2021-06-26' },
    'uk-2022': { title: "Britain's first 40°C day", hazard: 'heat', lat: 51.51, lon: -0.13, cc: 'GB', tz: 'Europe/London', from: '2022-07-16', days: 5, start: '2022-07-17' },
    'nyc-2023': { title: 'Wildfire smoke over New York', hazard: 'smoke', lat: 40.71, lon: -74.01, cc: 'US', tz: 'America/New_York', from: '2023-06-05', days: 5, start: '2023-06-06' },
    'delhi-2024': { title: 'North India heatwave', hazard: 'heat', lat: 28.61, lon: 77.21, cc: 'IN', tz: 'Asia/Kolkata', from: '2024-05-26', days: 6, start: '2024-05-27' },
  };

  test('REPLAY_PRESETS lists the four expected events', () => {
    assert.deepEqual(REPLAY_PRESETS.map((p) => p.id), Object.keys(EXPECTED_PRESETS));
    for (const preset of REPLAY_PRESETS) {
      const want = EXPECTED_PRESETS[preset.id];
      assert.equal(preset.title, want.title);
      assert.equal(preset.hazard, want.hazard);
      assert.equal(preset.place.latitude, want.lat);
      assert.equal(preset.place.longitude, want.lon);
      assert.equal(preset.place.countryCode, want.cc);
      assert.equal(preset.place.timezone, want.tz);
      assert.equal(preset.place.source, 'replay');
      assert.equal(preset.place.id, makePlaceId(want.lat, want.lon));
      assert.equal(preset.file, `${preset.id}.json`);
      for (const key of ['title', 'blurb', 'dateLabel']) assert.ok(preset[key].length > 5, `${preset.id}.${key}`);
      assert.ok(preset.facts.length >= 3 && preset.facts.every((f) => typeof f === 'string' && f.length > 20));
      assert.ok(preset.facts.some((f) => /\{t:-?\d+\.\d\}/.test(f)), `${preset.id}: computed temperatures are tokens`);
      assert.ok(preset.facts.every((f) => !/\d ?°[CF]/.test(f)), `${preset.id}: no hard-coded °C or °F in facts`);
      assert.ok(preset.sources.length > 0 && preset.sources.every((s) => s.label && s.url.startsWith('https://')));
      assert.deepEqual(Object.keys(preset.stats), ['peakTemp', 'peakFeels', 'peakAqi']);
      assert.equal(getReplayPreset(preset.id), preset);
    }
    assert.equal(getReplayPreset('nope'), null);
    assert.ok(REPLAY_PRESETS.find((p) => p.id === 'nyc-2023').facts.some((f) => /CAMS/.test(f) && /smoother/.test(f)));
  });

  test('index.json lists exactly the same presets', () => {
    const index = readJson('data/replays/index.json');
    assert.deepEqual(index.presets, JSON.parse(JSON.stringify(REPLAY_PRESETS)));
    assert.equal(index.attribution, ATTRIBUTION);
  });

  test('formatReplayFact shows facts in the viewer’s units, clock and date style (event time zone)', () => {
    const pnw = getReplayPreset('pnw-2021');
    const zone = pnw.place.timezone;
    const metric24 = makeFormatter({ units: 'metric', hour12: false, timeZone: zone });
    const imperial12 = makeFormatter({ units: 'imperial', hour12: true, timeZone: zone });
    const hottest = pnw.facts.find((f) => f.startsWith('Hottest hour'));
    assert.match(formatReplayFact(hottest, metric24), /^Hottest hour in this replay: 46\.0°C at 16:00 on Jun 28\. /);
    assert.match(formatReplayFact(hottest, imperial12), /^Hottest hour in this replay: 115°F at 4 pm on Jun 28\. /);
    const record = pnw.facts.find((f) => f.startsWith('Portland airport'));
    assert.equal(formatReplayFact(record, metric24),
      'Portland airport hit 46.7°C (116°F) on Jun 28, 2021, its all-time record, after 42.2°C on the 26th and 44.4°C on the 27th.');
    assert.equal(formatReplayFact(record, imperial12),
      'Portland airport hit 116°F (46.7°C) on Jun 28, 2021, its all-time record, after 108°F on the 26th and 112°F on the 27th.');
    assert.match(formatReplayFact(pnw.facts.find((f) => f.startsWith('Warmest night')), imperial12), / on the night of Jun 27–28\.$/);
    assert.match(formatReplayFact(pnw.facts.find((f) => f.includes('beat every')), imperial12), /by 18\.2°F\.$/);
    assert.match(formatReplayFact(pnw.facts.find((f) => f.includes('619 people')), metric24), /between Jun 25 and Jul 1, 2021\./);

    for (const preset of REPLAY_PRESETS) {
      const fmt = makeFormatter({ units: 'imperial', hour12: true, timeZone: preset.place.timezone });
      for (const fact of preset.facts) {
        const shown = formatReplayFact(fact, fmt);
        assert.ok(!/[{}]/.test(shown), `${preset.id}: every token is formatted: ${shown}`);
        assert.ok(!/ °/.test(shown), `${preset.id}: no space before the degree sign: ${shown}`);
      }
    }
    assert.equal(formatReplayFact('Plain text.'), 'Plain text.');
    assert.equal(formatReplayFact(null), '');
  });

  for (const preset of REPLAY_PRESETS) {
    test(`${preset.id}.json is a valid replay bundle that matches its preset`, () => {
      const want = EXPECTED_PRESETS[preset.id];
      const bundle = readJson(`data/replays/${preset.file}`);
      const { hours, days, replay, timezone } = bundle;

      assert.equal(bundle.kind, 'replay');
      assert.equal(bundle.source, 'file');
      assert.equal(bundle.normals, null);
      assert.deepEqual(bundle.place, preset.place);
      assert.equal(timezone, want.tz);
      assert.equal(bundle.utcOffsetSeconds, zoneOffsetSeconds(hours[0].ts, timezone));
      assert.equal(replay.id, preset.id);
      assert.equal(replay.title, preset.title);

      // Hours: contiguous, starting at local midnight on the first event day.
      assert.equal(hours.length, want.days * 24);
      assert.equal(hours[0].ts, localMidnight(want.from, timezone));
      hours.forEach((h, i) => i > 0 && assert.equal(h.ts - hours[i - 1].ts, HOUR));
      assert.ok(hours.every((h) => typeof h.temp === 'number' && typeof h.humidity === 'number' && typeof h.isDay === 'boolean'));

      // Days: one per local date, starting at its first hour.
      assert.equal(days.length, want.days);
      days.forEach((day, i) => {
        assert.equal(day.ts, hours[i * 24].ts);
        assert.equal(day.date, zonedParts(day.ts, timezone).dateKey);
        assert.equal(day.tempMax, Math.max(...hours.slice(i * 24, i * 24 + 24).map((h) => h.temp)));
      });

      // Playback starts at 06:00 local on the second day; the peak comes later.
      const start = zonedParts(hours[replay.startIndex].ts, timezone);
      assert.equal(start.dateKey, want.start);
      assert.equal(start.hour, 6);
      assert.ok(replay.startIndex < replay.peakIndex && replay.peakIndex < hours.length);

      // Stats are recomputed from the hours.
      const temps = hours.map((h) => h.temp);
      const aqis = hours.map((h) => h.aqi).filter((v) => v !== null);
      assert.equal(preset.stats.peakTemp, Math.max(...temps));
      assert.equal(preset.stats.peakAqi, aqis.length ? Math.max(...aqis) : null);
      if (want.hazard === 'smoke') {
        assert.equal(hours[replay.peakIndex].aqi, preset.stats.peakAqi, 'peak = max AQI hour');
      }
    });
  }

  test('peaks and feels-like stats agree with the app engine (science.js)', { skip: !science && 'js/science.js not available' }, () => {
    for (const preset of REPLAY_PRESETS.filter((p) => p.hazard === 'heat')) {
      const { hours, replay } = readJson(`data/replays/${preset.file}`);
      const feels = hours.map((hour) => science.feelsLikeC(hour));
      const max = Math.max(...feels);
      assert.ok(Math.abs(preset.stats.peakFeels - max) < 0.06, `${preset.id}: peakFeels ${preset.stats.peakFeels} vs ${max}`);
      assert.ok(max - feels[replay.peakIndex] < 0.06, `${preset.id}: peakIndex is the hottest feels-like hour`);
    }
  });

  test('normalsInput covers the 10 years before each event', () => {
    for (const preset of REPLAY_PRESETS) {
      const { normalsInput } = readJson(`data/replays/${preset.file}`);
      const year = Number(EXPECTED_PRESETS[preset.id].from.slice(0, 4));
      assert.deepEqual(normalsInput.baseline, [year - 10, year - 1]);
      assert.equal(normalsInput.startDate, `${year - 10}-01-01`);
      const expected = consecutiveDates(normalsInput.startDate, 4000).indexOf(`${year - 1}-12-31`) + 1;
      assert.equal(normalsInput.tempMax.length, expected);
      assert.equal(normalsInput.tempMin.length, expected);
      assert.ok(normalsInput.tempMax.filter((v) => v === null).length < 10);
    }
  });
});

describe('loadReplay', () => {
  test('rejects unknown ids', async () => {
    await assert.rejects(loadReplay('atlantis-3000'), { code: 'unknown-replay' });
  });

  test('reports a missing file, then recovers on the next try', async (t) => {
    const fetchMock = t.mock.method(globalThis, 'fetch', async () => new Response('nope', { status: 404 }));
    await assert.rejects(loadReplay('uk-2022'), { code: 'network' });
    fetchMock.mock.mockImplementation(fileFetch);
    t.mock.method(console, 'warn', () => {}); // in case climate.js is missing
    const bundle = await loadReplay('uk-2022');
    assert.equal(bundle.replay.id, 'uk-2022');
  });

  test('expands normalsInput into ClimateNormals', { skip: !HAS_CLIMATE && 'js/climate.js not present yet' }, async (t) => {
    const fetchMock = t.mock.method(globalThis, 'fetch', fileFetch);
    const bundle = await loadReplay('pnw-2021');
    assert.equal(bundle.kind, 'replay');
    assert.equal(bundle.source, 'file');
    assert.equal(bundle.stale, false);
    assert.equal('normalsInput' in bundle, false);
    assert.deepEqual(bundle.normals.baseline, [2011, 2020]);
    assert.equal(bundle.normals.windowDays, 15);
    assert.equal(bundle.normals.tmax.length, 365);
    const lateJune = bundle.normals.tmax[178]; // 28 June
    assert.ok(lateJune.n > 250, 'about 31 days × 10 years pooled');
    assert.ok(lateJune.max < 46, 'the heat dome beat every day in the baseline');
    assert.equal(bundle.replay.startIndex, 30);

    const url = String(fetchMock.mock.calls[0].arguments[0]);
    assert.match(url, /^file:.*\/data\/replays\/pnw-2021\.json$/);

    // Each call gets its own copy, and the file is fetched once.
    bundle.hours[0].temp = -99;
    const again = await loadReplay('pnw-2021');
    assert.notEqual(again.hours[0].temp, -99);
    assert.equal(fetchMock.mock.callCount(), 1);
  });
});
