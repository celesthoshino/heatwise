/**
 * HeatWise app shell.
 *
 * Responsibilities:
 *  1. Router      — hash routes (#/today, #/learn/symptoms …) → lazily loaded view modules.
 *  2. Data flow   — live forecast for the active place (cached first, then network, then climate normals),
 *                   and the risk result recomputed whenever data, profile, units or the hour change.
 *  3. Replay      — historical heatwaves played hour by hour through the same engine.
 *  4. Chrome      — header, navigation, banners (offline / stale / replay bar) and footer.
 *  5. ctx/actions — the context object and the actions every view receives.
 *  6. Resilience  — a view that fails shows a friendly error card with "Try again", never a blank page.
 *
 * For tests and the demo recorder: window.__heatwise = { actions, getState, getSession, ready }.
 */
import {
  getState, updateState, subscribe, resetState, normalizeState, normalizePlace, normalizePerson, mergePlace,
  getSession, updateSession, subscribeSession, DEFAULT_PERSON,
} from './state.js';
import { html, raw, setHTML, icon, toast, confirmDialog, announce, delegate } from './ui.js';
import { brandMarkSvg } from './icons.js';
import { resolveUnits, makeFormatter, localParts } from './format.js';
import { computeRisk, hourIndexAt, coversTime, DEFAULT_PROFILE } from './risk.js';
import { loadLiveBundle, loadNormals, getCachedBundle, ATTRIBUTION } from './api.js';
import { placeLabel, makePlaceId } from './geo.js';
import { emergencyFor } from './emergency.js';
import { REPLAY_PRESETS, loadReplay } from './replay.js';
import { openPlacePicker as openPickerModal } from './components/place-picker.js';

export const APP_VERSION = '1.0.0';

/* ================================================================================================
 * Configuration
 * ============================================================================================== */

/** Route name → view module (relative to this file) and fallback title. */
const ROUTES = {
  welcome: { module: './views/onboarding.js', title: 'Welcome' },
  today: { module: './views/today.js', title: 'Today' },
  plan: { module: './views/plan.js', title: 'Plan' },
  week: { module: './views/week.js', title: '7 days' },
  people: { module: './views/people.js', title: 'People' },
  learn: { module: './views/learn.js', title: 'Learn' },
  settings: { module: './views/settings.js', title: 'Settings' },
  replay: { module: './views/replay.js', title: 'Heatwave replay' },
};

/** Routes that work before onboarding is finished. */
const PUBLIC_ROUTES = new Set(['welcome', 'replay', 'learn']);

/** Bottom tab bar (mobile) and the top of the sidebar (desktop). */
const NAV_ITEMS = [
  { route: 'today', label: 'Today', icon: 'sun' },
  { route: 'plan', label: 'Plan', icon: 'clock' },
  { route: 'week', label: '7 days', icon: 'chart-bar' },
  { route: 'people', label: 'People', icon: 'users' },
  { route: 'learn', label: 'Learn', icon: 'book' },
];

/** Extra sidebar items (desktop only; on mobile they are reached from the header and Today). */
const NAV_EXTRA = [
  { route: 'replay', label: 'Heatwave replay', icon: 'history', tag: 'Demo' },
  { route: 'settings', label: 'Settings', icon: 'settings' },
];

const MINUTE = 60 * 1000;
const LIVE_REFRESH_MS = 30 * MINUTE; // refresh live data this often while the page is visible
const REPLAY_STEP_MS = 900; // one replay hour per 900 ms at 1× speed
const REPLAY_SPEEDS = [1, 2, 4];
const MAX_PLACES = 12;
const MAX_CHECKLIST_KEYS = 90;

/* ================================================================================================
 * DOM references
 * ============================================================================================== */

const dom = {
  root: document.documentElement,
  app: document.getElementById('app'),
  header: document.getElementById('app-header'),
  nav: document.getElementById('app-nav'),
  banners: document.getElementById('app-banners'),
  main: document.getElementById('main'),
  footer: document.getElementById('app-footer'),
};

/* ================================================================================================
 * Small helpers
 * ============================================================================================== */

const darkQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;

const DEVICE_ZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
})();

/** The device's default clock style (12 h vs 24 h), used when the time format setting is 'auto'. */
const DEVICE_HOUR12 = (() => {
  try {
    const options = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions();
    if (typeof options.hour12 === 'boolean') return options.hour12;
    return options.hourCycle === 'h12' || options.hourCycle === 'h11';
  } catch {
    return false;
  }
})();

/** Run fn, logging (not throwing) on failure. */
function safely(label, fn, fallback = undefined) {
  try {
    return fn();
  } catch (err) {
    console.error(`HeatWise: ${label} failed`, err);
    return fallback;
  }
}

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

/** Short unique id for people and cool places. */
const newId = (prefix) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** The saved place the user is looking at (live mode), or null. */
function getActivePlace(state = getState()) {
  return state.places.find((p) => p.id === state.activePlaceId) ?? null;
}

const formatters = new Map();

/**
 * Formatter for the current settings and a place's time zone (cached; makeFormatter is not free).
 * @param {object} settings
 * @param {object|null} place
 * @param {string|null} [timeZone] overrides place.timezone (bundles always know the zone)
 */
function getFormatter(settings, place, timeZone = null) {
  const units = safely('resolving units', () => resolveUnits(settings.units, place?.countryCode ?? null), 'metric');
  const hour12 = settings.timeFormat === '12h' ? true : settings.timeFormat === '24h' ? false : DEVICE_HOUR12;
  const zone = timeZone || place?.timezone || DEVICE_ZONE;
  const key = `${units}|${hour12}|${zone}`;
  if (!formatters.has(key)) {
    let fmt;
    try {
      fmt = makeFormatter({ units, hour12, timeZone: zone });
    } catch (err) {
      console.warn(`HeatWise: unknown time zone "${zone}", using UTC`, err);
      fmt = makeFormatter({ units, hour12, timeZone: 'UTC' });
    }
    formatters.set(key, fmt);
  }
  return formatters.get(key);
}

/** Short place label that never throws. */
function shortLabel(place) {
  if (!place) return '';
  return safely('place label', () => placeLabel(place, { short: true }), place.name ?? '') || place.name || '';
}

/* ================================================================================================
 * Theme & text size
 * ============================================================================================== */

/** Apply theme ('auto' follows the OS, live) and text size to <html>. */
function applyAppearance(settings = getState().settings) {
  const theme = settings.theme === 'light' || settings.theme === 'dark'
    ? settings.theme
    : (darkQuery?.matches ? 'dark' : 'light');
  dom.root.dataset.theme = theme;
  dom.root.dataset.textSize = settings.textSize === 'large' ? 'large' : 'normal';
  // Let the browser UI (mobile status bar, PWA title bar) blend with the app header.
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0F1316' : '#F7F5F0');
}

/* ================================================================================================
 * Risk evaluation
 * ============================================================================================== */

/**
 * Compute the risk result and "now" index for a bundle at a given time.
 * @param {object|null} bundle
 * @param {number} now epoch ms
 * @returns {{ risk: object|null, nowIndex: number }}
 */
