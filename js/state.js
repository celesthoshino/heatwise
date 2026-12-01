/**
 * HeatWise state.
 *
 * Two stores:
 *  - **state** (persisted in localStorage): settings, profile, places, people, cool places, checklist ticks.
 *    Always replaced immutably: `updateState(mutator)` runs the mutator on a structured clone.
 *  - **session** (in memory only): live/replay mode, loading status, the forecast bundle and its risk result.
 *
 * Loading is defensive: corrupt JSON, missing keys, wrong types or blocked storage all fall back to defaults,
 * so the app can always start.
 */
import { DEFAULT_PROFILE } from './risk.js';
import { pruneSavedData } from './api.js';

export const STORAGE_KEY = 'heatwise:state:v1';

/** Shape of a person the user checks on (see People view). */
export const DEFAULT_PERSON = Object.freeze({
  id: '',
  name: '',
  relation: 'neighbour',
  phone: '',
  notes: '',
  ageGroup: 'older',
  livesAlone: false,
  homeCooling: 'ac',
  hasCondition: false,
  checkTimes: ['10:00', '16:00'],
  checkins: [],
});

export const DEFAULT_STATE = Object.freeze({
  version: 1,
  onboarded: false,
  settings: Object.freeze({
    units: 'auto', // auto | metric | imperial
    theme: 'auto', // auto | light | dark
    textSize: 'normal', // normal | large
    timeFormat: 'auto', // auto | 12h | 24h
    emergencyOverride: '',
  }),
  profile: Object.freeze({ ...DEFAULT_PROFILE }),
  places: Object.freeze([]),
  activePlaceId: null,
  people: Object.freeze([]),
  coolPlaces: Object.freeze([]),
  checklist: Object.freeze({}),
});

/* ------------------------------------------------------------------------------------------------
 * Validation helpers (used when loading from storage)
 * ---------------------------------------------------------------------------------------------- */

const ALLOWED = {
  units: ['auto', 'metric', 'imperial'],
  theme: ['auto', 'light', 'dark'],
  textSize: ['normal', 'large'],
  timeFormat: ['auto', '12h', '24h'],
  ageGroup: ['baby', 'child', 'teen', 'adult', 'older', 'senior'],
  homeCooling: ['ac', 'fan', 'none'],
  conditions: ['heart', 'lung', 'kidney', 'diabetes', 'mental', 'other'],
  relation: ['neighbour', 'family', 'friend', 'client', 'other'],
  placeSource: ['search', 'gps', 'replay'],
};
const MAX_PLACES = 12;
const MAX_CHECKINS = 20;
const MAX_CHECKLIST_DAYS = 30;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
const bool = (value, fallback) => (typeof value === 'boolean' ? value : fallback);
const str = (value, fallback = '', max = 200) => (typeof value === 'string' ? value.slice(0, max) : fallback);
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const optStr = (value, max = 120) => (typeof value === 'string' && value.trim() ? value.slice(0, max) : null);

/** Deep-ish clone of a default (DEFAULT_STATE is frozen; callers get mutable copies). */
const fresh = (value) => structuredClone(value);

/**
 * Stable id for a place, matching geo.js makePlaceId (lat/lon to 2 decimals).
 * @param {number} lat
 * @param {number} lon
 */
const placeIdFor = (lat, lon) => `${lat.toFixed(2)},${lon.toFixed(2)}`;

/**
 * Clean up a Place (see the data contract). Returns null when unusable.
 * @param {unknown} input
 * @returns {object|null}
 */
