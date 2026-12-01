/**
 * HeatWise data layer: Open-Meteo requests, normalisation and on-device caching.
 *
 * Every view renders from one ForecastBundle (METHODOLOGY.md, section 1). This module produces them:
 *   normalizeForecast()  raw API JSON → ForecastBundle (pure; unit-tested with saved fixtures)
 *   fetchLiveBundle()    forecast + air quality from the network, in parallel
 *   loadLiveBundle()     cache-aware loader the app uses (fast, and works offline)
 *   loadNormals()        local "normal weather" from 10 years of daily history
 *
 * Conventions: temperatures °C, wind m/s, timestamps are epoch milliseconds (UTC).
 * localStorage is optional. Every access is wrapped, so this module also works in private
 * windows, with site data blocked, and in Node tests (where localStorage is undefined).
 */

/**
 * @typedef {object} Place
 * @property {string} id               makePlaceId(lat, lon), e.g. '45.52,-122.68'
 * @property {string} name
 * @property {string|null} admin1      state / province
 * @property {string|null} country
 * @property {string|null} countryCode ISO 3166-1 alpha-2, upper case
 * @property {number} latitude
 * @property {number} longitude
 * @property {string|null} timezone    IANA zone, e.g. 'America/Los_Angeles'
 * @property {'search'|'gps'|'replay'} source
 */

/**
 * @typedef {object} ForecastBundle
 * @property {'live'|'replay'} kind
 * @property {'network'|'cache'|'file'} source
 * @property {boolean} stale           served from cache after a failed refresh, or older than 3 h
 * @property {number|null} fetchedAt
 * @property {Place} place             timezone guaranteed non-null
 * @property {string} timezone
 * @property {number} utcOffsetSeconds
 * @property {object[]} hours          HourPoint[]: ascending, contiguous, one per hour
 * @property {object[]} days           DayPoint[]: one per local calendar day
 * @property {object|null} normals     ClimateNormals
 * @property {object|null} replay      { id, title, startIndex, peakIndex } for replays
 */

/** Base URLs of the Open-Meteo APIs the app calls (no API keys needed). */
export const ENDPOINTS = Object.freeze({
  forecast: 'https://api.open-meteo.com/v1/forecast',
  airQuality: 'https://air-quality-api.open-meteo.com/v1/air-quality',
  geocoding: 'https://geocoding-api.open-meteo.com/v1/search',
  archive: 'https://archive-api.open-meteo.com/v1/archive',
});

/** Licence attribution that must be shown wherever the data appears. */
export const ATTRIBUTION = 'Weather data by Open-Meteo.com (CC BY 4.0). Contains modified Copernicus Climate Change Service and Atmosphere Monitoring Service information.';

/** Hourly forecast variables. */
export const FORECAST_HOURLY = Object.freeze([
  'temperature_2m', 'relative_humidity_2m', 'dew_point_2m', 'apparent_temperature',
  'wet_bulb_temperature_2m', 'uv_index', 'wind_speed_10m', 'shortwave_radiation',
  'cloud_cover', 'is_day', 'weather_code',
]);

/** Daily forecast variables. */
export const FORECAST_DAILY = Object.freeze([
  'temperature_2m_max', 'temperature_2m_min', 'apparent_temperature_max',
  'apparent_temperature_min', 'uv_index_max', 'sunrise', 'sunset',
]);

/** Hourly air-quality variables. */
export const AIR_HOURLY = Object.freeze([
  'us_aqi', 'us_aqi_pm2_5', 'us_aqi_pm10', 'us_aqi_ozone', 'us_aqi_nitrogen_dioxide',
  'pm2_5', 'pm10', 'ozone', 'nitrogen_dioxide',
]);

/** Network timeout for one attempt. */
export const FETCH_TIMEOUT_MS = 12 * 1000;

/** Parameters every Open-Meteo request uses: local days, unix seconds, wind in m/s. */
const COMMON_PARAMS = { timezone: 'auto', timeformat: 'unixtime', wind_speed_unit: 'ms' };

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MAX_HOURS = 24 * 400;            // safety cap when filling gaps in malformed data
const CACHE_FRESH_MS = 30 * MINUTE_MS; // younger than this: reuse without a network call
const CACHE_STALE_MS = 3 * HOUR_MS;    // older than this: flag the data as stale
const BUNDLE_KEY_PREFIX = 'heatwise:bundle:v1:';
const NORMALS_KEY_PREFIX = 'heatwise:normals:v1:';