function evaluate(bundle, now, state = getState()) {
  if (!bundle || !Array.isArray(bundle.hours) || bundle.hours.length === 0) return { risk: null, nowIndex: 0 };
  const nowIndex = hourIndexAt(bundle.hours, now);
  const fmt = getFormatter(state.settings, bundle.place, bundle.timezone);
  const profile = { ...DEFAULT_PROFILE, ...state.profile };
  const risk = safely('risk calculation', () => computeRisk(bundle, profile, { now, fmt }), null);
  return { risk, nowIndex };
}

/** The "current" time of the session: the replay hour, or the real clock. */
function sessionNow(session = getSession()) {
  if (session.mode === 'replay') return session.bundle?.hours?.[session.nowIndex]?.ts ?? Date.now();
  return Date.now();
}

/** Recompute risk for the current bundle (after profile/units changes or when the hour rolls over). */
function recomputeRisk() {
  const session = getSession();
  if (!session.bundle) return;
  const { risk, nowIndex } = evaluate(session.bundle, sessionNow(session));
  updateSession((draft) => {
    draft.risk = risk;
    if (session.mode === 'live') draft.nowIndex = nowIndex;
  });
}

/* ================================================================================================
 * Live data
 * ============================================================================================== */

/** Live-mode data, kept outside the session so it survives a replay. */
const live = {
  placeId: null,
  bundle: null,
  status: 'idle',
  error: null,
  lastAttempt: 0,
  token: 0,
  controller: null,
  normals: new Map(), // placeId → ClimateNormals
};

/** Why there is no forecast to show when the saved one no longer covers "now". */
const EXPIRED_MESSAGE = 'Your saved forecast has run out.';

/**
 * Copy live data into the session (only while in live mode). A saved forecast that no longer covers
 * "now" (say, the app opened offline a week after the last update) is never shown as the current risk:
 * the views get no bundle and an error instead.
 */
function publishLive() {
  if (getSession().mode !== 'live') return;
  const now = Date.now();
  const expired = Boolean(live.bundle) && !coversTime(live.bundle.hours, now);
  const bundle = expired ? null : live.bundle;
  const failed = expired && live.status !== 'loading';
  const { risk, nowIndex } = evaluate(bundle, now);
  updateSession((draft) => {
    draft.bundle = bundle;
    draft.status = failed ? 'error' : live.status;
    draft.error = failed ? [live.error, EXPIRED_MESSAGE].filter(Boolean).join(' ') : live.error;
    draft.risk = risk;
    draft.nowIndex = nowIndex;
  });
}

/** Attach climate normals we already have for this place. */
function withNormals(bundle) {
  if (!bundle || bundle.normals) return bundle;
  const normals = live.normals.get(live.placeId);
  return normals ? { ...bundle, normals } : bundle;
}

/** A short, calm explanation of a failed update. */
function friendlyError(err) {
  if (navigator.onLine === false) return "You're offline.";
  if (err?.name === 'TimeoutError' || /time(d)? ?out/i.test(String(err?.message ?? ''))) return 'The weather service took too long to answer.';
  return "Couldn't reach the weather service.";
}

/**
 * Load the live forecast for the active place: cached copy first (instant), then the network,
 * then climate normals in the background.
 * @param {{ force?: boolean }} [options] force skips the 30-minute cache
 */
async function loadLive({ force = false } = {}) {
  const place = getActivePlace();
  live.controller?.abort();
  const token = ++live.token;

  if (!place) {
    Object.assign(live, { placeId: null, bundle: null, status: 'idle', error: null, controller: null });
    publishLive();
    return;
  }
  if (live.placeId !== place.id) {
    live.placeId = place.id;
    live.bundle = withNormals(safely('reading cached forecast', () => getCachedBundle(place), null));
  }

  // Offline: show the saved forecast straight away instead of waiting for requests that cannot
  // succeed. The 'online' event loads fresh data as soon as the connection is back.
  if (navigator.onLine === false) {
    Object.assign(live, { status: live.bundle ? 'ready' : 'error', error: "You're offline.", lastAttempt: Date.now(), controller: null });
    publishLive();
    if (live.bundle && !live.bundle.normals) loadNormalsFor(place); // saved normals load without the network
    return;
  }

  const controller = new AbortController();
  Object.assign(live, { status: 'loading', error: null, lastAttempt: Date.now(), controller });
  publishLive();

  let result;
  try {
    result = await loadLiveBundle(place, { force, signal: controller.signal });
  } catch (err) {
    result = { bundle: null, error: err };
  }
  if (token !== live.token) return; // a newer request replaced this one

  const { bundle = null, error = null } = result ?? {};
  if (bundle) live.bundle = withNormals(bundle);
  // Being offline is expected (the banner explains it); anything else is worth a warning.
  if (error && error.name !== 'AbortError' && error.code !== 'offline') console.warn('HeatWise: forecast update failed', error);
  live.error = error ? friendlyError(error) : null;
  live.status = live.bundle ? 'ready' : 'error';
  if (!live.bundle && !live.error) live.error = "Couldn't load the forecast.";
  live.controller = null;
  publishLive();

  if (live.bundle && !live.bundle.normals) loadNormalsFor(place);
}

/** Fetch climate normals (cached forever by api.js) and merge them into the live bundle. */
async function loadNormalsFor(place) {
  try {
    const normals = await loadNormals(place);
    if (!normals) return;
    live.normals.set(place.id, normals);
    if (live.placeId !== place.id || !live.bundle || live.bundle.normals) return;
    live.bundle = { ...live.bundle, normals };
    publishLive();
  } catch (err) {
    if (err?.name !== 'AbortError') console.warn('HeatWise: climate normals unavailable', err);
  }
}

/** Refresh if the data is older than the refresh interval (only while visible and online). */
function maybeAutoRefresh() {
  if (document.visibilityState === 'hidden' || navigator.onLine === false) return;
  if (!getActivePlace() || live.status === 'loading') return;
  if (Date.now() - live.lastAttempt >= LIVE_REFRESH_MS) loadLive();
}

/** Every minute: move "now" to the new hour if it changed, refresh relative times, refresh stale data. */
function minuteTick() {
  const session = getSession();
  if (session.mode === 'live' && session.bundle?.hours?.length) {
    const now = Date.now();
    if (!coversTime(session.bundle.hours, now)) publishLive(); // the saved forecast has just run out
    else if (hourIndexAt(session.bundle.hours, now) !== session.nowIndex) recomputeRisk();
    else requestRender('chrome');
  } else {
    requestRender('chrome');
  }
  maybeAutoRefresh();
}

/* ================================================================================================
 * Replay
 * ============================================================================================== */

let replayTimer = null;
let replayReturnHash = '#/today';

function stopReplayTimer() {
  clearTimeout(replayTimer);
  replayTimer = null;
}

/**
 * Load a historical event and switch to replay mode at its start hour.
 * @param {string} presetId e.g. 'pnw-2021'
 * @param {{ autoplay?: boolean }} [options]
 * @returns {Promise<boolean>} true when the replay started
 */