export function normalizePlace(input) {
  if (!isObject(input)) return null;
  const latitude = Number(input.latitude);
  const longitude = Number(input.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const countryCode = optStr(input.countryCode, 2);
  return {
    id: typeof input.id === 'string' && input.id ? input.id : placeIdFor(latitude, longitude),
    name: str(input.name, '', 120).trim() || 'Unnamed place',
    admin1: optStr(input.admin1),
    country: optStr(input.country),
    countryCode: countryCode ? countryCode.toUpperCase() : null,
    latitude,
    longitude,
    timezone: optStr(input.timezone, 64),
    source: pick(input.source, ALLOWED.placeSource, 'search'),
  };
}

/** Names a place gets when nothing better is known (a GPS fix whose name lookup failed; no name at all). */
const FALLBACK_PLACE_NAMES = new Set(['My location', 'Unnamed place']);

/**
 * Update a saved place with a new copy of it (same id) without losing what the new copy does not know.
 * A GPS fix whose name lookup failed (offline, blocked) arrives as 'My location' with no country or
 * time zone; it must not wipe the saved name, country (emergency number, units) or time zone.
 * @param {object} existing the saved Place
 * @param {object} incoming a normalized Place with the same id
 * @returns {object} the merged Place
 */
export function mergePlace(existing, incoming) {
  const merged = { ...existing };
  for (const [key, value] of Object.entries(incoming ?? {})) {
    if (value !== null && value !== undefined && value !== '') merged[key] = value;
  }
  if (FALLBACK_PLACE_NAMES.has(incoming?.name) && existing?.name && !FALLBACK_PLACE_NAMES.has(existing.name)) {
    merged.name = existing.name;
  }
  return merged;
}

/** Valid 'HH:MM' 24-hour time. */
const isClock = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

/**
 * Clean up a Person, filling defaults. Returns null when unusable.
 * @param {unknown} input
 * @returns {object|null}
 */
export function normalizePerson(input) {
  if (!isObject(input)) return null;
  const id = str(input.id, '', 64);
  if (!id) return null;
  const checkTimes = Array.isArray(input.checkTimes) ? input.checkTimes.filter(isClock).slice(0, 6) : null;
  const checkins = Array.isArray(input.checkins) ? input.checkins.filter(finite).sort((a, b) => a - b).slice(-MAX_CHECKINS) : [];
  return {
    ...input,
    id,
    name: str(input.name, '', 80).trim() || 'Someone',
    relation: pick(input.relation, ALLOWED.relation, DEFAULT_PERSON.relation),
    phone: str(input.phone, '', 40),
    notes: str(input.notes, '', 1000),
    ageGroup: pick(input.ageGroup, ALLOWED.ageGroup, DEFAULT_PERSON.ageGroup),
    livesAlone: bool(input.livesAlone, DEFAULT_PERSON.livesAlone),
    homeCooling: pick(input.homeCooling, ALLOWED.homeCooling, DEFAULT_PERSON.homeCooling),
    hasCondition: bool(input.hasCondition, DEFAULT_PERSON.hasCondition),
    checkTimes: checkTimes && checkTimes.length ? checkTimes : [...DEFAULT_PERSON.checkTimes],
    checkins,
  };
}

/** Clean up a saved cool place ({ id, name, address, hours, notes }). */
function normalizeCoolPlace(input) {
  if (!isObject(input)) return null;
  const id = str(input.id, '', 64);
  if (!id) return null;
  return {
    ...input,
    id,
    name: str(input.name, '', 120).trim() || 'Cool place',
    address: str(input.address, '', 240),
    hours: str(input.hours, '', 120),
    notes: str(input.notes, '', 1000),
  };
}

function normalizeSettings(input) {
  const src = isObject(input) ? input : {};
  const d = DEFAULT_STATE.settings;
  return {
    ...src, // keep unknown keys other modules may have added
    units: pick(src.units, ALLOWED.units, d.units),
    theme: pick(src.theme, ALLOWED.theme, d.theme),
    textSize: pick(src.textSize, ALLOWED.textSize, d.textSize),
    timeFormat: pick(src.timeFormat, ALLOWED.timeFormat, d.timeFormat),
    emergencyOverride: str(src.emergencyOverride, '', 16).replace(/[^\d+*#]/g, ''),
  };
}

function normalizeProfile(input) {
  const src = isObject(input) ? input : {};
  const d = DEFAULT_PROFILE;
  return {
    ...src,
    name: str(src.name, d.name ?? '', 40),
    ageGroup: pick(src.ageGroup, ALLOWED.ageGroup, d.ageGroup),
    pregnant: bool(src.pregnant, d.pregnant),
    conditions: Array.isArray(src.conditions)
      ? [...new Set(src.conditions.filter((c) => ALLOWED.conditions.includes(c)))]
      : [...(d.conditions ?? [])],
    medications: bool(src.medications, d.medications),
    homeCooling: pick(src.homeCooling, ALLOWED.homeCooling, d.homeCooling),
    livesAlone: bool(src.livesAlone, d.livesAlone),
    outdoorWork: bool(src.outdoorWork, d.outdoorWork),
    acclimatized: bool(src.acclimatized, d.acclimatized),
  };
}

/** Keep only the most recent checklist days ('YYYY-MM-DD|placeId' keys). */
function normalizeChecklist(input) {
  if (!isObject(input)) return {};
  const entries = Object.entries(input)
    .filter(([key, value]) => /^\d{4}-\d{2}-\d{2}\|/.test(key) && isObject(value))
    .map(([key, value]) => [key, Object.fromEntries(Object.entries(value).filter(([, v]) => v === true))])
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .slice(0, MAX_CHECKLIST_DAYS * 3);
  return Object.fromEntries(entries);
}

/** Drop duplicates (by id) and unusable entries. */
function uniqueBy(list, normalize) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const clean = normalize(item);
    if (clean && !seen.has(clean.id)) {
      seen.add(clean.id);
      out.push(clean);
    }
  }
  return out;
}

/**
 * Bring stored data up to the current version. Add a step here whenever DEFAULT_STATE changes shape.
 * @param {object} input
 * @returns {object}
 */
function migrate(input) {
  const data = { ...input };
  // v0 (pre-release) → v1: nothing to transform; future versions add steps here.
  data.version = 1;
  return data;
}

/**
 * Turn anything (parsed JSON, null, garbage) into a complete, valid state object.
 * @param {unknown} input
 * @returns {object}
 */
export function normalizeState(input) {
  if (!isObject(input)) return fresh(DEFAULT_STATE);
  const src = migrate(input);
  const places = uniqueBy(src.places, normalizePlace).slice(0, MAX_PLACES);
  const activePlaceId = places.some((p) => p.id === src.activePlaceId) ? src.activePlaceId : (places[0]?.id ?? null);
  return {
    ...src, // unknown top-level keys survive (forward compatibility)
    version: 1,
    onboarded: bool(src.onboarded, false),
    settings: normalizeSettings(src.settings),
    profile: normalizeProfile(src.profile),
    places,
    activePlaceId,
    people: uniqueBy(src.people, normalizePerson),
    coolPlaces: uniqueBy(src.coolPlaces, normalizeCoolPlace),
    checklist: normalizeChecklist(src.checklist),
  };
}

/* ------------------------------------------------------------------------------------------------
 * Persistence
 * ---------------------------------------------------------------------------------------------- */

function readStorage() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const text = localStorage.getItem(STORAGE_KEY);
    return text ? JSON.parse(text) : null;
  } catch (err) {
    console.warn('HeatWise: saved settings could not be read, starting fresh.', err);
    return null;
  }
}

