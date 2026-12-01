/**
 * Places: search (Open-Meteo geocoding), "use my location" (browser geolocation plus a
 * reverse-geocode lookup for a friendly name), ids and display labels.
 *
 * Privacy: GPS coordinates are rounded to 0.01° (about 1 km) before they are stored or
 * sent anywhere.
 */

import { ENDPOINTS, fetchJson } from './api.js';

/** Free reverse-geocoding endpoint for browsers (no key, coordinates only). */
export const REVERSE_GEOCODE_URL = 'https://api.bigdatacloud.net/data/reverse-geocode-client';

const SEARCH_SERVICE = 'location search';
const COORDINATE_QUERY = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

/**
 * Stable id for a place: its coordinates to 2 decimals (about 1 km), e.g. '45.52,-122.68'.
 * @param {number} lat
 * @param {number} lon
 * @returns {string}
 */
export function makePlaceId(lat, lon) {
  return `${fixed2(lat)},${fixed2(lon)}`;
}

function fixed2(value) {
  const text = Number(value).toFixed(2);
  return text === '-0.00' ? '0.00' : text;
}

/**
 * Search towns and cities by name (or postcode) with Open-Meteo geocoding.
 * Typing coordinates such as "45.52, -122.68" also works.
 * @param {string} query at least 2 characters
 * @param {{ signal?: AbortSignal, count?: number }} [options]
 * @returns {Promise<object[]>} Place[] with source 'search'. Rejects on network failure
 *   (error.code as in fetchJson), or with name 'AbortError' when cancelled.
 */
export async function searchPlaces(query, { signal, count = 8 } = {}) {
  const text = String(query ?? '').trim();
  if (text.length < 2) return [];

  const coordinates = parseCoordinates(text);
  if (coordinates) return [coordinatePlace(coordinates.latitude, coordinates.longitude)];

  const json = await fetchJson(geocodingUrl(text, { count }), { signal, service: SEARCH_SERVICE });
  const results = Array.isArray(json?.results) ? json.results : [];
  const places = results.map(placeFromGeocoding).filter(Boolean);
  // Two results can round to the same id (for example a city and its centre). Keep the first.
  return places.filter((place, i) => places.findIndex((other) => other.id === place.id) === i);
}

/**
 * URL of an Open-Meteo geocoding search.
 * @param {string} query
 * @param {{ count?: number }} [options]
 * @returns {string}
 */
export function geocodingUrl(query, { count = 8 } = {}) {
  const params = new URLSearchParams({ name: query, count: String(count), language: 'en', format: 'json' });
  return `${ENDPOINTS.geocoding}?${params}`;
}