async function startReplay(presetId, { autoplay = false } = {}) {
  const preset = (Array.isArray(REPLAY_PRESETS) ? REPLAY_PRESETS : []).find((p) => p.id === presetId);
  if (!preset) {
    toast("That replay isn't available.", { type: 'error' });
    return false;
  }
  let bundle;
  try {
    bundle = await loadReplay(presetId);
  } catch (err) {
    console.warn('HeatWise: replay failed to load', err);
    toast("Couldn't load that replay. Please check your connection and try again.", { type: 'error' });
    return false;
  }
  if (!bundle || !Array.isArray(bundle.hours) || bundle.hours.length === 0) {
    toast('That replay has no data.', { type: 'error' });
    return false;
  }

  stopReplayTimer();
  if (getSession().mode !== 'replay') replayReturnHash = currentRoute.hash || '#/today';
  const startIndex = clamp(Math.round(Number(bundle.replay?.startIndex) || 0), 0, bundle.hours.length - 1);
  const { risk } = evaluate(bundle, bundle.hours[startIndex].ts);
  updateSession((draft) => {
    draft.mode = 'replay';
    draft.bundle = bundle;
    draft.risk = risk;
    draft.nowIndex = startIndex;
    draft.status = 'ready';
    draft.error = null;
    // stepMs lets the replay bar glide its playhead in step with the timer below.
    draft.replay = { presetId, playing: false, speed: draft.replay?.speed ?? 1, stepMs: REPLAY_STEP_MS };
  });
  navigate('#/today');
  announce(`Replay started: ${bundle.replay?.title ?? preset.title}. Use the replay controls to play it hour by hour.`);
  if (autoplay) playReplay();
  return true;
}

/** Leave replay mode, restore live data and the route the user came from. */
function exitReplay() {
  if (getSession().mode !== 'replay') return;
  stopReplayTimer();
  updateSession((draft) => {
    draft.mode = 'live';
    draft.replay = null;
  });
  publishLive();
  navigate(replayReturnHash || '#/today');
  announce('Replay ended. Showing your live forecast.');
  if (!live.bundle && getActivePlace() && live.status !== 'loading') loadLive();
}

/**
 * Jump the replay to an hour index.
 * @param {number} index
 */
function setReplayIndex(index) {
  const session = getSession();
  if (session.mode !== 'replay' || !session.bundle) return;
  const n = Number(index);
  if (!Number.isFinite(n)) return;
  const next = clamp(Math.round(n), 0, session.bundle.hours.length - 1);
  if (next === session.nowIndex) return;
  const { risk } = evaluate(session.bundle, session.bundle.hours[next].ts);
  updateSession((draft) => {
    draft.nowIndex = next;
    draft.risk = risk;
  });
}

function scheduleReplayStep() {
  stopReplayTimer();
  const speed = getSession().replay?.speed || 1;
  replayTimer = setTimeout(replayStep, REPLAY_STEP_MS / speed);
}

function replayStep() {
  const session = getSession();
  if (session.mode !== 'replay' || !session.replay?.playing || !session.bundle) return;
  const last = session.bundle.hours.length - 1;
  const next = session.nowIndex + 1;
  if (next > last) {
    pauseReplay();
    return;
  }
  setReplayIndex(next);
  if (next >= last) {
    pauseReplay();
    announce('Replay finished.');
  } else {
    scheduleReplayStep();
  }
}

/** Start playback (restarts from the event start when at the end). */
function playReplay() {
  const session = getSession();
  if (session.mode !== 'replay' || !session.bundle) return;
  if (session.nowIndex >= session.bundle.hours.length - 1) setReplayIndex(session.bundle.replay?.startIndex ?? 0);
  updateSession((draft) => {
    draft.replay = { ...draft.replay, playing: true };
  });
  scheduleReplayStep();
}

function pauseReplay() {
  stopReplayTimer();
  if (getSession().replay?.playing) {
    updateSession((draft) => {
      draft.replay = { ...draft.replay, playing: false };
    });
  }
}

/**
 * Set playback speed.
 * @param {1|2|4} speed
 */
function setReplaySpeed(speed) {
  const value = REPLAY_SPEEDS.includes(Number(speed)) ? Number(speed) : 1;
  if (!getSession().replay) return;
  updateSession((draft) => {
    draft.replay = { ...draft.replay, speed: value };
  });
  if (getSession().replay?.playing) scheduleReplayStep();
}

/* ================================================================================================
 * Actions (passed to views as ctx.actions)
 * ============================================================================================== */

/**
 * Go to a route, e.g. '#/plan'. Navigating to the current hash re-renders it.
 * @param {string} hash
 */
function navigate(hash) {
  let target = String(hash || '#/today').trim();
  if (!target.startsWith('#')) target = `#${target.startsWith('/') ? '' : '/'}${target}`;
  if (location.hash === target) handleRoute();
  else location.hash = target;
}

/**
 * Re-download the live forecast.
 * @param {{ force?: boolean }} [options]
 * @returns {Promise<void>}
 */
function refresh({ force = true } = {}) {
  if (getSession().mode === 'replay') return Promise.resolve();
  return loadLive({ force });
}

/** @param {string} id */
function setActivePlace(id) {
  if (!getState().places.some((p) => p.id === id)) return;
  updateState((draft) => {
    draft.activePlaceId = id;
  });
}

/**
 * Save a place (or update it if already saved).
 * @param {object} place
 * @param {{ makeActive?: boolean }} [options]
 * @returns {string|null} the place id
 */
function addPlace(place, { makeActive = true } = {}) {
  const clean = normalizePlace(place);
  if (!clean) {
    toast("That location couldn't be used. Please try another.", { type: 'error' });
    return null;
  }
  clean.id = safely('place id', () => makePlaceId(clean.latitude, clean.longitude), clean.id) || clean.id;
  updateState((draft) => {
    const index = draft.places.findIndex((p) => p.id === clean.id);
    // Never let a GPS fix without a name lookup wipe the saved name, country or time zone.
    if (index >= 0) draft.places[index] = mergePlace(draft.places[index], clean);
    else draft.places.unshift(clean);
    if (makeActive || !draft.activePlaceId) draft.activePlaceId = clean.id;
    // Keep the list short: places are newest-first, so drop from the end (never the active one).
    while (draft.places.length > MAX_PLACES) {
      let drop = draft.places.length - 1;
      if (draft.places[drop].id === draft.activePlaceId) drop -= 1;
      draft.places.splice(drop, 1);
    }
  });
  return clean.id;
}

/** @param {string} id */
function removePlace(id) {
  updateState((draft) => {
    draft.places = draft.places.filter((p) => p.id !== id);
    if (draft.activePlaceId === id) draft.activePlaceId = draft.places[0]?.id ?? null;
  });
}

/** @param {object} patch partial profile */
function updateProfile(patch) {
  updateState((draft) => normalizeState({ ...draft, profile: { ...draft.profile, ...(patch ?? {}) } }));
}

/** @param {object} patch partial settings */
function updateSettings(patch) {
  updateState((draft) => normalizeState({ ...draft, settings: { ...draft.settings, ...(patch ?? {}) } }));
}

function completeOnboarding() {
  updateState((draft) => {
    draft.onboarded = true;
  });
  navigate('#/today');
}

/**
 * Add or update a person.
 * @param {object} person
 * @returns {string} id
 */
function upsertPerson(person) {
  const id = person?.id || newId('person');
  const existing = getState().people.find((p) => p.id === id);
  const clean = normalizePerson({ ...structuredClone(DEFAULT_PERSON), ...(existing ?? {}), ...(person ?? {}), id });
  updateState((draft) => {
    const index = draft.people.findIndex((p) => p.id === id);
    if (index >= 0) draft.people[index] = clean;
    else draft.people.push(clean);
  });
  return id;
}

/** @param {string} id */
function removePerson(id) {
  updateState((draft) => {
    draft.people = draft.people.filter((p) => p.id !== id);
  });
}