/** Save once. Returns the error, or null when saved (or when there is no storage at all, as in Node). */
function trySave(value) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    return null;
  } catch (err) {
    return err;
  }
}

let warnedWrite = false;
function writeStorage(value) {
  let error = trySave(value);
  // Storage full: drop saved forecasts and climate history of places that are no longer saved, then retry.
  if (error && pruneSavedData(value?.places) > 0) error = trySave(value);
  if (!error) return;
  // Blocked or still full: keep working in memory, and tell the person once (session.saveFailed shows a
  // banner), because otherwise every change would silently be lost when they close the app.
  if (!warnedWrite) console.warn('HeatWise: could not save settings on this device.', error);
  warnedWrite = true;
  if (!session.saveFailed) updateSession((draft) => { draft.saveFailed = true; });
}

/** Call each listener, isolating failures so one bad subscriber cannot break the others. */
function notify(listeners, next, prev) {
  for (const listener of [...listeners]) {
    try {
      listener(next, prev);
    } catch (err) {
      console.error('HeatWise: state listener failed', err);
    }
  }
}

/* ------------------------------------------------------------------------------------------------
 * Persisted state API
 * ---------------------------------------------------------------------------------------------- */

let state = normalizeState(readStorage());
const stateListeners = new Set();

/**
 * Current persisted state. Treat it as read-only; change it with updateState().
 * @returns {object}
 */
