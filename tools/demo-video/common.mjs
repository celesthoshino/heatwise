/**
 * Shared helpers for the demo video (record.mjs) and the screenshots (screenshots.mjs).
 *
 *  - startServer()     run tools/serve.mjs as a child process
 *  - chooseHotCity()   pick the live city: hottest current feels-like among HOT_CITIES whose local time is 10:00–17:00
 *  - liveApiCache()    pass-through cache for the Open-Meteo APIs (first request goes to the network, repeats are
 *                      answered from memory), so a rehearsal can warm the data and the take never waits on the network
 *  - savedState()      a HeatWise saved state (what js/state.js keeps in localStorage) for seeding a browser context
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const STORAGE_KEY = 'heatwise:state:v1';
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms || 0)));

/** Command-line flags: --name=value / --flag. */
export function flags(argv = process.argv.slice(2)) {
  const out = {};
  for (const arg of argv) {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(arg);
    if (m) out[m[1]] = m[2] === undefined ? true : m[2];
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------ */
/* static server                                                                                      */
/* ------------------------------------------------------------------------------------------------ */

function portFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer().once('error', () => resolve(false)).once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, '127.0.0.1');
  });
}

/** Start tools/serve.mjs on `port` (fails if the port is taken). Returns { url, stop }. */
export async function startServer(port) {
  if (!(await portFree(port))) throw new Error(`Port ${port} is busy. Pass --port=<another port>.`);
  const child = spawn(process.execPath, [path.join(ROOT, 'tools', 'serve.mjs'), String(port)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`tools/serve.mjs did not start on port ${port}`)), 10000);
    child.stdout.on('data', (d) => { if (String(d).includes('running at')) { clearTimeout(timer); resolve(); } });
    child.stderr.on('data', (d) => process.stderr.write(`[serve] ${d}`));
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`tools/serve.mjs exited early (code ${code})`)); });
  });
  return {
    url: `http://127.0.0.1:${port}/`,
    stop: () => new Promise((resolve) => {
      if (child.exitCode !== null) { resolve(); return; }
      child.once('exit', resolve);
      child.kill();
    }),
  };
}

/* ------------------------------------------------------------------------------------------------ */
/* live city                                                                                          */
/* ------------------------------------------------------------------------------------------------ */

/** Hot cities on several continents, so one of them is usually in its 10:00–17:00 window. */
export const HOT_CITIES = [
  { query: 'Lagos', cc: 'NG' }, { query: 'Accra', cc: 'GH' }, { query: 'Abidjan', cc: 'CI' }, { query: 'Kinshasa', cc: 'CD' },
  { query: 'Niamey', cc: 'NE' }, { query: 'Asuncion', cc: 'PY' }, { query: 'Cuiaba', cc: 'BR' }, { query: 'Manila', cc: 'PH' },
  { query: 'Jakarta', cc: 'ID' }, { query: 'Darwin', cc: 'AU' }, { query: 'Perth', cc: 'AU' }, { query: 'Alice Springs', cc: 'AU' },
];

async function getJson(url, { tries = 3, timeout = 15000 } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeout), headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.json();
    } catch (err) {
      last = err;
      await sleep(800 * (i + 1));
    }
  }
  throw last;
}

/** Geocode one candidate with the same API the app uses; returns the first result in the right country. */
async function geocode({ query, cc }) {
  const params = new URLSearchParams({ name: query, count: '10', language: 'en', format: 'json' });
  const json = await getJson(`https://geocoding-api.open-meteo.com/v1/search?${params}`);
  const hit = (json.results || []).find((r) => r.country_code === cc);
  if (!hit) throw new Error(`No ${cc} result for "${query}"`);
  return {
    query, cc, name: hit.name, admin1: hit.admin1 || '', country: hit.country || '', latitude: hit.latitude, longitude: hit.longitude,
    geoTimezone: hit.timezone || null,
  };
}

/**
 * Pick the live city: the highest current feels-like among HOT_CITIES whose local time is 10:00–17:00.
 * Falls back to the hottest daytime city, then the hottest overall. `force` = "Name" or "Name,CC" skips the contest.
 * @returns {Promise<{ query, cc, name, admin1, country, latitude, longitude, timezone, feelsLike, temp, localTime, inWindow, table }>}
 */