/**
 * Record a check-in (keeps the last 20).
 * @param {string} personId
 * @param {number} [ts]
 */
function markCheckin(personId, ts = Date.now()) {
  updateState((draft) => {
    const person = draft.people.find((p) => p.id === personId);
    if (!person) return;
    person.checkins = [...(person.checkins ?? []), Number(ts) || Date.now()].sort((a, b) => a - b).slice(-20);
  });
}

/**
 * Add or update a cool place ({ id?, name, address, hours, notes }).
 * @param {object} coolPlace
 * @returns {string} id
 */
function upsertCoolPlace(coolPlace) {
  const id = coolPlace?.id || newId('cool');
  updateState((draft) => {
    const clean = { name: '', address: '', hours: '', notes: '', ...(coolPlace ?? {}), id };
    const index = draft.coolPlaces.findIndex((p) => p.id === id);
    if (index >= 0) draft.coolPlaces[index] = { ...draft.coolPlaces[index], ...clean };
    else draft.coolPlaces.push(clean);
  });
  return id;
}

/** @param {string} id */
function removeCoolPlace(id) {
  updateState((draft) => {
    draft.coolPlaces = draft.coolPlaces.filter((p) => p.id !== id);
  });
}

/** Checklist key: the local date of "now" (replay-aware) + the place id. */
function checklistKey() {
  const session = getSession();
  const place = session.mode === 'replay' ? session.bundle?.place : getActivePlace();
  const zone = session.bundle?.timezone || place?.timezone || DEVICE_ZONE;
  const now = sessionNow(session);
  const dateKey = safely('local date', () => localParts(now, zone).dateKey, null) || new Date(now).toISOString().slice(0, 10);
  return `${dateKey}|${place?.id ?? 'none'}`;
}

/**
 * Tick or untick an advice item for today (omit `checked` to toggle).
 * @param {string} itemId stable advice id
 * @param {boolean} [checked]
 */
function toggleChecklist(itemId, checked) {
  const key = checklistKey();
  updateState((draft) => {
    const day = { ...(draft.checklist[key] ?? {}) };
    const value = typeof checked === 'boolean' ? checked : !day[itemId];
    if (value) day[itemId] = true;
    else delete day[itemId];
    if (Object.keys(day).length) draft.checklist[key] = day;
    else delete draft.checklist[key];
    const keys = Object.keys(draft.checklist).sort().reverse();
    keys.slice(MAX_CHECKLIST_KEYS).forEach((old) => delete draft.checklist[old]);
  });
}

/**
 * Is an advice item ticked today?
 * @param {string} itemId
 * @returns {boolean}
 */
function isChecked(itemId) {
  return getState().checklist[checklistKey()]?.[itemId] === true;
}

/**
 * Delete everything HeatWise stored on this device (after confirmation).
 * @returns {Promise<boolean>} true when data was deleted
 */
async function resetAllData() {
  const confirmed = await confirmDialog({
    title: 'Delete all your HeatWise data?',
    message: 'This removes your profile, places, people, cool places and saved forecasts from this device. It cannot be undone.',
    confirmLabel: 'Delete everything',
    danger: true,
  });
  if (!confirmed) return false;

  stopReplayTimer();
  live.controller?.abort();
  live.token += 1;
  Object.assign(live, { placeId: null, bundle: null, status: 'idle', error: null, lastAttempt: 0, controller: null });
  live.normals.clear();
  try {
    Object.keys(localStorage).filter((key) => key.startsWith('heatwise:')).forEach((key) => localStorage.removeItem(key));
  } catch {
    // Storage blocked: resetState() below still clears memory.
  }
  updateSession((draft) => {
    Object.assign(draft, { mode: 'live', status: 'idle', error: null, bundle: null, risk: null, nowIndex: 0, replay: null });
  });
  resetState();
  navigate('#/welcome');
  toast('All HeatWise data was deleted from this device.', { type: 'success' });
  return true;
}

/** Open the location picker (saved places + search + "use my location"). */
function openPlacePicker() {
  if (getSession().mode === 'replay') {
    toast('Exit the replay to change your location.');
    return null;
  }
  const state = getState();
  return openPickerModal({
    places: state.places,
    activePlaceId: state.activePlaceId,
    onPick: (place) => {
      const id = addPlace(place, { makeActive: true });
      const saved = getState().places.find((p) => p.id === id) ?? place;
      if (id) announce(`Showing the forecast for ${shortLabel(saved) || saved.name}.`);
    },
  });
}

const actions = Object.freeze({
  navigate, refresh, setActivePlace, addPlace, removePlace, updateProfile, updateSettings, completeOnboarding,
  upsertPerson, removePerson, markCheckin, upsertCoolPlace, removeCoolPlace, toggleChecklist, isChecked,
  startReplay, exitReplay, setReplayIndex, playReplay, pauseReplay, setReplaySpeed, resetAllData, openPlacePicker,
});

/* ================================================================================================
 * Router
 * ============================================================================================== */

/**
 * Parse '#/learn/symptoms?x=1' → { name: 'learn', params: ['symptoms'], query: { x: '1' }, hash }.
 * @param {string} hash
 */