export function getState() {
  return state;
}

/**
 * Change state: the mutator edits a deep copy (or returns a replacement), which is then saved
 * and broadcast to subscribers.
 * @param {(draft: object) => (object|void)} mutator
 * @returns {object} the new state
 */
export function updateState(mutator) {
  const prev = state;
  const draft = structuredClone(prev);
  const result = typeof mutator === 'function' ? mutator(draft) : undefined;
  const next = isObject(result) ? result : draft;
  state = next;
  writeStorage(next);
  notify(stateListeners, next, prev);
  return next;
}

/**
 * Listen for state changes.
 * @param {(state: object, prev: object) => void} listener
 * @returns {() => void} unsubscribe
 */
export function subscribe(listener) {
  stateListeners.add(listener);
  return () => stateListeners.delete(listener);
}

/**
 * Reset everything to defaults and remove the saved copy.
 * @returns {object} the new (default) state
 */
export function resetState() {
  const prev = state;
  state = fresh(DEFAULT_STATE);
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage blocked: nothing to remove.
  }
  notify(stateListeners, state, prev);
  return state;
}

// Keep several open tabs in sync: when another tab saves, adopt its state.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return;
    const prev = state;
    let parsed = null;
    try {
      parsed = event.newValue ? JSON.parse(event.newValue) : null;
    } catch {
      return;
    }
    state = normalizeState(parsed);
    notify(stateListeners, state, prev);
  });
}

/* ------------------------------------------------------------------------------------------------
 * Session (memory only)
 * ---------------------------------------------------------------------------------------------- */

const DEFAULT_SESSION = Object.freeze({
  mode: 'live', // live | replay
  status: 'idle', // idle | loading | ready | error
  error: null, // friendly message or null
  bundle: null, // ForecastBundle (treated as immutable — replace, don't edit)
  risk: null, // RiskResult for bundle
  nowIndex: 0,
  offline: false,
  saveFailed: false, // true once a change could not be saved on this device (storage blocked or full)
  replay: null, // { presetId, playing, speed, stepMs }
});

let session = { ...DEFAULT_SESSION };
const sessionListeners = new Set();

/**
 * Current session snapshot (read-only).
 * @returns {object}
 */
export function getSession() {
  return session;
}

/**
 * Change the session. The mutator gets a shallow copy (bundle and risk are shared, never edit them
 * in place — assign new objects instead).
 * @param {(draft: object) => (object|void)} mutator
 * @returns {object} the new session
 */
export function updateSession(mutator) {
  const prev = session;
  const draft = { ...prev, replay: prev.replay ? { ...prev.replay } : null };
  const result = typeof mutator === 'function' ? mutator(draft) : undefined;
  session = isObject(result) ? result : draft;
  notify(sessionListeners, session, prev);
  return session;
}

/**
 * Listen for session changes.
 * @param {(session: object, prev: object) => void} listener
 * @returns {() => void} unsubscribe
 */
export function subscribeSession(listener) {
  sessionListeners.add(listener);
  return () => sessionListeners.delete(listener);
}