export async function chooseHotCity({ force = null, log = console.log } = {}) {
  let pool = HOT_CITIES;
  if (force) {
    const [q, c] = String(force).split(',').map((s) => s.trim());
    pool = [{ query: q, cc: (c || HOT_CITIES.find((x) => x.query.toLowerCase() === q.toLowerCase())?.cc || '').toUpperCase() }];
  }
  const settled = await Promise.allSettled(pool.map(geocode));
  const places = settled.filter((s) => s.status === 'fulfilled').map((s) => s.value);
  if (!places.length) throw new Error('Could not geocode any candidate city (is the network up?)');
  const params = new URLSearchParams({
    latitude: places.map((p) => p.latitude.toFixed(4)).join(','),
    longitude: places.map((p) => p.longitude.toFixed(4)).join(','),
    current: 'temperature_2m,apparent_temperature,is_day',
    timezone: 'auto',
  });
  let json = await getJson(`https://api.open-meteo.com/v1/forecast?${params}`);
  if (!Array.isArray(json)) json = [json];
  const table = places.map((p, i) => {
    const cur = json[i]?.current ?? {};
    const time = String(cur.time ?? '');
    const m = /T(\d{2}):(\d{2})/.exec(time);
    const hour = m ? Number(m[1]) + Number(m[2]) / 60 : NaN;
    return {
      ...p, timezone: json[i]?.timezone ?? null, localTime: time.replace('T', ' '), hour,
      feelsLike: Number(cur.apparent_temperature), temp: Number(cur.temperature_2m), isDay: cur.is_day === 1,
      inWindow: hour >= 10 && hour <= 17,
    };
  }).filter((c) => Number.isFinite(c.feelsLike));
  const byHeat = (a, b) => (b.feelsLike - a.feelsLike) || (b.temp - a.temp);
  const ranked = [...table].sort(byHeat);
  const pick = ranked.find((c) => c.inWindow) ?? ranked.find((c) => c.isDay) ?? ranked[0];
  for (const c of ranked) {
    log(`  ${c === pick ? '>' : ' '} ${`${c.name}, ${c.cc}`.padEnd(20)} ${c.localTime.padEnd(17)} feels ${c.feelsLike.toFixed(1).padStart(5)} °C  air ${c.temp.toFixed(1).padStart(5)} °C${c.inWindow ? '' : '  (outside 10:00–17:00)'}`);
  }
  if (!pick.inWindow) log(`  note: no candidate is between 10:00 and 17:00 local time right now; using ${pick.name} anyway`);
  return { ...pick, table };
}

/** The place object HeatWise saves for a searched city (same shape as placeFromGeocoding() in js/geo.js). */
export function placeFor(city) {
  const fixed2 = (v) => { const t = Number(v).toFixed(2); return t === '-0.00' ? '0.00' : t; };
  const round4 = (v) => Math.round(v * 1e4) / 1e4;
  return {
    id: `${fixed2(city.latitude)},${fixed2(city.longitude)}`, name: city.name, admin1: city.admin1 || null,
    country: city.country || null, countryCode: city.cc, latitude: round4(city.latitude), longitude: round4(city.longitude),
    timezone: city.geoTimezone || city.timezone || null, source: 'search',
  };
}

/* ------------------------------------------------------------------------------------------------ */
/* live API pass-through cache                                                                        */
/* ------------------------------------------------------------------------------------------------ */

/**
 * Cache Open-Meteo responses by URL for one run. The first request for a URL goes to the real API;
 * repeats are answered from memory. Attach with `await cache.attach(context)`.
 */
export function liveApiCache({ log = () => {} } = {}) {
  const store = new Map();
  const stats = { hits: 0, misses: 0, failures: 0 };
  async function handler(route) {
    const request = route.request();
    if (request.method() !== 'GET') return route.continue();
    const url = request.url();
    const hit = store.get(url);
    if (hit) {
      stats.hits++;
      return route.fulfill(hit);
    }
    stats.misses++;
    const t0 = Date.now();
    try {
      const response = await route.fetch({ timeout: 30000 });
      const entry = {
        status: response.status(),
        contentType: response.headers()['content-type'] || 'application/json',
        headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' },
        body: await response.body(),
      };
      if (response.ok()) store.set(url, entry);
      log(`api ${response.status()} ${Date.now() - t0} ms ${url.slice(0, 110)}`);
      return route.fulfill(entry);
    } catch (err) {
      stats.failures++;
      log(`api FAILED ${url.slice(0, 110)}: ${err.message}`);
      return route.abort('failed').catch(() => {});
    }
  }
  return {
    store,
    stats,
    attach: (context) => context.route(/^https:\/\/[a-z-]+\.open-meteo\.com\//, handler),
  };
}

/* ------------------------------------------------------------------------------------------------ */
/* saved state                                                                                        */
/* ------------------------------------------------------------------------------------------------ */

/** 75+, heart condition, no air-conditioning, lives alone (the persona used across the demo). */
export const SENIOR_PROFILE = {
  name: '', ageGroup: 'senior', pregnant: false, conditions: ['heart'], medications: false, homeCooling: 'none',
  livesAlone: true, outdoorWork: false, acclimatized: true,
};

export function savedState({ profile = SENIOR_PROFILE, places = [], people = [], coolPlaces = [], settings = {}, checklist = {} } = {}) {
  return {
    version: 1,
    onboarded: true,
    settings: { units: 'auto', theme: 'light', textSize: 'normal', timeFormat: 'auto', emergencyOverride: '', ...settings },
    profile,
    places,
    activePlaceId: places[0]?.id ?? null,
    people,
    coolPlaces,
    checklist,
  };
}

/** Seed localStorage before any page script runs (once per tab, so reloads keep what the app changed). */
export async function seedState(context, state) {
  await context.addInitScript(([key, json]) => {
    try {
      if (sessionStorage.getItem('demo-seeded')) return;
      localStorage.clear();
      localStorage.setItem(key, json);
      sessionStorage.setItem('demo-seeded', '1');
    } catch { /* storage blocked */ }
  }, [STORAGE_KEY, JSON.stringify(state)]);
}

/** Collect console errors/warnings and page errors (reported at the end of a run). */
export function watchConsole(page, sink, label = '') {
  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.type() === 'warning') sink.push(`${label}console.${msg.type()}: ${msg.text()}`);
  });
  page.on('pageerror', (err) => sink.push(`${label}page error: ${err.message}`));
}