function parseHash(hash) {
  const value = String(hash || '').replace(/^#\/?/, '');
  const queryAt = value.indexOf('?');
  const path = queryAt >= 0 ? value.slice(0, queryAt) : value;
  const search = queryAt >= 0 ? value.slice(queryAt + 1) : '';
  const segments = path.split('/').filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
  return {
    name: (segments[0] || 'today').toLowerCase(),
    params: segments.slice(1),
    query: Object.fromEntries(new URLSearchParams(search)),
    hash: value ? `#/${value}` : '#/today',
  };
}

/** Apply redirects: unknown → today; before onboarding (live mode) → welcome. */
function guardRoute(route) {
  let next = ROUTES[route.name] ? route : parseHash('#/today');
  if (!getState().onboarded && getSession().mode === 'live' && !PUBLIC_ROUTES.has(next.name)) next = parseHash('#/welcome');
  return next;
}

let currentRoute = parseHash('#/today');

function handleRoute() {
  const requested = parseHash(location.hash);
  const route = guardRoute(requested);
  if (route.hash !== requested.hash || !location.hash) {
    history.replaceState(history.state, '', route.hash);
  }
  currentRoute = route;
  requestRender('route');
}

/* ================================================================================================
 * Context
 * ============================================================================================== */

/** Emergency info: in a replay, prefer the user's real (live) country so the number is useful to them. */
function emergencyInfo(state, place, mode) {
  const country = mode === 'replay' ? (getActivePlace(state)?.countryCode ?? place?.countryCode) : place?.countryCode;
  return safely('emergency number', () => emergencyFor(country ?? null, state.settings.emergencyOverride), null)
    ?? { number: state.settings.emergencyOverride || '112', label: 'Emergency services', known: false, note: null };
}

/** Build the ctx handed to views (a fresh snapshot each render). */
function buildCtx() {
  const state = getState();
  const session = getSession();
  const mode = session.mode;
  const bundle = session.bundle;
  let place;
  if (mode === 'replay') place = bundle?.place ?? null;
  else {
    const active = getActivePlace(state);
    place = active && bundle && !active.timezone ? { ...active, timezone: bundle.timezone } : active;
  }
  return {
    route: { name: currentRoute.name, params: currentRoute.params, query: currentRoute.query },
    state,
    session,
    mode,
    place,
    bundle,
    risk: session.risk,
    nowIndex: session.nowIndex,
    profile: state.profile,
    settings: state.settings,
    people: state.people,
    fmt: getFormatter(state.settings, place, bundle?.timezone ?? null),
    emergency: emergencyInfo(state, place, mode),
    now: sessionNow(session),
    signal: null, // set per view render
    actions,
  };
}

/* ================================================================================================
 * Rendering — scheduling
 * ============================================================================================== */

const RENDER = { chrome: 1, tick: 2, full: 3, route: 4 };
let pendingRender = 0;
let renderQueued = false;

/**
 * Ask for a render; many requests in one task collapse into one.
 * @param {'chrome'|'tick'|'full'|'route'} kind chrome = header/banners only; tick = view.update(); full = re-render
 */
function requestRender(kind = 'full') {
  pendingRender = Math.max(pendingRender, RENDER[kind] ?? RENDER.full);
  if (renderQueued) return;
  renderQueued = true;
  queueMicrotask(flushRender);
}

function flushRender() {
  renderQueued = false;
  const level = pendingRender;
  pendingRender = 0;
  const ctx = safely('building context', buildCtx, null);
  if (!ctx) return;
  renderChrome(ctx);
  if (level >= RENDER.full) mountView(ctx, { routeChanged: level >= RENDER.route });
  else if (level >= RENDER.tick) tickView(ctx);
}

/* ================================================================================================
 * Rendering — views
 * ============================================================================================== */

const viewModules = new Map();
let currentView = { name: null, module: null, controller: null, failed: false };
let mountSeq = 0;
let hasRenderedView = false;
let resolveReady;
const ready = new Promise((resolve) => { resolveReady = resolve; });

/**
 * Import a view module once (retry adds a cache-busting query so a failed load can be tried again).
 * @param {string} name route name
 * @param {{ retry?: boolean }} [options]
 */
function loadViewModule(name, { retry = false } = {}) {
  if (!retry && viewModules.has(name)) return viewModules.get(name);
  const url = new URL(ROUTES[name].module, import.meta.url);
  if (retry) url.searchParams.set('retry', String(Date.now()));
  const promise = import(url.href).catch((err) => {
    viewModules.delete(name);
    throw err;
  });
  viewModules.set(name, promise);
  return promise;
}

/** Warm the module cache (and the service-worker cache) for every view when the browser is idle. */
function preloadViews() {
  const run = () => Object.keys(ROUTES).forEach((name) => loadViewModule(name).catch(() => {}));
  if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 5000 });
  else setTimeout(run, 3000);
}

/** A selector that finds "the same" control after a re-render. */
function focusKeyFor(el) {
  if (!(el instanceof HTMLElement)) return null;
  if (el.id) return `#${CSS.escape(el.id)}`;
  const attr = (name) => el.getAttribute(name);
  if (attr('data-focus-key')) return `[data-focus-key="${CSS.escape(attr('data-focus-key'))}"]`;
  if (attr('data-action') && (attr('data-id') || attr('data-item'))) {
    const idAttr = attr('data-id') ? 'data-id' : 'data-item';
    return `[data-action="${CSS.escape(attr('data-action'))}"][${idAttr}="${CSS.escape(attr(idAttr))}"]`;
  }
  if (el instanceof HTMLInputElement && el.name && (el.type === 'radio' || el.type === 'checkbox')) {
    return `input[name="${CSS.escape(el.name)}"][value="${CSS.escape(el.value)}"]`;
  }
  if (el.getAttribute('name')) return `${el.tagName.toLowerCase()}[name="${CSS.escape(el.getAttribute('name'))}"]`;
  return null;
}

/** Remember scroll, focus (and caret) and open <details> before re-rendering the same view. */
function snapshotView() {
  const active = document.activeElement;
  const inside = active instanceof HTMLElement && active !== dom.main && dom.main.contains(active);
  let selection = null;
  if (inside && (active instanceof HTMLTextAreaElement || (active instanceof HTMLInputElement && /^(text|search|tel|url|email|number)$/.test(active.type)))) {
    try {
      selection = [active.selectionStart, active.selectionEnd];
    } catch {
      selection = null;
    }
  }
  return {
    scrollY: window.scrollY,
    focusKey: inside ? focusKeyFor(active) : null,
    hadFocus: inside,
    selection,
    openDetails: [...dom.main.querySelectorAll('details[id][open]')].map((d) => d.id),
  };
}

function restoreView(snap) {
  if (!snap) return;
  for (const id of snap.openDetails) {
    const details = document.getElementById(id);
    if (details && dom.main.contains(details)) details.open = true;
  }
  if (snap.focusKey) {
    const el = dom.main.querySelector(snap.focusKey);
    if (el instanceof HTMLElement) {
      el.focus({ preventScroll: true });
      if (snap.selection && typeof el.setSelectionRange === 'function') {
        try {
          el.setSelectionRange(snap.selection[0], snap.selection[1]);
        } catch {
          // Some input types do not support selection.
        }
      }
    }
  }
  // If the focused control disappeared, keep keyboard users in the main region rather than at the top.
  if (snap.hadFocus && (document.activeElement === document.body || !document.activeElement)) {
    dom.main.focus({ preventScroll: true });
  }
  window.scrollTo({ top: snap.scrollY, left: 0, behavior: 'instant' });
}

/** After a route change: move focus to the new page's <h1> (unless the view focused something itself). */
function focusHeading() {
  if (!hasRenderedView) return; // initial page load: leave focus where the browser put it
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== dom.main && dom.main.contains(active)) return;
  const heading = dom.main.querySelector('h1');
  if (heading) {
    if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
    heading.focus({ preventScroll: true });
  } else {
    dom.main.focus({ preventScroll: true });
  }
}

function updateTitle(mod, name, ctx) {
  const metaTitle = mod?.meta?.title;
  const title = safely('view title', () => (typeof metaTitle === 'function' ? metaTitle(ctx) : metaTitle), null) || ROUTES[name]?.title;
  document.title = title ? `${title} · HeatWise` : 'HeatWise — personal heat & air safety';
}

function unmountCurrentView() {
  currentView.controller?.abort();
  currentView = { name: null, module: null, controller: null, failed: false };
}

/** Shown while a view module is downloading for the first time. */
function loadingMarkup() {
  return html`<div class="view view--loading" aria-busy="true">
    <div class="page-header"><span class="skeleton__line skeleton__line--title"></span></div>
    <div class="card"><div class="skeleton" role="status"><span class="visually-hidden">Loading…</span><span class="skeleton__line"></span><span class="skeleton__line"></span><span class="skeleton__line"></span></div></div>
  </div>`;
}

/**
 * Render the current route's view.
 * @param {object} ctx
 * @param {{ routeChanged: boolean, retry?: boolean }} options
 */