/** US-AQI sub-index fields per pollutant. The first one wins a tie. */
const POLLUTANT_SUBINDEX = [
  ['pm2_5', 'us_aqi_pm2_5'],
  ['pm10', 'us_aqi_pm10'],
  ['ozone', 'us_aqi_ozone'],
  ['nitrogen_dioxide', 'us_aqi_nitrogen_dioxide'],
];

/* ------------------------------------------------------------------------------------------ */
/* Request URLs                                                                                */
/* ------------------------------------------------------------------------------------------ */

/**
 * URL of the 7-day forecast for a place. Coordinates are rounded to 0.01° (about 1 km),
 * which is plenty for weather data and kinder to privacy.
 * @param {{ latitude: number, longitude: number }} place
 * @returns {string}
 */
export function forecastUrl(place) {
  return withQuery(ENDPOINTS.forecast, {
    ...coordinateParams(place, 2),
    hourly: FORECAST_HOURLY.join(','),
    daily: FORECAST_DAILY.join(','),
    forecast_days: 7,
    ...COMMON_PARAMS,
  });
}

/**
 * URL of the 7-day air-quality forecast (CAMS). The model covers about 5 days; later hours are null.
 * @param {{ latitude: number, longitude: number }} place
 * @returns {string}
 */
export function airQualityUrl(place) {
  return withQuery(ENDPOINTS.airQuality, {
    ...coordinateParams(place, 2),
    hourly: AIR_HOURLY.join(','),
    forecast_days: 7,
    ...COMMON_PARAMS,
  });
}

/**
 * URL of daily max/min temperature history (reanalysis), used for climate normals.
 * Coordinates are rounded to 0.1° so nearby places share one cache entry.
 * @param {{ latitude: number, longitude: number }} place
 * @param {string} startDate 'YYYY-MM-DD'
 * @param {string} endDate 'YYYY-MM-DD'
 * @returns {string}
 */
export function archiveDailyUrl(place, startDate, endDate) {
  return withQuery(ENDPOINTS.archive, {
    ...coordinateParams(place, 1),
    start_date: startDate,
    end_date: endDate,
    daily: 'temperature_2m_max,temperature_2m_min',
    ...COMMON_PARAMS,
  });
}

function coordinateParams(place, decimals) {
  return {
    latitude: Number(place.latitude).toFixed(decimals),
    longitude: Number(place.longitude).toFixed(decimals),
  };
}

/** Join query parameters, keeping commas readable (Open-Meteo lists variables with commas). */
function withQuery(base, params) {
  const query = Object.entries(params)
    .map(([key, value]) => `${key}=${encodeURIComponent(String(value)).replace(/%2C/gi, ',')}`)
    .join('&');
  return `${base}?${query}`;
}

/* ------------------------------------------------------------------------------------------ */
/* Fetch helper: timeout + one retry + cancellation                                            */
/* ------------------------------------------------------------------------------------------ */

/**
 * Fetch and parse JSON with a 12 s timeout, one automatic retry (network error, timeout or
 * HTTP 5xx) and support for an external AbortSignal (merged with the timeout).
 * Errors have a friendly `message` plus `code`: 'aborted' (name 'AbortError') |
 * 'timeout' (name 'TimeoutError') | 'offline' | 'network' | 'http' (with `status`) | 'bad-response'.
 * @param {string|URL} url
 * @param {{ signal?: AbortSignal, timeoutMs?: number, retries?: number, retryDelayMs?: number,
 *           service?: string }} [options] `service` names the service in error messages
 * @returns {Promise<any>} the parsed JSON body
 */
export async function fetchJson(url, {
  signal, timeoutMs = FETCH_TIMEOUT_MS, retries = 1, retryDelayMs = 700, service = 'weather service',
} = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fetchOnce(url, { signal, timeoutMs, service });
    } catch (error) {
      if (attempt >= retries || !isRetryable(error) || signal?.aborted) throw error;
      await delay(retryDelayMs, signal);
    }
  }
}

