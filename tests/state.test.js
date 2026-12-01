import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergePlace, normalizePlace, updateState, getSession, STORAGE_KEY } from '../js/state.js';

const PHOENIX = normalizePlace({
  name: 'Phoenix', admin1: 'Arizona', country: 'United States', countryCode: 'US',
  latitude: 33.4484, longitude: -112.074, timezone: 'America/Phoenix', source: 'search',
});

/** A localStorage stand-in. `limit` (characters) makes setItem throw like a full store. */
function fakeStorage(entries = {}, { limit = Infinity, blocked = false } = {}) {
  const data = new Map(Object.entries(entries));
  const used = (skipKey) => [...data].reduce((sum, [k, v]) => sum + (k === skipKey ? 0 : k.length + v.length), 0);
  return {
    get length() { return data.size; },
    key: (i) => [...data.keys()][i] ?? null,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem(key, value) {
      if (blocked) throw Object.assign(new Error('The operation is insecure.'), { name: 'SecurityError' });
      if (used(key) + key.length + String(value).length > limit) {
        throw Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
      }
      data.set(key, String(value));
    },
    removeItem: (key) => data.delete(key),
    data,
  };
}

function withStorage(storage, fn) {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storage });
  try {
    return fn();
  } finally {
    delete globalThis.localStorage;
  }
}

test('mergePlace: a GPS fix whose name lookup failed keeps the saved name, country and time zone', () => {
  const gps = normalizePlace({
    id: PHOENIX.id, name: 'My location', admin1: null, country: null, countryCode: null,
    latitude: 33.45, longitude: -112.07, timezone: null, source: 'gps',
  });
  const merged = mergePlace(PHOENIX, gps);
  assert.equal(merged.name, 'Phoenix');
  assert.equal(merged.admin1, 'Arizona');
  assert.equal(merged.countryCode, 'US', 'so the emergency number stays 911 and units stay °F');
  assert.equal(merged.timezone, 'America/Phoenix', 'never replaced by the device zone');
  assert.deepEqual([merged.latitude, merged.longitude], [33.45, -112.07]);
});

test('mergePlace: new details still win', () => {
  const renamed = normalizePlace({ ...PHOENIX, name: 'Phoenix Sky Harbor', countryCode: 'us', source: 'gps' });
  const merged = mergePlace(PHOENIX, renamed);
  assert.equal(merged.name, 'Phoenix Sky Harbor');
  assert.equal(merged.source, 'gps');
  // A place that only ever had the fallback name takes a real one.
  assert.equal(mergePlace({ ...PHOENIX, name: 'My location' }, PHOENIX).name, 'Phoenix');
});

test('a full store frees space by dropping forecasts of places that are no longer saved', () => {
  const oldForecast = 'x'.repeat(5000);
  const storage = fakeStorage({ 'heatwise:bundle:v1:51.51,-0.13': oldForecast }, { limit: 5500 });
  withStorage(storage, () => {
    updateState((draft) => {
      draft.places = [PHOENIX];
      draft.people = [{ id: 'p1', name: 'Quota Test', notes: 'n'.repeat(600) }];
    });
  });
  assert.ok(storage.data.get(STORAGE_KEY).length > 600, 'the state alone did not fit next to the old forecast');
  assert.ok(storage.data.has(STORAGE_KEY), 'the change was saved');
  assert.ok(!storage.data.has('heatwise:bundle:v1:51.51,-0.13'), 'the old forecast made room');
  assert.equal(getSession().saveFailed, false);
});

test('when nothing can be saved, the session says so (the app shows a banner) instead of failing silently', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  withStorage(fakeStorage({}, { blocked: true }), () => {
    updateState((draft) => { draft.onboarded = true; });
  });
  assert.equal(getSession().saveFailed, true);
  assert.equal(warn.mock.callCount(), 1);
});