async function mountView(ctx, { routeChanged, retry = false }) {
  const seq = ++mountSeq;
  const name = ctx.route.name;
  const slow = setTimeout(() => {
    if (seq === mountSeq && routeChanged) setHTML(dom.main, loadingMarkup());
  }, 160);

  let mod;
  try {
    mod = await loadViewModule(name, { retry });
  } catch (err) {
    clearTimeout(slow);
    if (seq !== mountSeq) return;
    console.error(`HeatWise: the ${name} view could not be loaded`, err);
    unmountCurrentView();
    renderErrorCard(name, err, { loadFailed: true });
    finishMount(null, name, ctx, routeChanged, null);
    return;
  }
  clearTimeout(slow);
  if (seq !== mountSeq) return; // a newer render started while we were loading

  const snap = routeChanged || currentView.name !== name ? null : snapshotView();
  unmountCurrentView();
  const controller = new AbortController();
  currentView = { name, module: mod, controller, failed: false };
  const viewCtx = { ...ctx, signal: controller.signal };
  if (routeChanged) window.scrollTo({ top: 0, left: 0, behavior: 'instant' });

  const fail = (err) => {
    if (currentView.controller !== controller) return; // already replaced by a newer render
    console.error(`HeatWise: the ${name} view failed to render`, err);
    controller.abort();
    currentView.failed = true;
    renderErrorCard(name, err);
  };
  try {
    if (typeof mod.render !== 'function') throw new Error(`The ${name} view has no render() function.`);
    const result = mod.render(dom.main, viewCtx);
    // An async render that rejects later still gets the friendly error card.
    if (result && typeof result.then === 'function') result.then(null, fail);
  } catch (err) {
    fail(err);
  }
  finishMount(mod, name, viewCtx, routeChanged, snap);
}

function finishMount(mod, name, ctx, routeChanged, snap) {
  dom.main.removeAttribute('aria-busy');
  updateTitle(mod, name, ctx);
  if (routeChanged) focusHeading();
  else restoreView(snap);
  if (!hasRenderedView) {
    hasRenderedView = true;
    dom.root.classList.add('is-ready');
    resolveReady?.();
    preloadViews();
  }
}

/** Fast path when only "now" moved (replay tick / new hour): view.update() if available. */
function tickView(ctx) {
  const view = currentView;
  if (!view.module || view.failed || view.name !== ctx.route.name) {
    mountView(ctx, { routeChanged: false });
    return;
  }
  if (typeof view.module.update === 'function') {
    const recover = (err) => {
      console.error(`HeatWise: the ${view.name} view failed to update; re-rendering`, err);
      if (currentView === view) mountView(buildCtx(), { routeChanged: false });
    };
    try {
      const result = view.module.update(dom.main, { ...ctx, signal: view.controller.signal });
      if (result && typeof result.then === 'function') result.then(null, recover);
      return;
    } catch (err) {
      recover(err);
      return;
    }
  }
  mountView(ctx, { routeChanged: false });
}

/** Friendly replacement for a view that failed — with "Try again", never a blank page. */
function renderErrorCard(name, err, { loadFailed = false } = {}) {
  const title = ROUTES[name]?.title ?? 'this page';
  const details = String(err?.stack || err?.message || err || 'Unknown error').slice(0, 2400);
  setHTML(dom.main, html`<div class="view view--error">
    <section class="card error-card" aria-labelledby="error-card-title">
      <div class="error-card__icon">${icon('alert-triangle', { size: 28 })}</div>
      <h1 class="error-card__title" id="error-card-title" tabindex="-1">Something went wrong</h1>
      <p class="error-card__text">${loadFailed
        ? `HeatWise couldn't load the ${title} page. Check your connection, then try again.`
        : `HeatWise hit a problem showing ${title}. Your saved data is safe.`}</p>
      <div class="cluster">
        <button type="button" class="btn btn--primary" data-error-action="retry">${icon('refresh', { size: 18 })}<span>Try again</span></button>
        ${name !== 'today' ? html`<a class="btn btn--ghost" href="#/today">Go to Today</a>` : ''}
      </div>
      <details class="details error-card__details">
        <summary>Technical details</summary>
        <pre class="error-card__pre">${details}</pre>
      </details>
    </section>
  </div>`);
  dom.main.querySelector('[data-error-action="retry"]')?.addEventListener('click', () => {
    mountView(buildCtx(), { routeChanged: true, retry: true });
  });
}

/* ================================================================================================
 * Rendering — chrome (header, nav, banners, footer)
 * ============================================================================================== */

const chromeKeys = { header: '', status: '', footer: '' };
let updateReady = false; // a new service worker took over: offer a reload

/** Replace an element's markup only when its key changed, keeping focus on the same control. */
function renderIfChanged(el, slot, key, build) {
  if (chromeKeys[slot] === key) return;
  chromeKeys[slot] = key;
  const active = document.activeElement;
  const focusId = active instanceof HTMLElement && el.contains(active) ? active.id : null;
  setHTML(el, build());
  if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true });
}

function renderChrome(ctx) {
  dom.app.dataset.route = ctx.route.name;
  dom.app.dataset.mode = ctx.mode;
  safely('header', () => renderHeader(ctx));
  safely('navigation', () => renderNav(ctx));
  safely('banners', () => renderStatusBanners(ctx));
  safely('replay bar', () => syncReplayBar(ctx));
  safely('footer', () => renderFooter(ctx));
}

/** Header status (desktop): data freshness or replay marker. */
function headerStatus(ctx) {
  if (ctx.mode === 'replay') return { kind: 'replay', text: safely('time', () => ctx.fmt.dateTime(ctx.now), '') };
  if (!ctx.place) return { kind: 'none', text: '' };
  if (ctx.session.status === 'loading') return { kind: 'busy', text: ctx.bundle ? 'Updating…' : 'Loading forecast…' };
  if (ctx.bundle?.fetchedAt) return { kind: 'ok', text: `Updated ${safely('relative time', () => ctx.fmt.relative(ctx.bundle.fetchedAt, Date.now()), '')}` };
  return { kind: 'none', text: '' };
}

function renderHeader(ctx) {
  const replay = ctx.mode === 'replay';
  const label = ctx.place ? shortLabel(ctx.place) : 'Choose a location';
  // Phones show just the town; wider screens add the region ("Alice Springs, Northern Territory").
  const name = ctx.place?.name && label.startsWith(ctx.place.name) ? ctx.place.name : label;
  const region = label.slice(name.length);
  const status = headerStatus(ctx);
  const key = JSON.stringify([ctx.mode, label, status, ctx.route.name === 'welcome']);
  renderIfChanged(dom.header, 'header', key, () => {
    const placeAria = replay
      ? `Replay location: ${label}. Exit the replay to change location.`
      : ctx.place ? `Location: ${label}. Change location` : 'Choose a location';
    return html`<div class="app-header__inner">
      <a class="brand" href="#/today" aria-label="HeatWise home">${raw(brandMarkSvg(30))}<span class="brand__name" aria-hidden="true">Heat<span>Wise</span></span></a>
      <button type="button" id="place-button" class="place-button${replay ? ' place-button--replay' : ''}${ctx.place ? '' : ' place-button--empty'}"
        data-action="choose-place" aria-label="${placeAria}" ${replay ? 'disabled' : ''}>
        ${icon(replay ? 'history' : 'map-pin', { size: 18, className: 'place-button__pin' })}
        <span class="place-button__label">${name}${region ? html`<span class="place-button__region">${region}</span>` : ''}</span>
        ${replay ? '' : icon('chevron-down', { size: 16, className: 'place-button__chevron' })}
      </button>
      <div class="app-header__status" data-kind="${status.kind}">
        ${status.kind === 'replay' ? html`<span class="tag tag--replay">${icon('history', { size: 14 })}Replay</span>` : ''}
        ${status.text ? html`<span class="app-header__status-text">${status.text}</span>` : ''}
        ${!replay && ctx.place ? html`<button type="button" id="header-refresh" class="btn btn--icon btn--ghost${status.kind === 'busy' ? ' is-spinning' : ''}"
          data-action="refresh" aria-label="Refresh forecast" ${status.kind === 'busy' ? raw('aria-disabled="true"') : ''}>${icon('refresh', { size: 18 })}</button>` : ''}
      </div>
      <a class="btn btn--icon btn--ghost app-header__settings" id="header-settings" href="#/settings" aria-label="Settings">${icon('settings', { size: 22 })}</a>
    </div>`;
  });
}

function navLink(item, { extra = false } = {}) {
  return html`<li class="app-nav__item${extra ? ' app-nav__item--extra' : ''}">
    <a class="app-nav__link" href="#/${item.route}" data-route="${item.route}">
      <span class="app-nav__icon">${icon(item.icon, { size: 22 })}</span>
      <span class="app-nav__label">${item.label}</span>
      ${item.tag ? html`<span class="app-nav__tag">${item.tag}</span>` : ''}
    </a>
  </li>`;
}

function renderNav(ctx) {
  if (!dom.nav.dataset.ready) {
    setHTML(dom.nav, html`<a class="brand app-nav__brand" href="#/today" aria-label="HeatWise home">${raw(brandMarkSvg(34))}<span class="brand__name" aria-hidden="true">Heat<span>Wise</span></span></a>
      <ul class="app-nav__list" role="list">${NAV_ITEMS.map((item) => navLink(item))}</ul>
      <ul class="app-nav__list app-nav__list--extra" role="list">${NAV_EXTRA.map((item) => navLink(item, { extra: true }))}</ul>
      <div class="app-nav__footer">
        <p>${icon('lock', { size: 14 })}<span>Private by design — your data stays on this device.</span></p>
        <p class="app-nav__version">HeatWise ${APP_VERSION}</p>
      </div>`);
    dom.nav.dataset.ready = 'true';
  }
  for (const link of dom.nav.querySelectorAll('a[data-route]')) {
    if (link.dataset.route === ctx.route.name) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

/** Offline / stale / error / update banners (the replay bar has its own slot). */
function renderStatusBanners(ctx) {
  const slot = bannerSlot('status');
  const fetchedAt = ctx.mode === 'live' ? ctx.bundle?.fetchedAt : null;
  const age = fetchedAt ? safely('relative time', () => ctx.fmt.relative(fetchedAt, Date.now()), '') : '';
  let kind = 'none';
  if (updateReady) kind = 'update';
  else if (ctx.mode === 'live' && ctx.session.offline) kind = 'offline';
  else if (ctx.mode === 'live' && ctx.session.error && ctx.bundle) kind = 'error';
  else if (ctx.mode === 'live' && ctx.bundle?.stale && ctx.session.status !== 'loading') kind = 'stale';
  else if (ctx.session.saveFailed) kind = 'nosave';

  renderIfChanged(slot, 'status', JSON.stringify([kind, age, ctx.session.error]), () => {
    switch (kind) {
      case 'update':
        return html`<div class="banner banner--info" role="status">${icon('sparkles', { size: 20 })}
          <div class="banner__body"><strong>HeatWise has been updated.</strong> Reload to use the latest version.</div>
          <div class="banner__actions"><button type="button" class="btn btn--sm btn--primary" data-action="reload-app">Reload</button></div></div>`;
      case 'offline':
        return html`<div class="banner banner--offline" role="status">${icon('wifi-off', { size: 20 })}
          <div class="banner__body"><strong>You're offline</strong> — ${age ? `showing saved data from ${age}.` : 'HeatWise will update when you reconnect.'}</div></div>`;
      case 'error':
        return html`<div class="banner banner--warn" role="status">${icon('alert-triangle', { size: 20 })}
          <div class="banner__body"><strong>${ctx.session.error}</strong> ${age ? `Showing the forecast from ${age}.` : 'Showing saved data.'}</div>
          <div class="banner__actions"><button type="button" id="banner-retry" class="btn btn--sm btn--secondary" data-action="refresh">Retry</button></div></div>`;
      case 'stale':
        return html`<div class="banner banner--info" role="status">${icon('clock', { size: 20 })}
          <div class="banner__body">This forecast was last updated ${age || 'a while ago'}.</div>
          <div class="banner__actions"><button type="button" id="banner-refresh" class="btn btn--sm btn--secondary" data-action="refresh">Refresh</button></div></div>`;
      case 'nosave':
        return html`<div class="banner banner--warn" role="status">${icon('alert-triangle', { size: 20 })}
          <div class="banner__body"><strong>HeatWise can't save on this device.</strong> Your changes will be lost when you close it. Check that your browser lets this site store data.</div></div>`;
      default:
        return html``;
    }
  });
  slot.hidden = kind === 'none';
}