/**
 * True when an error means "the caller cancelled", which callers usually ignore.
 * @param {unknown} error
 * @returns {boolean}
 */
export function isAbortError(error) {
  return error?.name === 'AbortError';
}

async function fetchOnce(url, { signal, timeoutMs, service }) {
  if (signal?.aborted) throw abortError();
  // The browser knows it has no connection: fail fast instead of sending a request that cannot work.
  if (isOffline()) throw dataError('offline', 'You seem to be offline.');
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const forwardAbort = () => controller.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });

  try {
    const response = await globalThis.fetch(url, { signal: controller.signal });
    if (!response.ok) throw await httpError(response, service);
    return await response.json();
  } catch (error) {
    if (signal?.aborted) throw abortError();
    if (timedOut) throw timeoutError(service);
    if (error?.code === 'http') throw error;
    if (error instanceof SyntaxError) {
      throw dataError('bad-response', `The ${service} sent data we couldn't read.`, { cause: error });
    }
    if (isOffline()) throw dataError('offline', 'You seem to be offline.', { cause: error });
    throw dataError('network', `Couldn't reach the ${service}. Check your connection.`, { cause: error });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

async function httpError(response, service) {
  let detail = '';
  try {
    detail = (await response.json())?.reason ?? ''; // Open-Meteo explains 4xx errors in `reason`
  } catch {
    // The body wasn't JSON; the status code is enough.
  }
  const { status } = response;
  let message = `The ${service} couldn't handle this request (error ${status}).`;
  if (status >= 500) message = `The ${service} is having problems right now (error ${status}).`;
  if (status === 429) message = `The ${service} is busy. Please try again in a few minutes.`;
  return dataError('http', message, { status, detail });
}

function isRetryable(error) {
  if (error?.code === 'http') return error.status >= 500;
  return error?.code === 'network' || error?.code === 'timeout';
}

function isOffline() {
  return globalThis.navigator?.onLine === false;
}

function dataError(code, message, { cause, ...extra } = {}) {
  const error = cause === undefined ? new Error(message) : new Error(message, { cause });
  error.name = 'DataError';
  error.code = code;
  return Object.assign(error, extra);
}

function abortError() {
  const error = dataError('aborted', 'The request was cancelled.');
  error.name = 'AbortError';
  return error;
}

/** Named like the platform's own timeout error (AbortSignal.timeout) so callers can test `name`. */
function timeoutError(service) {
  const error = dataError('timeout', `The ${service} took too long to answer.`);
  error.name = 'TimeoutError';
  return error;
}

/** Wait `ms`, or reject early with an AbortError when `signal` aborts. */
function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/* ------------------------------------------------------------------------------------------ */
/* Time-zone helpers (Intl only, no libraries)                                                 */
/* ------------------------------------------------------------------------------------------ */

const zoneFormatters = new Map();

function zoneFormatter(timeZone) {
  let formatter = zoneFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    zoneFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/**
 * Wall-clock parts of an instant in an IANA time zone. Throws RangeError for an unknown zone.
 * @param {number} ts epoch ms
 * @param {string} timeZone
 * @returns {{ year: number, month: number, day: number, hour: number, minute: number,
 *             second: number, dateKey: string }}
 */
export function zonedParts(ts, timeZone) {
  const parts = {};
  for (const { type, value } of zoneFormatter(timeZone).formatToParts(new Date(ts))) {
    parts[type] = value;
  }
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: parts.hour === '24' ? 0 : Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
  };
}

/**
 * UTC offset (seconds) of a time zone at an instant, e.g. -25200 for Portland in summer.
 * @param {number} ts epoch ms
 * @param {string} timeZone IANA zone
 * @returns {number|null} null when the zone is unknown
 */
export function zoneOffsetSeconds(ts, timeZone) {
  try {
    const p = zonedParts(ts, timeZone);
    const wallClockAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    return Math.round((wallClockAsUtc - Math.floor(ts / 1000) * 1000) / 1000);
  } catch {
    return null;
  }
}

/**
 * The instant of local midnight that starts a calendar day in a time zone (handles DST).
 * @param {string} dateKey 'YYYY-MM-DD'
 * @param {string} timeZone IANA zone
 * @returns {number|null} epoch ms, or null when the zone is unknown
 */
export function localMidnight(dateKey, timeZone) {
  const [year, month, day] = String(dateKey).split('-').map(Number);
  const wallClockAsUtc = Date.UTC(year, month - 1, day);
  const firstGuess = zoneOffsetSeconds(wallClockAsUtc, timeZone);
  if (firstGuess === null || !Number.isFinite(wallClockAsUtc)) return null;
  // Re-check the offset at the candidate instant, in case a DST change lies in between.
  const offset = zoneOffsetSeconds(wallClockAsUtc - firstGuess * 1000, timeZone) ?? firstGuess;
  const candidate = wallClockAsUtc - offset * 1000;
  // Where clocks spring forward at midnight (Chile, Cuba), 00:00 does not exist and the candidate lands
  // an hour early, on the previous day. The day then starts at the change itself (01:00 local).
  const p = zonedParts(candidate, timeZone);
  const shownAsUtc = Date.UTC(p.year, p.month - 1, p.day);
  if (shownAsUtc < wallClockAsUtc) {
    const before = zoneOffsetSeconds(candidate, timeZone) ?? offset;
    return candidate + (offset - before) * 1000;
  }
  return candidate;
}

/**
 * 'YYYY-MM-DD' list of `count` consecutive calendar days starting at `startDate`.
 * @param {string} startDate
 * @param {number} count
 * @returns {string[]}
 */
export function consecutiveDates(startDate, count) {
  const [year, month, day] = String(startDate).split('-').map(Number);
  const start = Date.UTC(year, month - 1, day);
  return Array.from({ length: Math.max(0, count) }, (_, i) => isoDate(start + i * DAY_MS));
}

function isoDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/* ------------------------------------------------------------------------------------------ */
/* Normalisation: raw Open-Meteo JSON → ForecastBundle                                         */
/* ------------------------------------------------------------------------------------------ */

/**
 * Turn raw Open-Meteo forecast (+ optional air-quality) JSON into a ForecastBundle. Pure.
 *
 * - Hours keep the API's absolute instants (ms), sorted and gap-filled so they are contiguous.
 * - Air quality is joined onto forecast hours by timestamp. Hours past the air-quality
 *   horizon (about 5 days) keep null values.
 * - Open-Meteo applies today's UTC offset to every timestamp in a response. DayPoint.ts is
 *   therefore recomputed as the true local midnight of each date, so DST weeks and
 *   historical replays line up with the place's real clock.
 * - place.timezone is filled from the response when missing. GPS places always take the
 *   response's zone, because their device-zone guess may be wrong.
 *
 * @param {object} forecastJson raw forecast or archive response (timeformat=unixtime)
 * @param {object|null} airJson raw air-quality response, or null when unavailable
 * @param {Place} place
 * @returns {ForecastBundle} kind 'live', source 'network', fetchedAt null (callers set it)
 */
export function normalizeForecast(forecastJson, airJson, place) {
  const hourly = forecastJson?.hourly;
  if (!hourly || !Array.isArray(hourly.time) || hourly.time.length === 0) {
    throw dataError('bad-response', 'The forecast arrived without hourly data.');
  }
  const apiOffset = finiteOrNull(forecastJson.utc_offset_seconds) ?? 0;
  const timezone = forecastJson.timezone || place?.timezone || 'UTC';
  const hours = buildHours(hourly, apiOffset, airLookup(airJson));
  const days = buildDays(forecastJson.daily, apiOffset, timezone);

  return {
    kind: 'live',
    source: 'network',
    stale: false,
    fetchedAt: null,
    place: normalizePlace(place, forecastJson, timezone),
    timezone,
    utcOffsetSeconds: zoneOffsetSeconds(hours[0].ts, timezone) ?? apiOffset,
    hours,
    days,
    normals: null,
    replay: null,
  };
}

/** Index air-quality hours by timestamp so they can be joined onto forecast hours. */
function airLookup(airJson) {
  const hourly = airJson?.hourly;
  if (!hourly || !Array.isArray(hourly.time)) return null;
  const offset = finiteOrNull(airJson.utc_offset_seconds) ?? 0;
  const indexByTs = new Map();
  hourly.time.forEach((t, i) => {
    const ts = toMs(t, offset);
    if (ts !== null) indexByTs.set(ts, i);
  });
  return { hourly, indexByTs };
}

function buildHours(hourly, apiOffset, air) {
  const indexByTs = new Map();
  hourly.time.forEach((t, i) => {
    const ts = toMs(t, apiOffset);
    if (ts !== null) indexByTs.set(ts, i);
  });
  const times = [...indexByTs.keys()].sort((a, b) => a - b);
  if (times.length === 0) throw dataError('bad-response', 'The forecast had no valid hours.');

  const first = times[0];
  const count = Math.min(Math.round((times[times.length - 1] - first) / HOUR_MS) + 1, MAX_HOURS);
  const hours = [];
  for (let n = 0; n < count; n += 1) {
    const ts = first + n * HOUR_MS;
    hours.push(makeHour(ts, hourly, indexByTs.get(ts), air)); // a missing hour becomes all-null
  }
  return hours;
}

function makeHour(ts, hourly, i, air) {
  const value = (name) => (i === undefined ? null : finiteOrNull(hourly[name]?.[i]));
  const j = air?.indexByTs.get(ts);
  const airValue = (name) => (j === undefined ? null : finiteOrNull(air.hourly[name]?.[j]));
  const solar = value('shortwave_radiation');
  const dayFlag = i === undefined ? undefined : hourly.is_day?.[i];

  return {
    ts,
    temp: value('temperature_2m'),
    humidity: value('relative_humidity_2m'),
    dewPoint: value('dew_point_2m'),
    apparent: value('apparent_temperature'),
    wetBulb: value('wet_bulb_temperature_2m'),
    windSpeed: value('wind_speed_10m'),
    solar,
    cloudCover: value('cloud_cover'),
    isDay: dayFlag == null ? (solar ?? 0) > 0 : dayFlag === 1 || dayFlag === true,
    weatherCode: value('weather_code'),
    uv: value('uv_index'),
    aqi: airValue('us_aqi'),
    pm25: airValue('pm2_5'),
    pm10: airValue('pm10'),
    ozone: airValue('ozone'),
    no2: airValue('nitrogen_dioxide'),
    aqiPollutant: dominantPollutant(airValue),
  };
}

/** The pollutant with the highest US-AQI sub-index this hour (null when none are known). */
function dominantPollutant(airValue) {
  let best = null;
  let bestIndex = -Infinity;
  for (const [pollutant, field] of POLLUTANT_SUBINDEX) {
    const subIndex = airValue(field);
    if (subIndex !== null && subIndex > bestIndex) {
      best = pollutant;
      bestIndex = subIndex;
    }
  }
  return best;
}

function buildDays(daily, apiOffset, timezone) {
  if (!daily || !Array.isArray(daily.time)) return [];
  const days = [];
  daily.time.forEach((t, i) => {
    const apiTs = toMs(t, apiOffset);
    if (apiTs === null) return;
    // Open-Meteo: "for daily values with unix timestamps, apply utc_offset_seconds again to get the date".
    const date = isoDate(apiTs + apiOffset * 1000);
    const value = (name) => finiteOrNull(daily[name]?.[i]);
    const instant = (name) => {
      const ms = toMs(daily[name]?.[i], apiOffset);
      return ms !== null && ms > 0 ? ms : null;
    };
    days.push({
      ts: localMidnight(date, timezone) ?? apiTs,
      date,
      tempMax: value('temperature_2m_max'),
      tempMin: value('temperature_2m_min'),
      apparentMax: value('apparent_temperature_max'),
      apparentMin: value('apparent_temperature_min'),
      uvMax: value('uv_index_max'),
      sunrise: instant('sunrise'),
      sunset: instant('sunset'),
    });
  });
  return days.sort((a, b) => a.ts - b.ts);
}

function normalizePlace(place, json, timezone) {
  const latitude = finiteOrNull(place?.latitude) ?? finiteOrNull(json.latitude);
  const longitude = finiteOrNull(place?.longitude) ?? finiteOrNull(json.longitude);
  const ownZone = place?.source === 'gps' ? null : place?.timezone;
  return {
    ...place,
    id: place?.id || placeIdFor(latitude, longitude),
    name: place?.name || 'Selected location',
    admin1: place?.admin1 || null,
    country: place?.country || null,
    countryCode: place?.countryCode ? String(place.countryCode).toUpperCase() : null,
    latitude,
    longitude,
    timezone: ownZone || json.timezone || place?.timezone || timezone,
    source: place?.source || 'search',
  };
}

/** Same formula as makePlaceId() in geo.js. It is repeated here to avoid an import cycle. */
function placeIdFor(latitude, longitude) {
  if (latitude === null || longitude === null) return 'unknown';
  const fixed = (x) => (Object.is(Number(x.toFixed(2)), -0) ? 0 : x).toFixed(2);
  return `${fixed(latitude)},${fixed(longitude)}`;
}

/** Unix seconds → ms. ISO local strings (timeformat=iso8601) are also accepted, using the offset. */
function toMs(t, offsetSeconds) {
  if (typeof t === 'number' && Number.isFinite(t)) return t * 1000;
  if (typeof t === 'string' && t) {
    const ms = Date.parse(`${t.length === 10 ? `${t}T00:00` : t}Z`);
    return Number.isFinite(ms) ? ms - offsetSeconds * 1000 : null;
  }
  return null;
}

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function hasCoordinates(place) {
  return finiteOrNull(place?.latitude) !== null && finiteOrNull(place?.longitude) !== null;
}

/* ------------------------------------------------------------------------------------------ */
/* Live bundle: network + cache                                                                */
/* ------------------------------------------------------------------------------------------ */

/**
 * Fetch forecast and air quality in parallel and normalise them. If only air quality fails,
 * the bundle still loads (with null AQI) because heat guidance matters most.
 * @param {Place} place
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<ForecastBundle>} source 'network', fetchedAt = now
 */
export async function fetchLiveBundle(place, { signal } = {}) {
  if (!hasCoordinates(place)) throw dataError('no-place', 'Choose a location first.');
  const [forecast, air] = await Promise.allSettled([
    fetchJson(forecastUrl(place), { signal }),
    fetchJson(airQualityUrl(place), { signal, service: 'air-quality service' }),
  ]);
  if (forecast.status === 'rejected') throw forecast.reason;
  if (air.status === 'rejected' && !isAbortError(air.reason)) {
    console.warn('HeatWise: air-quality data is unavailable.', air.reason?.message);
  }
  const bundle = normalizeForecast(forecast.value, air.status === 'fulfilled' ? air.value : null, place);
  bundle.fetchedAt = Date.now();
  return bundle;
}

/**
 * Load the live bundle for a place, preferring a fresh cache.
 * - Cached and younger than 30 min (and !force): returned without any network request.
 * - Otherwise fetched and cached. On failure the cached bundle is returned with
 *   stale = true plus the error. With nothing cached, bundle is null.
 * Never rejects.
 * @param {Place} place
 * @param {{ force?: boolean, signal?: AbortSignal }} [options]
 * @returns {Promise<{ bundle: ForecastBundle|null, error: Error|null }>}
 */
export async function loadLiveBundle(place, { force = false, signal } = {}) {
  const cached = getCachedBundle(place);
  if (cached && !force && isFresh(cached)) return { bundle: cached, error: null };
  try {
    const bundle = await fetchLiveBundle(place, { signal });
    writeJson(bundleKey(place), bundle);
    return { bundle, error: null };
  } catch (error) {
    if (cached && !isAbortError(error)) cached.stale = true;
    return { bundle: cached, error };
  }
}

/**
 * The bundle saved for a place on this device, if any. It is flagged stale when older than 3 h.
 * @param {Place} place
 * @returns {ForecastBundle|null} source 'cache'
 */
export function getCachedBundle(place) {
  if (!place) return null;
  const stored = readJson(bundleKey(place));
  if (!isBundleLike(stored)) return null;
  const age = Date.now() - stored.fetchedAt;
  // Labels follow the place as it is now. The time zone stays the one the forecast confirmed.
  const timezone = stored.place.timezone || place.timezone || stored.timezone;
  return {
    ...stored,
    source: 'cache',
    stale: age < 0 || age > CACHE_STALE_MS,
    place: { ...stored.place, ...definedFields(place), timezone },
  };
}

function isFresh(bundle) {
  const age = Date.now() - bundle.fetchedAt;
  return age >= 0 && age < CACHE_FRESH_MS;
}

function isBundleLike(value) {
  return Boolean(value)
    && Array.isArray(value.hours) && value.hours.length > 0
    && Array.isArray(value.days)
    && Number.isFinite(value.fetchedAt)
    && typeof value.timezone === 'string'
    && typeof value.place === 'object' && value.place !== null;
}

function definedFields(object) {
  return Object.fromEntries(Object.entries(object ?? {}).filter(([, v]) => v !== null && v !== undefined));
}

function bundleKey(place) {
  const id = place.id || placeIdFor(finiteOrNull(place.latitude), finiteOrNull(place.longitude));
  return `${BUNDLE_KEY_PREFIX}${id}`;
}

/* ------------------------------------------------------------------------------------------ */
/* Climate normals                                                                             */
/* ------------------------------------------------------------------------------------------ */

const normalsMemo = new Map(); // storage key → ClimateNormals (this session only)

/**
 * Local climate normals: how hot days usually get here at this time of year.
 * The daily max/min history is cached on the device forever (per 0.1° cell and year range).
 * Normals are then built with buildNormals() from ./climate.js. Never rejects.
 * @param {Place} place
 * @param {{ endYear?: number, years?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<object|null>} ClimateNormals, or null when unavailable
 */
export async function loadNormals(place, {
  endYear = new Date().getFullYear() - 1, years = 10, signal,
} = {}) {
  if (!hasCoordinates(place)) return null;
  const startYear = endYear - years + 1;
  const key = `${NORMALS_KEY_PREFIX}${normalsCell(place)}:${startYear}-${endYear}`;
  if (normalsMemo.has(key)) return normalsMemo.get(key);

  try {
    let input = readJson(key);
    if (!isNormalsInput(input)) {
      const url = archiveDailyUrl(place, `${startYear}-01-01`, archiveEndDate(endYear));
      const json = await fetchJson(url, { signal, service: 'climate history service' });
      input = normalsInputFromArchive(json, [startYear, endYear]);
      writeJson(key, input);
    }
    const normals = await normalsFromInput(input);
    if (normals) normalsMemo.set(key, normals);
    return normals;
  } catch (error) {
    // Offline is expected (normals simply load next time); other failures are worth a warning.
    if (!isAbortError(error) && error?.code !== 'offline') console.warn('HeatWise: local climate context is unavailable.', error?.message);
    return null;
  }
}

/**
 * Convert an archive daily response into compact normals input. This is the same shape the
 * replay files carry: { startDate, baseline, tempMax[], tempMin[] }, one value per consecutive day.
 * @param {object} archiveJson raw archive response with daily temperature_2m_max/min
 * @param {[number, number]} baseline inclusive years
 * @returns {{ startDate: string, baseline: number[], tempMax: (number|null)[], tempMin: (number|null)[] }}
 */
export function normalsInputFromArchive(archiveJson, baseline) {
  const daily = archiveJson?.daily;
  if (!daily || !Array.isArray(daily.time) || daily.time.length === 0) {
    throw dataError('bad-response', 'The climate history arrived without daily data.');
  }
  const offset = finiteOrNull(archiveJson.utc_offset_seconds) ?? 0;
  const dates = daily.time.map((t) => isoDate(toMs(t, offset) + offset * 1000));
  const startDate = dates[0];
  const dayIndex = (date) => Math.round((Date.parse(date) - Date.parse(startDate)) / DAY_MS);
  const length = dayIndex(dates[dates.length - 1]) + 1;
  const tempMax = new Array(length).fill(null);
  const tempMin = new Array(length).fill(null);
  dates.forEach((date, i) => {
    const k = dayIndex(date);
    if (k < 0 || k >= length) return;
    tempMax[k] = round1(daily.temperature_2m_max?.[i]);
    tempMin[k] = round1(daily.temperature_2m_min?.[i]);
  });
  return { startDate, baseline: [...baseline], tempMax, tempMin };
}

/**
 * Build ClimateNormals from compact input, by expanding the dates and calling buildNormals()
 * from ./climate.js (imported lazily so a problem there can never break forecasts).
 * Never rejects.
 * @param {{ startDate: string, baseline: number[], tempMax: number[], tempMin: number[] }} input
 * @returns {Promise<object|null>} ClimateNormals or null
 */
export async function normalsFromInput(input) {
  if (!isNormalsInput(input)) return null;
  try {
    const { buildNormals } = await import('./climate.js');
    const dates = consecutiveDates(input.startDate, input.tempMax.length);
    const normals = buildNormals(
      { dates, tempMax: input.tempMax, tempMin: input.tempMin },
      { windowDays: 15, baseline: input.baseline },
    );
    return normals ?? null;
  } catch (error) {
    console.warn('HeatWise: climate normals could not be computed.', error?.message);
    return null;
  }
}

/** Normals are shared by every place in the same 0.1° cell, e.g. '-23.7,133.9'. */
function normalsCell(place) {
  return `${Number(place.latitude).toFixed(1)},${Number(place.longitude).toFixed(1)}`;
}

function isNormalsInput(value) {
  return Boolean(value)
    && /^\d{4}-\d{2}-\d{2}$/.test(value.startDate)
    && Array.isArray(value.baseline) && value.baseline.length === 2
    && Array.isArray(value.tempMax) && value.tempMax.length > 300
    && Array.isArray(value.tempMin) && value.tempMin.length === value.tempMax.length;
}

/** Reanalysis lags real time by about 5 days, so never ask for more recent days. */
function archiveEndDate(endYear) {
  const wanted = `${endYear}-12-31`;
  const latest = isoDate(Date.now() - 6 * DAY_MS);
  return wanted < latest ? wanted : latest;
}

function round1(value) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
}