function placeFromGeocoding(result) {
  const latitude = Number(result?.latitude);
  const longitude = Number(result?.longitude);
  if (!result?.name || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return {
    id: makePlaceId(latitude, longitude),
    name: String(result.name),
    admin1: result.admin1 || null,
    country: result.country || null,
    countryCode: result.country_code ? String(result.country_code).toUpperCase() : null,
    latitude: round(latitude, 4),
    longitude: round(longitude, 4),
    timezone: result.timezone || null,
    source: 'search',
  };
}

function parseCoordinates(text) {
  const match = COORDINATE_QUERY.exec(text);
  if (!match) return null;
  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  const valid = Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
  return valid ? { latitude, longitude } : null;
}

function coordinatePlace(latitude, longitude) {
  const lat = round(latitude, 2);
  const lon = round(longitude, 2);
  return {
    id: makePlaceId(lat, lon),
    name: `${fixed2(lat)}, ${fixed2(lon)}`,
    admin1: null,
    country: null,
    countryCode: null,
    latitude: lat,
    longitude: lon,
    timezone: null, // filled in from the forecast
    source: 'search',
  };
}

/** Name of a GPS place whose name lookup failed. */
export const MY_LOCATION_NAME = 'My location';

/**
 * Find the device's location, then look up a friendly place name.
 * If the name lookup fails, the place is called 'My location' (countryCode null).
 * The timezone is left null: the forecast supplies the place's real zone (the device's own zone
 * may be wrong, e.g. while travelling), and saving it would overwrite a saved place's zone.
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<object>} Place with source 'gps'
 * @throws {Error} with .code 'unsupported' | 'denied' | 'unavailable' | 'timeout'
 */
export async function locateMe({ timeoutMs = 10000 } = {}) {
  const position = await currentPosition(timeoutMs);
  const latitude = round(position.coords.latitude, 2);
  const longitude = round(position.coords.longitude, 2);
  const details = await reverseGeocode(latitude, longitude).catch(() => null);
  return {
    id: makePlaceId(latitude, longitude),
    name: details?.name || MY_LOCATION_NAME,
    admin1: details?.admin1 || null,
    country: details?.country || null,
    countryCode: details?.countryCode || null,
    latitude,
    longitude,
    timezone: null, // filled in from the forecast
    source: 'gps',
  };
}

const GEO_MESSAGES = {
  unsupported: "This browser can't share your location. Please search for your town instead.",
  denied: 'Location access is turned off for this site. Search for your town instead, or allow location in your browser settings.',
  unavailable: "Your location isn't available right now. Please search for your town instead.",
  timeout: 'Finding your location took too long. Try again, or search for your town.',
};

function geoError(code) {
  const error = new Error(GEO_MESSAGES[code]);
  error.name = 'GeolocationError';
  error.code = code;
  return error;
}

/** Promise wrapper around getCurrentPosition with typed errors and a hard time limit. */
function currentPosition(timeoutMs) {
  return new Promise((resolve, reject) => {
    const geolocation = globalThis.navigator?.geolocation;
    if (!geolocation || globalThis.isSecureContext === false) {
      reject(geoError('unsupported'));
      return;
    }
    let settled = false;
    let guard = null;
    const finish = (position, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      if (error) reject(error);
      else resolve(position);
    };
    // The browser's own timeout ignores the time spent on the permission prompt. This guard
    // stops the UI from waiting forever if the prompt is ignored.
    guard = setTimeout(() => finish(null, geoError('timeout')), timeoutMs + 20000);
    const codes = { 1: 'denied', 2: 'unavailable', 3: 'timeout' };
    try {
      geolocation.getCurrentPosition(
        (position) => finish(position, null),
        (failure) => finish(null, geoError(codes[failure?.code] || 'unavailable')),
        { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 10 * 60 * 1000 },
      );
    } catch {
      finish(null, geoError('unsupported'));
    }
  });
}

/** Friendly name for coordinates via BigDataCloud's free client-side endpoint. */
async function reverseGeocode(latitude, longitude) {
  const params = new URLSearchParams({
    latitude: String(latitude),
    longitude: String(longitude),
    localityLanguage: 'en',
  });
  const json = await fetchJson(`${REVERSE_GEOCODE_URL}?${params}`, {
    timeoutMs: 8000,
    retries: 0,
    service: SEARCH_SERVICE,
  });
  const countryCode = /^[a-z]{2}$/i.test(json?.countryCode ?? '') ? json.countryCode.toUpperCase() : null;
  return {
    name: json?.city || json?.locality || json?.principalSubdivision || null,
    admin1: json?.principalSubdivision || null,
    country: countryName(countryCode) || cleanCountryName(json?.countryName),
    countryCode,
  };
}

/** Short English country name from its code, e.g. 'US' → 'United States'. */
function countryName(code) {
  if (!code) return null;
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) || null;
  } catch {
    return null;
  }
}

/** BigDataCloud uses official names such as 'United States of America (the)'. */
function cleanCountryName(name) {
  return name ? String(name).replace(/\s*\(the\)\s*$/i, '').trim() || null : null;
}

/**
 * Human label for a place. Repeated parts are dropped ('Singapore, Singapore' → 'Singapore').
 * @param {object|null} place
 * @param {{ short?: boolean }} [options]
 * @returns {string} 'Portland, Oregon, United States', or short: 'Portland, Oregon'
 *   ('Portland, United States' when there is no state/province)
 */
export function placeLabel(place, { short = false } = {}) {
  if (!place) return '';
  const parts = [];
  const add = (part) => {
    const text = typeof part === 'string' ? part.trim() : '';
    if (text && !parts.some((existing) => existing.toLowerCase() === text.toLowerCase())) parts.push(text);
  };
  add(place.name || coordinateLabel(place));
  add(place.admin1);
  add(place.country);
  return (short ? parts.slice(0, 2) : parts).join(', ');
}

function coordinateLabel(place) {
  const { latitude, longitude } = place;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return 'Unknown place';
  return `${fixed2(latitude)}, ${fixed2(longitude)}`;
}

function round(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