/** Two persistent children of #app-banners, so status changes never remount the replay bar. */
function bannerSlot(name) {
  let slot = dom.banners.querySelector(`[data-slot="${name}"]`);
  if (!slot) {
    slot = document.createElement('div');
    slot.dataset.slot = name;
    slot.className = `app-banners__${name}`;
    if (name === 'status') dom.banners.prepend(slot);
    else dom.banners.append(slot);
  }
  return slot;
}

let replayBar = null; // { handle, controller, presetId, slot }
let replayBarPending = false;

/** Mount the replay bar (from views/replay.js) in replay mode, update it on every render, remove it after. */
function syncReplayBar(ctx) {
  if (ctx.mode !== 'replay') {
    destroyReplayBar();
    return;
  }
  const presetId = ctx.session.replay?.presetId ?? null;
  if (replayBar && replayBar.presetId !== presetId) destroyReplayBar();
  if (replayBar) {
    try {
      replayBar.handle?.update?.({ ...ctx, signal: replayBar.controller.signal });
    } catch (err) {
      console.error('HeatWise: replay controls failed to update', err);
      mountFallbackReplayBar(replayBar.slot);
    }
    return;
  }
  if (!replayBarPending) mountReplayBar(presetId);
}

async function mountReplayBar(presetId) {
  replayBarPending = true;
  const slot = bannerSlot('replay');
  const controller = new AbortController();
  let handle = null;
  try {
    const mod = await loadViewModule('replay');
    if (getSession().mode !== 'replay') return;
    handle = mod.mountReplayBar(slot, { ...buildCtx(), signal: controller.signal });
  } catch (err) {
    console.error('HeatWise: replay controls failed to load', err);
    mountFallbackReplayBar(slot);
  } finally {
    replayBarPending = false;
  }
  if (getSession().mode !== 'replay') {
    controller.abort();
    slot.replaceChildren();
    return;
  }
  replayBar = { handle, controller, presetId, slot };
  // If the bar rendered nothing (e.g. an unfinished module), make sure the user can still control/exit replay.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (replayBar?.slot === slot && !slot.childElementCount) mountFallbackReplayBar(slot);
  }));
}

function destroyReplayBar() {
  if (!replayBar) return;
  safely('removing replay controls', () => replayBar.handle?.destroy?.());
  replayBar.controller.abort();
  replayBar.slot.replaceChildren();
  replayBar = null;
}