/* ------------------------------------------------------------------------------------------ */
/* Storage (optional; every call is guarded)                                                   */
/* ------------------------------------------------------------------------------------------ */

function storage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // e.g. SecurityError when the browser blocks site data
  }
}

function readJson(key) {
  try {
    const raw = storage()?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJson(key, value) {
  const store = storage();
  if (!store) return false;
  let text;
  try {
    text = JSON.stringify(value);
    store.setItem(key, text);
    return true;
  } catch {
    // Probably over quota: drop other saved forecasts (they can be re-fetched) and retry once.
    removeOtherBundles(store, key);
    try {
      if (text) store.setItem(key, text);
      return Boolean(text);
    } catch {
      return false;
    }
  }
}

/**
 * Free storage: remove the saved forecasts and climate history of places that are no longer saved.
 * They are never cleaned up otherwise, and each takes tens of kilobytes. Never throws.
 * @param {Place[]} places the saved places whose data must stay
 * @returns {number} how many entries were removed
 */
export function pruneSavedData(places) {
  const store = storage();
  if (!store) return 0;
  const keep = (Array.isArray(places) ? places : []).filter(hasCoordinates);
  const bundleKeys = new Set(keep.map((place) => bundleKey(place)));
  const normalsPrefixes = keep.map((place) => `${NORMALS_KEY_PREFIX}${normalsCell(place)}:`);
  let removed = 0;
  try {
    const unused = [];
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (!key) continue;
      if (key.startsWith(BUNDLE_KEY_PREFIX) && !bundleKeys.has(key)) unused.push(key);
      else if (key.startsWith(NORMALS_KEY_PREFIX) && !normalsPrefixes.some((prefix) => key.startsWith(prefix))) unused.push(key);
    }
    for (const key of unused) {
      store.removeItem(key);
      removed += 1;
    }
  } catch {
    // Best effort: storage may be blocked.
  }
  return removed;
}

function removeOtherBundles(store, keepKey) {
  try {
    const keys = [];
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key && key.startsWith(BUNDLE_KEY_PREFIX) && key !== keepKey) keys.push(key);
    }
    keys.forEach((key) => store.removeItem(key));
  } catch {
    // Nothing else we can do; caching is best-effort.
  }
}