/** Minimal replay controls drawn by the shell, used only if the real bar fails. */
function mountFallbackReplayBar(slot) {
  const ctx = buildCtx();
  const playing = Boolean(ctx.session.replay?.playing);
  setHTML(slot, html`<div class="banner banner--replay" role="region" aria-label="Replay controls">
    ${icon('history', { size: 20 })}
    <div class="banner__body"><strong>${ctx.bundle?.replay?.title ?? 'Heatwave replay'}</strong> · ${safely('time', () => ctx.fmt.dateTime(ctx.now), '')}</div>
    <div class="banner__actions">
      <button type="button" class="btn btn--sm btn--secondary" data-action="replay-toggle">${playing ? 'Pause' : 'Play'}</button>
      <button type="button" class="btn btn--sm btn--ghost" data-action="exit-replay">Exit replay</button>
    </div>
  </div>`);
}

/**
 * The data licence line, with links: Open-Meteo's CC BY 4.0 terms ask for a link to open-meteo.com
 * next to the data. Falls back to the plain ATTRIBUTION text if its wording ever changes.
 */
function attributionMarkup() {
  const match = /^(.*?)Open-Meteo\.com \(CC BY 4\.0\)(.*)$/.exec(ATTRIBUTION);
  if (!match) return ATTRIBUTION;
  const external = html`<span class="visually-hidden"> (opens in a new tab)</span>`;
  return html`${match[1]}<a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com${external}</a>
    (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0${external}</a>)${match[2]}`;
}

function renderFooter(ctx) {
  const number = ctx.emergency?.number || '112';
  const telNumber = String(number).replace(/[^\d+]/g, '');
  renderIfChanged(dom.footer, 'footer', number, () => html`<div class="app-footer__inner">
    <div class="app-footer__safety">
      <p>${icon('first-aid', { size: 18 })}<span><strong>Not medical advice.</strong> In an emergency call ${number}.</span></p>
      <a class="btn app-footer__call" href="tel:${telNumber}">${icon('phone', { size: 18 })}<span>Call ${number}</span></a>
    </div>
    <nav class="app-footer__nav" aria-label="Footer">
      <ul class="app-footer__links" role="list">
        <li><a href="#/learn/symptoms">Signs of heat illness</a></li>
        <li><a href="#/learn/method">How HeatWise works</a></li>
        <li><a href="#/learn/sources">Sources &amp; privacy</a></li>
        <li><a href="#/replay">Heatwave replay</a></li>
      </ul>
    </nav>
    <p class="app-footer__attribution">${attributionMarkup()}</p>
    <p class="app-footer__meta">HeatWise ${APP_VERSION} · Free and open source (MIT) · No sign-up, no tracking</p>
  </div>`);
}

/** Clicks on header / banner / fallback-replay controls. */
function handleChromeAction(event, el) {
  const action = el.dataset.action;
  if (action === 'choose-place') openPlacePicker();
  else if (action === 'refresh' && el.getAttribute('aria-disabled') !== 'true') refresh({ force: true });
  else if (action === 'reload-app') location.reload();
  else if (action === 'exit-replay') exitReplay();
  else if (action === 'replay-toggle') {
    if (getSession().replay?.playing) pauseReplay();
    else playReplay();
  }
}

/* ================================================================================================
 * State & session subscriptions
 * ============================================================================================== */

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function onStateChange(next, prev) {
  if (next.settings.theme !== prev.settings.theme || next.settings.textSize !== prev.settings.textSize) {
    applyAppearance(next.settings);
  }
  if (next.activePlaceId !== prev.activePlaceId) {
    loadLive();
  } else if (
    !sameJson(next.profile, prev.profile)
    || next.settings.units !== prev.settings.units
    || next.settings.timeFormat !== prev.settings.timeFormat
  ) {
    if (getSession().mode === 'live') publishLive();
    else recomputeRisk();
  }
  // Onboarding may have been reset (e.g. "delete all data"): re-check the route guard.
  if (next.onboarded !== prev.onboarded && !next.onboarded) {
    const guarded = guardRoute(currentRoute);
    if (guarded.name !== currentRoute.name) {
      navigate(guarded.hash);
      return;
    }
  }
  requestRender('full');
}

function onSessionChange(next, prev) {
  const structural = next.mode !== prev.mode
    || next.status !== prev.status
    || next.error !== prev.error
    || next.bundle !== prev.bundle
    || next.offline !== prev.offline
    || next.replay?.presetId !== prev.replay?.presetId;
  if (structural) requestRender('full');
  else if (next.nowIndex !== prev.nowIndex || next.risk !== prev.risk) requestRender('tick');
  else requestRender('chrome');
}

/* ================================================================================================
 * Global events, service worker, boot
 * ============================================================================================== */

let lastErrorToast = 0;

/** Tell the user (once in a while) that something unexpected happened. */
function reportUnexpectedError() {
  const now = Date.now();
  if (now - lastErrorToast < 10000) return;
  lastErrorToast = now;
  toast('Something went wrong. If the page looks wrong, try reloading.', { type: 'error', timeout: 6000 });
}

function wireEvents() {
  window.addEventListener('hashchange', handleRoute);

  window.addEventListener('online', () => {
    updateSession((draft) => { draft.offline = false; });
    loadLive({ force: Boolean(live.error) });
  });
  window.addEventListener('offline', () => {
    updateSession((draft) => { draft.offline = true; });
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') minuteTick();
  });
  setInterval(minuteTick, MINUTE);

  darkQuery?.addEventListener?.('change', () => applyAppearance());

  // The skip link must not touch the hash router: move focus to <main> directly.
  document.querySelector('.skip-link')?.addEventListener('click', (event) => {
    event.preventDefault();
    dom.main.focus();
    dom.main.scrollIntoView({ block: 'start' });
  });

  delegate(dom.header, 'click', '[data-action]', handleChromeAction);
  delegate(dom.banners, 'click', '[data-action]', handleChromeAction);

  // Tapping the tab you are already on scrolls back to the top, like a native app.
  delegate(dom.nav, 'click', 'a[data-route]', (event, link) => {
    if (link.dataset.route !== currentRoute.name || currentRoute.params.length) return;
    event.preventDefault();
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduce ? 'instant' : 'smooth' });
  });

  window.addEventListener('error', (event) => {
    if (event.error || event.message) reportUnexpectedError();
  });
  window.addEventListener('unhandledrejection', (event) => {
    if (event.reason?.name === 'AbortError') {
      event.preventDefault(); // a cancelled request is not a failure
      return;
    }
    reportUnexpectedError();
  });
}

/** Offline support. Skipped on plain http (except localhost) and when the URL has ?nosw. */
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (new URLSearchParams(location.search).has('nosw')) {
    // Handy while developing: ?nosw also removes a previously installed worker.
    navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((reg) => reg.unregister())).catch(() => {});
    return;
  }
  const trusted = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);
  if (!trusted) return;

  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return; // first install, not an update
    updateReady = true;
    requestRender('chrome');
  });
  const register = () => navigator.serviceWorker.register('./sw.js', { scope: './' })
    .catch((err) => console.warn('HeatWise: offline support is unavailable', err));
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

function boot() {
  applyAppearance();
  subscribe(onStateChange);
  subscribeSession(onSessionChange);
  updateSession((draft) => { draft.offline = navigator.onLine === false; });
  wireEvents();
  handleRoute();
  loadLive();
  registerServiceWorker();
  window.__heatwise = Object.freeze({ actions, getState, getSession, ready, version: APP_VERSION });
}

boot();
