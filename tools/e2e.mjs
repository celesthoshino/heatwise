#!/usr/bin/env node
/**
 * HeatWise end-to-end tests: real Microsoft Edge (headless) driving the real app.
 *
 *   npm run e2e                                  every scenario, phone (390×844) and laptop (1366×900)
 *   node tools/e2e.mjs --only=today,replay       just some scenarios (see --list)
 *   node tools/e2e.mjs --size=phone              one screen size
 *   node tools/e2e.mjs --headed                  watch it run
 *   node tools/e2e.mjs --port=8120               use another port (or set E2E_PORT)
 *
 * How it works
 *  - Starts tools/serve.mjs on port 8110 (8160 if busy) as a child process.
 *  - Answers the weather APIs from tests/fixtures (Alice Springs, captured 2026-12-01) with
 *    page.route, and pins the clock with page.clock, so every run sees exactly the same forecast.
 *    Any other outside request fails the run.
 *  - Fails on any console error or warning, uncaught exception or unhandled promise rejection.
 *  - The live smoke test uses the real Open-Meteo APIs; it is skipped when they can't be reached.
 *  - The sub-path test restarts the server as GitHub Pages would host the app (/heatwise/).
 *  - Prints a pass/fail summary and exits with code 1 if anything failed. Screenshots of failures
 *    are saved in test-results/e2e/.
 *
 * Needs `npm install` (playwright-core) and Microsoft Edge. E2E_CHANNEL=chrome uses Chrome instead.
 */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { personalThresholds, DEFAULT_PROFILE } from '../js/risk.js';
import { cToF } from '../js/science.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RESULTS_DIR = path.join(ROOT, 'test-results', 'e2e');

/* ================================================================================================
 * Fixtures and test data
 * ============================================================================================== */

/** "Now" for fixture runs (see tests/fixtures/README.md). */
const NOW_MILD = 1796103000000; // 2026-12-01 15:00 in Alice Springs (hour index 15)
const NOW_HOT = 1796621400000; // 2026-12-07 15:00, the hottest forecast day (hour index 159)

const fixture = (name) => readFileSync(path.join(ROOT, 'tests', 'fixtures', name), 'utf8');
const FIXTURES = {
  forecast: fixture('forecast.json'),
  air: fixture('air.json'),
  geocode: fixture('geocode.json'),
  archive: fixture('archive-daily.json'),
  reverse: JSON.stringify({ city: 'Alice Springs', locality: 'Alice Springs', principalSubdivision: 'Northern Territory', countryName: 'Australia', countryCode: 'AU' }),
};

/** The only outside hosts HeatWise may call, and the fixture that answers each one. */
const API_HOSTS = {
  'api.open-meteo.com': 'forecast',
  'air-quality-api.open-meteo.com': 'air',
  'geocoding-api.open-meteo.com': 'geocode',
  'archive-api.open-meteo.com': 'archive',
  'api.bigdatacloud.net': 'reverse',
};

const ALICE = {
  id: '-23.70,133.88', name: 'Alice Springs', admin1: 'Northern Territory', country: 'Australia', countryCode: 'AU',
  latitude: -23.7, longitude: 133.88, timezone: 'Australia/Darwin', source: 'search',
};
const DARWIN = {
  id: '-12.46,130.84', name: 'Darwin', admin1: 'Northern Territory', country: 'Australia', countryCode: 'AU',
  latitude: -12.46, longitude: 130.84, timezone: 'Australia/Darwin', source: 'search',
};

/** 75+, heart condition, medicines that affect heat tolerance, no air-conditioning, lives alone. */
const SENIOR = {
  ...DEFAULT_PROFILE, ageGroup: 'senior', conditions: ['heart'], medications: true, homeCooling: 'none', livesAlone: true,
};
/** 65–74 with a fan: high enough to matter, low enough that safe walking times exist on mild days. */
const OLDER_FAN = { ...DEFAULT_PROFILE, ageGroup: 'older', homeCooling: 'fan' };

const PEOPLE = [
  { id: 'p_mary', name: 'Mary Collins', relation: 'neighbour', phone: '+61 400 123 456', notes: '', ageGroup: 'senior',
    livesAlone: true, homeCooling: 'fan', hasCondition: true, checkTimes: ['10:00', '16:00'], checkins: [] },
];
const COOL_PLACES = [
  { id: 'cool_lib', name: 'Alice Springs Public Library', address: 'Gregory Terrace', hours: 'Mon–Fri 10 am–6 pm', notes: 'Free and quiet.' },
];

/** A saved HeatWise state (what js/state.js keeps in localStorage). */
function savedState({ profile = SENIOR, places = [ALICE], people = [], coolPlaces = [], settings = {} } = {}) {
  return {
    version: 1,
    onboarded: true,
    settings: { units: 'auto', theme: 'auto', textSize: 'normal', timeFormat: 'auto', emergencyOverride: '', ...settings },
    profile: { ...DEFAULT_PROFILE, ...profile },
    places,
    activePlaceId: places[0]?.id ?? null,
    people,
    coolPlaces,
    checklist: {},
  };
}

/** PRECACHE_URLS from sw.js (read by running it in a sandbox). */
function precacheList() {
  const sandbox = { self: { addEventListener() {}, registration: { scope: 'http://x/' }, location: { origin: 'http://x' } }, URL };
  vm.createContext(sandbox);
  vm.runInContext(`${readFileSync(path.join(ROOT, 'sw.js'), 'utf8')}\n;globalThis.__urls = [...PRECACHE_URLS];`, sandbox);
  return sandbox.__urls;
}

/* ================================================================================================
 * Command line
 * ============================================================================================== */

const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
const flagValue = (name) => flag(name)?.split('=')[1] ?? null;

const SIZES = {
  phone: { width: 390, height: 844 },
  laptop: { width: 1366, height: 900 },
};

/* ================================================================================================
 * Static server
 * ============================================================================================== */

function portFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer().once('error', () => resolve(false)).once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, '127.0.0.1');
  });
}

/**
 * Start tools/serve.mjs as a child process.
 * @param {number} port
 * @param {string} [base] serve the app under /<base>/ (like a GitHub Pages project site)
 */
async function startServer(port, base = '') {
  const child = spawn(process.execPath, [path.join(ROOT, 'tools', 'serve.mjs'), String(port), ...(base ? [base] : [])], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`tools/serve.mjs did not start on port ${port}`)), 10000);
    child.stdout.on('data', (data) => {
      if (String(data).includes('running at')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on('data', (data) => process.stderr.write(`[serve] ${data}`));
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`tools/serve.mjs exited early (code ${code})`));
    });
  });
  return {
    origin: `http://127.0.0.1:${port}`,
    url: `http://127.0.0.1:${port}/${base ? `${base}/` : ''}`,
    stop: () => new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      child.kill();
    }),
  };
}

/* ================================================================================================
 * Test harness
 * ============================================================================================== */

const results = []; // { scenario, size, name, status: 'pass'|'fail'|'skip'|'warn', detail }
const COLORS = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, text) => (COLORS ? `\x1b[${code}m${text}\x1b[0m` : text);
const MARK = { pass: paint(32, 'PASS'), fail: paint(31, 'FAIL'), skip: paint(33, 'SKIP'), warn: paint(33, 'WARN') };

/** Small helpers shared by the scenarios. */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const getState = (page) => page.evaluate(() => window.__heatwise.getState());
const getSession = (page) => page.evaluate(() => {
  const s = window.__heatwise.getSession();
  return {
    mode: s.mode, status: s.status, error: s.error, offline: s.offline, nowIndex: s.nowIndex, replay: s.replay,
    hours: s.bundle?.hours?.length ?? 0, days: s.bundle?.days?.length ?? 0, source: s.bundle?.source ?? null,
    place: s.bundle?.place?.name ?? null, peakIndex: s.bundle?.replay?.peakIndex ?? null, startIndex: s.bundle?.replay?.startIndex ?? null,
    level: s.risk?.hours?.[s.nowIndex]?.level ?? null, feels: s.risk?.hours?.[s.nowIndex]?.feelsLike ?? null,
    heatwave: Boolean(s.risk?.heatwave), normals: Boolean(s.bundle?.normals), riskHours: s.risk?.hours?.length ?? 0,
  };
});
const hashOf = (page) => page.evaluate(() => location.hash);
const textOf = async (page, selector) => (await page.locator(selector).first().innerText()).replace(/\s+/g, ' ').trim();
const LEVEL_LABELS = ['Low', 'Caution', 'High', 'Very high', 'Extreme'];

/** Wait until a condition in the page is true (returns false instead of throwing on timeout). */
async function until(page, fn, arg, timeout = 8000) {
  try {
    await page.waitForFunction(fn, arg, { timeout, polling: 50 });
    return true;
  } catch {
    return false;
  }
}

/** Accessibility and layout lint for the current page (cheap checks that catch integration slips). */
function pageLint() {
  const problems = [];
  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const counts = new Map();
  for (const el of document.querySelectorAll('[id]')) counts.set(el.id, (counts.get(el.id) ?? 0) + 1);
  for (const [id, n] of counts) if (n > 1) problems.push(`duplicate id #${id} (${n}×)`);
  const nameOf = (el) => {
    const byIds = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
    const byLabels = [...(el.labels ?? [])].map((label) => label.textContent).join(' ');
    return (el.getAttribute('aria-label') || byIds || byLabels || el.textContent || el.getAttribute('title')
      || el.querySelector('svg[aria-label]')?.getAttribute('aria-label') || '').trim();
  };
  for (const el of document.querySelectorAll('button, a[href], [role="button"], [role="slider"], [role="radio"], [role="switch"], summary')) {
    if (visible(el) && !nameOf(el)) problems.push(`control without a name: <${el.tagName.toLowerCase()} class="${el.className}">`);
  }
  for (const el of document.querySelectorAll('input:not([type="hidden"]), select, textarea')) {
    if (el.labels?.length || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.title) continue;
    problems.push(`form field without a label: ${el.type} #${el.id}`);
  }
  for (const img of document.querySelectorAll('img:not([alt])')) problems.push(`image without alt: ${img.src}`);
  for (const el of document.querySelectorAll('main .btn, main .chip, .app-nav__link, .place-button')) {
    if (!visible(el) || el.closest('[hidden], [inert], .tl__table-wrap')) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 24 || r.height < 24) problems.push(`touch target under 24 px: ${el.className} (${Math.round(r.width)}×${Math.round(r.height)})`);
  }
  if (document.querySelectorAll('main h1').length !== 1) problems.push(`${document.querySelectorAll('main h1').length} <h1> elements in <main>`);
  const overflow = document.documentElement.scrollWidth - window.innerWidth;
  if (overflow > 0) problems.push(`page scrolls sideways by ${overflow} px`);
  return problems;
}

/**
 * Run one scenario at one size, with its own browser contexts.
 * @returns {Promise<void>}
 */
async function runScenario(browser, scenario, sizeName, env) {
  const size = SIZES[sizeName];
  const contexts = [];
  const problems = []; // console errors, page errors, unhandled rejections, unexpected requests
  let lastPage = null;

  const record = (status, name, detail = '') => {
    results.push({ scenario: scenario.id, size: sizeName, name, status, detail });
    const line = `  ${MARK[status]} ${name}${detail ? paint(90, ` — ${detail}`) : ''}`;
    console.log(line);
  };

  const t = {
    size: sizeName,
    env,
    /** Record a check. */
    check(name, ok, detail = '') {
      record(ok ? 'pass' : 'fail', name, ok ? '' : String(detail ?? ''));
      return Boolean(ok);
    },
    /** A non-fatal observation (printed, never fails the run). */
    warn(name, detail = '') { record('warn', name, detail); },
    skip(name, detail = '') { record('skip', name, detail); },
    /** Console/page problems that a scenario deliberately causes. */
    allow: [],
    /**
     * Open the app in a fresh browser context.
     * @param {object} [o]
     * @param {object|null} [o.state] saved state to seed (null = brand-new visitor)
     * @param {number|null} [o.now] pinned clock (null = real time)
     * @param {string} [o.hash] route to open
     * @param {'light'|'dark'} [o.scheme] OS colour scheme
     * @param {boolean} [o.sw] allow the service worker (otherwise blocked and ?nosw is added)
     * @param {boolean} [o.fixtures] answer the weather APIs from tests/fixtures (false = real network)
     * @param {string} [o.base] app URL (defaults to the running server)
     * @param {string[]} [o.permissions]
     * @param {object} [o.geolocation]
     * @param {(name: string, url: URL) => ({ status: number, body?: string }|null)} [o.api] answer some API
     *   calls differently (e.g. a server error); return null to use the fixture
     */
    async open({ state = savedState(), now = NOW_MILD, hash = '#/today', scheme = 'light', sw = false, fixtures = true,
      base = env.server.url, permissions = [], geolocation = null, api = null } = {}) {
      const context = await browser.newContext({
        viewport: size, colorScheme: scheme, locale: 'en-US', deviceScaleFactor: 1, acceptDownloads: true,
        serviceWorkers: sw ? 'allow' : 'block', permissions, geolocation: geolocation ?? undefined,
      });
      contexts.push(context);
      await context.exposeBinding('__e2eReport', (_source, message) => problems.push(`unhandled rejection: ${message}`));
      await context.addInitScript(() => {
        window.addEventListener('unhandledrejection', (event) => {
          if (event.reason?.name === 'AbortError') return; // cancelled requests are expected
          window.__e2eReport?.(String(event.reason?.stack ?? event.reason));
        });
      });
      if (state) {
        await context.addInitScript((json) => {
          // Seed once per tab, so reloads keep whatever the test changed.
          if (sessionStorage.getItem('e2e-seeded')) return;
          localStorage.setItem('heatwise:state:v1', json);
          sessionStorage.setItem('e2e-seeded', '1');
        }, typeof state === 'string' ? state : JSON.stringify(state));
      }
      const page = await context.newPage();
      lastPage = page;
      page.apiCalls = []; // outside URLs the app asked for
      page.appResponses = []; // { path, status } for every file loaded from the app's own server
      const appOrigin = new URL(base).origin;
      page.on('response', (res) => {
        const url = new URL(res.url());
        if (url.origin === appOrigin) page.appResponses.push({ path: url.pathname, status: res.status() });
      });
      await page.route('**/*', (route) => {
        const url = new URL(route.request().url());
        if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return route.fallback();
        const name = API_HOSTS[url.hostname];
        if (!name) {
          problems.push(`unexpected request to ${url.origin}`);
          return route.abort('blockedbyclient');
        }
        page.apiCalls.push(url.href);
        const custom = api?.(name, url);
        if (custom) return route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{}', ...custom });
        if (!fixtures) return route.fallback();
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: FIXTURES[name] });
      });
      page.on('console', (msg) => {
        if (msg.type() === 'error' || msg.type() === 'warning') problems.push(`console.${msg.type()}: ${msg.text()}`);
      });
      page.on('pageerror', (err) => problems.push(`page error: ${err.stack || err.message}`));
      if (now !== null) await page.clock.setFixedTime(now);
      const url = `${base}${sw ? '' : '?nosw'}${hash}`;
      await page.goto(url);
      await page.waitForFunction(() => window.__heatwise, null, { timeout: 15000 });
      await page.evaluate(() => window.__heatwise.ready);
      return page;
    },
    /** Wait for a data view to finish loading. */
    async ready(page, view = 'today', timeout = 15000) {
      await page.waitForSelector(`.view--${view}[data-state="ready"]`, { timeout });
    },
    /** Lint the current page (a11y-lite + layout) and record the result. */
    async lint(page, name) {
      const found = await page.evaluate(pageLint);
      t.check(`${name}: names, labels, ids, targets, one h1, no sideways scroll`, found.length === 0, found.slice(0, 6).join('; '));
    },
  };

  console.log(paint(1, `\n${scenario.title} — ${sizeName} ${size.width}×${size.height}`));
  try {
    await scenario.run(t);
  } catch (err) {
    record('fail', 'scenario finished without an exception', err.stack?.split('\n').slice(0, 4).join(' | ') ?? String(err));
    if (lastPage && !lastPage.isClosed()) {
      mkdirSync(RESULTS_DIR, { recursive: true });
      const file = path.join(RESULTS_DIR, `${scenario.id}-${sizeName}.png`);
      await lastPage.screenshot({ path: file, fullPage: false }).catch(() => {});
      console.log(paint(90, `    screenshot: ${path.relative(ROOT, file)}`));
    }
  } finally {
    await sleep(150); // let late console messages arrive
    const unexpected = problems.filter((p) => !t.allow.some((re) => re.test(p)));
    record(unexpected.length ? 'fail' : 'pass', 'zero console errors, page errors and unhandled rejections',
      unexpected.slice(0, 5).join(' | '));
    await Promise.all(contexts.map((c) => c.close().catch(() => {})));
  }
}

/* ================================================================================================
 * Scenarios
 * ============================================================================================== */

/** Parse '27.7°C' / '82°F' → number. */
const tempValue = (text) => Number.parseFloat(String(text).replace(/[^\d.-]/g, ''));

/** Check every value of the "Yours" thresholds column against personalThresholds(). */
async function checkThresholds(t, page, scope, profile, units, name) {
  const shown = await page.$$eval(`${scope} .pf-thresholds__own strong`, (els) => els.map((e) => e.textContent.trim()));
  const want = personalThresholds(profile);
  const expected = [want.caution, want.high, want.veryHigh, want.extreme].map((c) => (units === 'imperial' ? cToF(c) : c));
  const unit = units === 'imperial' ? '°F' : '°C';
  const tolerance = units === 'imperial' ? 0.51 : 0.051; // °F whole degrees, °C one decimal
  const ok = shown.length === 4 && shown.every((text, i) => text.endsWith(unit) && Math.abs(tempValue(text) - expected[i]) <= tolerance);
  t.check(name, ok, `shown ${shown.join(' ')} · expected ${expected.map((v) => v.toFixed(1)).join(' ')} ${unit}`);
}

const SCENARIOS = [
  /* ---------------------------------------------------------------------------------------------- */
  {
    id: 'routes',
    title: 'Every route in light and dark',
    async run(t) {
      for (const scheme of ['light', 'dark']) {
        // Start elsewhere, so that visiting Today below is a real route change.
        const page = await t.open({ scheme, state: savedState({ people: PEOPLE, coolPlaces: COOL_PLACES }), now: NOW_HOT, hash: '#/learn/sources' });
        await page.waitForSelector('.view--learn');
        t.check(`${scheme}: theme follows the OS`, (await page.evaluate(() => document.documentElement.dataset.theme)) === scheme);
        for (const route of ['today', 'week', 'plan', 'people', 'learn', 'settings', 'replay', 'welcome']) {
          await page.evaluate((r) => { location.hash = `#/${r}`; }, route);
          await page.waitForSelector(`.view--${route === 'welcome' ? 'onboarding' : route}`);
          if (route === 'today' || route === 'week') await t.ready(page, route);
          await sleep(350);
          const info = await page.evaluate(() => ({
            title: document.title,
            current: document.querySelector('.app-nav a[aria-current="page"]')?.dataset.route ?? null,
            focused: document.activeElement?.tagName,
          }));
          t.check(`${scheme} #/${route}: title, focus on the h1${route === 'welcome' ? '' : ', nav marks the page'}`,
            info.title.endsWith('· HeatWise') && info.focused === 'H1' && (route === 'welcome' || info.current === route),
            JSON.stringify(info));
          await t.lint(page, `${scheme} #/${route}`);
        }
        await page.evaluate(() => { location.hash = '#/no-such-page'; });
        t.check(`${scheme}: an unknown route goes to Today`, await until(page, () => location.hash === '#/today'));
      }
    },
  },

  /* ---------------------------------------------------------------------------------------------- */
  {
    id: 'onboarding',
    title: 'Onboarding: search → profile → Today (and GPS)',
    async run(t) {
      const page = await t.open({ state: null, hash: '' });
      t.check('a new visitor lands on Welcome', await until(page, () => location.hash === '#/welcome'), await hashOf(page));
      t.check('Welcome hides the navigation', await page.locator('.app-nav').isHidden());
      t.check('Welcome headline', (await textOf(page, 'main h1')).includes('dangerous'));
      t.check('routes other than Welcome, Learn and Replay redirect to Welcome',
        await page.evaluate(() => { location.hash = '#/plan'; }).then(() => until(page, () => location.hash === '#/welcome')));

      await page.click('#onb-start');
      await page.waitForSelector('.place-search__input');
      t.check('step 2: choose a place', (await hashOf(page)) === '#/welcome/location');
      await page.fill('.place-search__input', 'Alice');
      await page.waitForSelector('.place-option', { timeout: 6000 });
      t.check('search shows results with the place name', (await textOf(page, '.place-option')).includes('Alice Springs'));
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      t.check('choosing a result moves to step 3', await until(page, () => location.hash === '#/welcome/profile'));
      let state = await getState(page);
      t.check('the place is saved and active', state.places.length === 1 && state.activePlaceId === ALICE.id, JSON.stringify(state.places.map((p) => p.id)));

      await page.click('label.pf-choice:has(input[value="senior"])');
      await page.click('label.pf-option:has(input[value="none"])');
      await page.click('label[for="onb-hasCondition"]');
      await until(page, () => window.__heatwise.getState().profile.conditions.length > 0);
      state = await getState(page);
      t.check('quick profile answers are saved', state.profile.ageGroup === 'senior' && state.profile.homeCooling === 'none'
        && state.profile.conditions.length > 0, JSON.stringify(state.profile));
      const preview = await page.$$eval('.onb-preview__temp strong', (els) => els.map((e) => e.textContent.trim()));
      const want = personalThresholds(state.profile);
      t.check('the warning preview shows the personal thresholds',
        Math.abs(tempValue(preview[0]) - want.caution) < 0.06 && Math.abs(tempValue(preview[1]) - want.high) < 0.06, preview.join(' '));

      await page.click('#onb-finish');
      await t.ready(page);
      state = await getState(page);
      t.check('Finish lands on Today, onboarded', (await hashOf(page)) === '#/today' && state.onboarded === true);
      t.check('the header shows the chosen place', (await textOf(page, '#place-button')).includes('Alice Springs'));
      t.check('focus moved to the page heading', await page.evaluate(() => document.activeElement?.tagName === 'H1'));

      // "Use my location" (GPS + reverse geocoding), on a second brand-new visit
      const gps = await t.open({ state: null, hash: '#/welcome/location', permissions: ['geolocation'],
        geolocation: { latitude: -23.698, longitude: 133.881 } });
      await gps.click('.place-search__gps');
      t.check('"Use my location" finds the town and moves on', await until(gps, () => location.hash === '#/welcome/profile', null, 10000));
      const gpsState = await getState(gps);
      t.check('GPS place: rounded coordinates, reverse-geocoded name',
        gpsState.places[0]?.name === 'Alice Springs' && gpsState.places[0]?.source === 'gps' && gpsState.places[0]?.latitude === -23.7,
        JSON.stringify(gpsState.places[0]));
      t.check('reverse geocoding went to BigDataCloud', gps.apiCalls.some((u) => u.includes('api.bigdatacloud.net')));
    },
  },

  /* ---------------------------------------------------------------------------------------------- */
  {
    id: 'today',
    title: 'Today: hero, timeline, metric toggle, checklist',
    async run(t) {
      const page = await t.open({ now: NOW_HOT, state: savedState({ people: PEOPLE }) });
      await t.ready(page);
      const s = await getSession(page);
      t.check('forecast loaded from the (fixture) network', s.status === 'ready' && s.hours === 168 && s.source === 'network', JSON.stringify(s));
      t.check('"now" is 3 pm on the hottest day (hour 159)', s.nowIndex === 159, String(s.nowIndex));
      t.check('climate normals arrive in the background', await until(page, () => Boolean(window.__heatwise.getSession().bundle?.normals)));

      const badge = await page.locator('.card--hero .risk-badge').first();
      const badgeText = (await badge.innerText()).trim();
      t.check('hero badge shows the current level (text, not just colour)', badgeText.startsWith(LEVEL_LABELS[s.level])
        && (await badge.getAttribute('class')).includes(`risk-${s.level}`), `${badgeText} vs level ${s.level}`);
      t.check('hero is tinted for the level', await page.locator(`.risk-${s.level} .card--hero, .card--hero.risk-${s.level}`).count() > 0);
      const heroText = await textOf(page, '.card--hero');
      t.check('hero shows the feels-like temperature', heroText.includes(`${Math.round(s.feels)}°`), `feels ${s.feels}`);
      t.check('the h1 is the advice headline', (await textOf(page, 'main h1')).length > 10);
      t.check('"Planning for" links to the profile settings', (await page.getAttribute('#today-profile', 'href')) === '#/settings/profile');
      t.check('the footer has the Australian emergency number', (await page.getAttribute('.app-footer__call', 'href')) === 'tel:000');
      t.check('the data licence links to open-meteo.com and CC BY 4.0', await page.evaluate(() => {
        const hrefs = [...document.querySelectorAll('.app-footer__attribution a[target="_blank"]')].map((a) => a.href);
        return hrefs.includes('https://open-meteo.com/') && hrefs.includes('https://creativecommons.org/licenses/by/4.0/');
      }));
      await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
      await page.keyboard.press('Tab');
      const skip = await page.evaluate(() => document.activeElement?.classList.contains('skip-link'));
      await page.keyboard.press('Enter');
      t.check('the first Tab reaches "Skip to content", which moves focus to the page without changing the route',
        skip && await page.evaluate(() => document.activeElement?.id === 'main' && location.hash === '#/today'));

      // Timeline
      const plot = page.locator('#today-timeline .tl__plot[role="slider"]');
      t.check('timeline is mounted with a spoken summary', (await plot.count()) === 1 && ((await plot.getAttribute('aria-label')) ?? '').length > 20);
      await plot.focus();
      const before = await plot.getAttribute('aria-valuetext');
      await page.keyboard.press('ArrowRight');
      t.check('arrow keys move through the hours', (await plot.getAttribute('aria-valuetext')) !== before, `${before}`);
      t.check('the hour card follows the keyboard', await page.locator('#today-timeline .tl__tip').isVisible());
      await page.keyboard.press('Escape');

      // Metric toggle (Heat / Air / UV)
      const summary = () => plot.getAttribute('aria-label');
      const heatSummary = await summary();
      await page.click('#today-metric-air');
      t.check('Air metric selected', (await page.getAttribute('#today-metric-air', 'aria-checked')) === 'true');
      t.check('the timeline switches to air quality', await until(page, (text) => document.querySelector('#today-timeline .tl__plot')?.getAttribute('aria-label') !== text, heatSummary)
        && /air|aqi/i.test(await summary()), await summary());
      await page.focus('#today-metric-air');
      await page.keyboard.press('ArrowRight');
      t.check('arrow keys move to UV', (await page.getAttribute('#today-metric-uv', 'aria-checked')) === 'true' && /uv/i.test(await summary()));
      await page.click('#today-metric-heat');

      // Table view
      await page.click('#today-timeline .tl__toggle');
      t.check('"Show as table" swaps in an accessible table', await page.locator('#today-timeline table').isVisible());
      await page.click('#today-timeline .tl__toggle');
      t.check('…and back to the chart', await page.locator('#today-timeline .tl__plot').isVisible());

      // Checklist
      const first = page.locator('.today-action input[type="checkbox"]').first();
      const itemId = await first.evaluate((el) => el.closest('[data-id]')?.dataset.id ?? el.value ?? el.id);
      await first.check();
      let checklist = (await getState(page)).checklist;
      const key = Object.keys(checklist)[0] ?? '';
      t.check('ticking an action saves it for today and this place', key === `2026-12-07|${ALICE.id}` && Object.values(checklist[key] ?? {}).includes(true), `${key} ${JSON.stringify(checklist)}`);
      t.check('the tick is still there after a re-render', await page.locator('.today-action input[type="checkbox"]').first().isChecked());
      await page.locator('.today-action input[type="checkbox"]').first().uncheck();
      checklist = (await getState(page)).checklist;
      t.check('unticking removes it', Object.keys(checklist).length === 0, `${itemId} ${JSON.stringify(checklist)}`);

      // "Why is it …?" disclosure
      await page.click('#today-why-summary');
      t.check('"Why" explains reasons and Standard vs Yours thresholds', await page.locator('#today-why[open]').count() === 1
        && /yours/i.test(await textOf(page, '#today-why')));
      t.check('heatwave card is shown during the hot spell', s.heatwave && (await page.locator('#today-heatwave-title').count()) === 1);
      await t.lint(page, 'Today');
    },
  },

  /* ---------------------------------------------------------------------------------------------- */
  {
    id: 'week',
    title: '7 days: rows expand to a 24-hour timeline',
    async run(t) {
      const page = await t.open({ now: NOW_HOT, hash: '#/week' });
      await t.ready(page, 'week');
      const s = await getSession(page);
      const rows = page.locator('.week-day__toggle');
      t.check('one row per forecast day', (await rows.count()) === s.days, `${await rows.count()} rows, ${s.days} days`);
      t.check('the heatwave is marked', /heatwave/i.test(await textOf(page, '.view--week')));
      const row = rows.nth(1);
      t.check('rows start collapsed', (await row.getAttribute('aria-expanded')) === 'false');
      await row.click();
      t.check('a row expands (aria-expanded)', (await row.getAttribute('aria-expanded')) === 'true');
      const panelId = await row.getAttribute('aria-controls');
      const panel = page.locator(panelId ? `[id="${panelId}"]` : '.week-day.is-open');
      t.check('the expanded day shows a 24-hour timeline', await until(page, (id) => Boolean(document.getElementById(id)?.querySelector('.tl__plot')), panelId)
        && (await panel.locator('.tl__plot').count()) === 1);
      await row.click();
      t.check('…and collapses again', (await row.getAttribute('aria-expanded')) === 'false' && (await page.locator('.view--week .tl__plot').count()) === 0);
      await t.lint(page, '7 days');
    },
  },

  /* ---------------------------------------------------------------------------------------------- */
  {
    id: 'plan',
    title: 'Plan: safest windows, deep links, calendar file, cool places',
    async run(t) {
      const page = await t.open({ now: NOW_MILD, hash: '#/plan?activity=walk&duration=60&range=3days',
        state: savedState({ profile: OLDER_FAN }) });
      await page.waitForSelector('.view--plan .plan-best', { timeout: 15000 });
      t.check('the deep link fills the form', await page.isChecked('input[name="plan-range"][value="3days"]')
        && await page.isChecked('input[name="plan-duration"][value="60"]'));
      const best = await textOf(page, '.plan-best');
      t.check('the best window shows a time range and a level', /\d/.test(best) && LEVEL_LABELS.some((l) => best.includes(l)), best.slice(0, 120));
      t.check('the windows are highlighted on the timeline', await page.locator('.view--plan .tl__hl-band').count() > 0);

      const [download] = await Promise.all([page.waitForEvent('download'), page.click('.plan-best [data-action="add-calendar"]')]);
      const ics = readFileSync(await download.path(), 'utf8');
      const lines = ics.replace(/\r\n /g, '').split('\r\n');
      t.check('"Add to calendar" downloads a valid .ics file', download.suggestedFilename().endsWith('.ics')
        && lines[0] === 'BEGIN:VCALENDAR' && lines.includes('BEGIN:VEVENT') && ics.endsWith('\r\n')
        && lines.some((l) => /^DTSTART:\d{8}T\d{6}Z$/.test(l)) && lines.some((l) => l.startsWith('TRIGGER:-PT30M')), download.suggestedFilename());
      t.check('every .ics line is at most 75 octets', ics.split('\r\n').every((l) => Buffer.byteLength(l) <= 75));

      const bestBefore = best;
      await page.click('label.plan-activity:has(input[value="run"])');
      t.check('changing the activity updates the results', await until(page, (text) => {
        const el = document.querySelector('.plan-best, .plan-none, .plan-nofit, .plan-result');
        return el && el.textContent.replace(/\s+/g, ' ').trim() !== text;
      }, bestBefore));

      // Cool places: add one
      await page.click('#cool-add');
      await page.waitForSelector('dialog.modal--cool-place[open]');
      await page.fill('#cool-name', 'Town library');
      await page.fill('#cool-address', '1 Gregory Terrace');
      await page.click('dialog [data-modal-action="save"]');
      await page.waitForSelector('dialog.modal--cool-place', { state: 'detached' });
      t.check('a cool place can be added', (await getState(page)).coolPlaces.some((c) => c.name === 'Town library')
        && (await textOf(page, '.view--plan')).includes('Town library'));
      const osm = await page.getAttribute('a[href*="openstreetmap.org/search"]', 'href');
      t.check('"Find cooling centres" searches near the place', Boolean(osm) && osm.includes('Alice%20Springs'), osm);
      await t.lint(page, 'Plan');
    },
  },

  /* ---------------------------------------------------------------------------------------------- */
  {
    id: 'people',
    title: 'People: add, edit, check in, message, delete, print',
    async run(t) {
      const page = await t.open({ now: NOW_MILD, hash: '#/people', state: savedState({ coolPlaces: COOL_PLACES }) });
      await page.waitForSelector('#person-add');
      await page.click('#person-add');
      await page.waitForSelector('dialog.modal--person[open]');
      t.check('the add dialog opens with focus on the name', await page.evaluate(() => document.activeElement?.id === 'person-name'));
      await page.click('dialog [data-modal-action="save"]');
      t.check('a name is required', await page.locator('#person-name-error').isVisible());
      await page.fill('#person-name', 'Mary Collins');
      await page.fill('#person-phone', '+61 400 123 456');
      await page.selectOption('#person-age', 'senior');
      await page.click('dialog label.switch:has(input[name="livesAlone"])');
      await page.click('dialog [data-modal-action="save"]');
      await page.waitForSelector('dialog.modal--person', { state: 'detached' });
      let people = (await getState(page)).people;
      t.check('the person is saved', people.length === 1 && people[0].name === 'Mary Collins' && people[0].livesAlone === true, JSON.stringify(people));
      const badgeText = (await page.locator('.person-card .risk-badge').first().innerText().catch(() => '')).trim();
      t.check('their card shows their own risk today', LEVEL_LABELS.some((label) => badgeText.startsWith(label)), badgeText || 'no badge');

      await page.click('.person-card [data-action="edit"]');
      await page.waitForSelector('dialog.modal--person[open]');
      await page.fill('#person-name', 'Mary C.');
      await page.press('#person-name', 'Enter');
      await page.waitForSelector('dialog.modal--person', { state: 'detached' });
      people = (await getState(page)).people;
      t.check('editing saves (Enter submits)', people[0]?.name === 'Mary C.');

      await page.click('.person-card [data-action="checkin"]');
      t.check('"Mark checked in" records the time', await until(page, (now) => window.__heatwise.getState().people[0]?.checkins?.[0] === now, NOW_MILD));
      t.check('the card shows the last check-in', (await textOf(page, '.person-card')).includes('just now'));

      await page.click('.person-card [data-action="message"]');
      await page.waitForSelector('dialog.modal--message[open]');
      const sms = await page.getAttribute('#message-sms', 'href');
      const text = await page.inputValue('#message-text');
      t.check('the message is ready to send by SMS', sms.startsWith('sms:+61400123456?&body=') && decodeURIComponent(sms.split('?&body=')[1]) === text, sms.slice(0, 40));
      t.check('there is a call link', (await page.getAttribute('#message-call', 'href')) === 'tel:+61400123456');
      await page.keyboard.press('Escape');
      await page.waitForSelector('dialog.modal--message', { state: 'detached' });

      // Print my heat plan (window.print is stubbed; print media is emulated)
      await page.evaluate(() => { window.__printed = 0; window.print = () => { window.__printed += 1; }; });
      await page.click('#print-plan');
      const printed = await page.evaluate(() => ({
        calls: window.__printed,
        ready: document.body.classList.contains('print-plan') && !document.getElementById('print-root').hidden,
        text: document.getElementById('print-root').innerText,
      }));
      t.check('"Print my heat plan" fills the print page and opens the print dialog', printed.calls === 1 && printed.ready);
      t.check('the plan has the emergency number, people and cool places', printed.text.includes('000')
        && printed.text.includes('Mary C.') && printed.text.includes('Alice Springs Public Library'));
      await page.emulateMedia({ media: 'print' });
      t.check('in print, only the plan is shown', await page.evaluate(() => getComputedStyle(document.getElementById('app')).display === 'none'
        && getComputedStyle(document.getElementById('print-root')).display !== 'none'));
      await page.emulateMedia({ media: 'screen' });
      await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
      t.check('after printing the page is restored', await page.evaluate(() => !document.body.classList.contains('print-plan')
        && document.getElementById('print-root').hidden));

      await page.click('.person-card [data-action="remove"]');
      await page.waitForSelector('dialog[role="alertdialog"][open]');
      t.check('removing asks first, with focus on Cancel', await page.evaluate(() => document.activeElement?.dataset?.modalAction === 'cancel'));
      await page.click('dialog [data-modal-action="confirm"]');
      t.check('the person is removed', await until(page, () => window.__heatwise.getState().people.length === 0));
      await t.lint(page, 'People');
    },
  },

  /* ---------------------------------------------------------------------------------------------- */
  {
    id: 'learn',
    title: 'Learn: symptom checker → emergency, deep links',
    async run(t) {
      // Learn works before onboarding, so a deep link from a search or a friend just opens.
      const fresh = await t.open({ state: null, hash: '#/learn/symptoms' });
      t.check('a new visitor can open #/learn/symptoms', await until(fresh, () => document.activeElement?.id === 'learn-symptoms-title')
        && (await hashOf(fresh)) === '#/learn/symptoms', await hashOf(fresh));

      const page = await t.open({ hash: '#/learn/symptoms' });
      t.check('#/learn/symptoms focuses its section', await until(page, () => document.activeElement?.id === 'learn-symptoms-title'));
      t.check('the emergency card calls the local number', (await page.getAttribute('.lrn-emergency .lrn-call', 'href')) === 'tel:000');
      const result = () => page.$eval('#learn-checker-stage', (s) => s.querySelector('[data-result]')?.dataset.result ?? null);
      await page.click('#learn-checker-yes');
      t.check('confusion or fainting → emergency', await until(page, () => document.querySelector('#learn-checker-stage [data-result]')?.dataset.result === 'emergency'));
      t.check('the emergency result has a big call button', (await page.getAttribute('.lrn-result__call', 'href')) === 'tel:000'
        && (await textOf(page, '.lrn-result')).includes('Do not give them anything to drink'));
      await page.click('#learn-checker-restart');
      for (const answer of ['no', 'no', 'yes']) {
        await page.click(`#learn-checker-${answer}`);
        await sleep(120);
      }
      t.check('heavy sweating, dizziness … → heat exhaustion steps', (await result()) === 'exhaustion');

      await page.evaluate(() => { location.hash = '#/learn/method'; });
      t.check('#/learn/method scrolls to and focuses "How HeatWise works"', await until(page, () => document.activeElement?.id === 'learn-method-title'));
      t.check('the document title names the section', (await page.title()).startsWith('How HeatWise works'));
      await page.click('.lrn-nav a[data-section="air"]');
      t.check('topic chips are links (#/learn/air)', await until(page, () => location.hash === '#/learn/air'));
      await t.lint(page, 'Learn');
    },
  },

  /* ---------------------------------------------------------------------------------------------- */
  {
    id: 'settings',
    title: 'Settings: thresholds, °F everywhere, dark theme, large text',
    async run(t) {
      const page = await t.open({ hash: '#/settings', state: savedState({ profile: DEFAULT_PROFILE }) });
      await page.waitForSelector('.set-levels .pf-thresholds__own');
      await checkThresholds(t, page, '.set-levels', DEFAULT_PROFILE, 'metric', 'standard adult thresholds');
      await page.click('label.pf-choice:has(input#set-age-senior)');
      await until(page, () => window.__heatwise.getState().profile.ageGroup === 'senior');
      await sleep(150);
      await checkThresholds(t, page, '.set-levels', { ...DEFAULT_PROFILE, ageGroup: 'senior' }, 'metric', 'age 75+ lowers the thresholds by 3 °C');
      await page.click('label.pf-option:has(input#set-cool-none)');
      await until(page, () => window.__heatwise.getState().profile.homeCooling === 'none');
      await sleep(150);
      const profile = { ...DEFAULT_PROFILE, ageGroup: 'senior', homeCooling: 'none' };
      await checkThresholds(t, page, '.set-levels', profile, 'metric', '…and no A/C lowers them again');

      // °F everywhere
      await page.click('label.segmented__option:has(#set-units-imperial)');
      t.check('units saved as °F', await until(page, () => window.__heatwise.getState().settings.units === 'imperial'));
      await sleep(150);
      await checkThresholds(t, page, '.set-levels', profile, 'imperial', 'thresholds switch to °F');
      for (const route of ['today', 'week', 'plan', 'people', 'learn']) {
        await page.evaluate((r) => { location.hash = `#/${r}`; }, route);
        await page.waitForSelector(`.view--${route}`);
        if (route === 'today' || route === 'week') await t.ready(page, route);
        await sleep(300);
        const text = await page.evaluate(() => document.getElementById('app').innerText);
        t.check(`#/${route} shows °F and never °C`, !/°\s?C\b/.test(text) && (route === 'people' || text.includes('°F')),
          (text.match(/.{0,30}°\s?C\b/) ?? [''])[0]);
      }

      // Theme and text size
      await page.evaluate(() => { location.hash = '#/settings/display'; });
      await page.waitForSelector('#set-theme-dark');
      await page.click('label.segmented__option:has(#set-theme-dark)');
      t.check('dark theme applies at once', await until(page, () => document.documentElement.dataset.theme === 'dark'));
      const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      t.check('the page background turns dark', /rgb\((1[0-9]|[0-9]), (1[0-9]|2[0-9]|[0-9]), (2[0-9]|1[0-9]|[0-9])\)/.test(bg), bg);
      await page.click('label.segmented__option:has(#set-textSize-large)');
      t.check('large text scales the page to 112.5%', await until(page, () => getComputedStyle(document.documentElement).fontSize === '18px'));
      const saved = (await getState(page)).settings;
      t.check('display settings are saved', saved.theme === 'dark' && saved.textSize === 'large', JSON.stringify(saved));
      await page.evaluate(() => { location.hash = '#/today'; });
      await t.ready(page);
      await t.lint(page, 'Today in dark, large text, °F');
      await page.reload();
      await t.ready(page);
      t.check('settings survive a reload', await page.evaluate(() => document.documentElement.dataset.theme === 'dark'
        && document.documentElement.dataset.textSize === 'large'));

      // Emergency number override
      await page.evaluate(() => { location.hash = '#/settings/safety'; });
      await page.waitForSelector('#set-emergency');
      await page.fill('#set-emergency', '999');
      t.check('your own emergency number is used everywhere', await until(page, () => document.querySelector('.app-footer__call')?.getAttribute('href') === 'tel:999'));
    },
  },

  /* ---------------------------------------------------------------------------------------------- */
  {
    id: 'places',
    title: 'Place switching from the header',
    async run(t) {
      const page = await t.open({ now: NOW_MILD, state: savedState({ places: [ALICE, DARWIN] }) });
      await t.ready(page);
      t.check('Alice Springs is shown first', (await textOf(page, '#place-button')).includes('Alice Springs'));
      await page.click('#place-button');
      await page.waitForSelector('dialog[open] .place-picker__saved');
      t.check('the picker lists saved places, current one marked', (await page.locator('dialog[open] .place-picker__saved .place-option').count()) === 2
        && (await textOf(page, 'dialog[open] .place-option.is-current')).includes('Alice Springs'));
      const calls = page.apiCalls.length;
      await page.click('dialog[open] .place-picker__saved .place-option:not(.is-current)');
      await page.waitForSelector('dialog[open]', { state: 'detached' });
      t.check('switching updates the active place', (await getState(page)).activePlaceId === DARWIN.id);
      t.check('the header follows', await until(page, () => document.getElementById('place-button')?.textContent.includes('Darwin')));
      t.check('the forecast for the new place is loaded', await until(page, () => window.__heatwise.getSession().bundle?.place?.name === 'Darwin'
        && window.__heatwise.getSession().status === 'ready') && page.apiCalls.slice(calls).some((u) => u.includes('latitude=-12.46')));
      await t.ready(page);
      t.check('focus returns to the place button', await page.evaluate(() => document.activeElement?.id === 'place-button'));

      // Keyboard only: search, ↓, Enter
      await page.keyboard.press('Enter');
      await page.waitForSelector('dialog[open] .place-search__input');
      await page.keyboard.type('Alice');
      await page.waitForSelector('dialog[open] .place-search__results .place-option', { timeout: 6000 });
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      t.check('keyboard search switches back to Alice Springs', await until(page, () => window.__heatwise.getState().activePlaceId === '-23.70,133.88'));
      await page.click('#place-button');
      await page.waitForSelector('dialog[open]');
      await page.keyboard.press('Escape');
      t.check('Esc closes the picker', await until(page, () => !document.querySelector('dialog[open]')));
    },
  },

  /* ---------------------------------------------------------------------------------------------- */
  {
    id: 'replay',
    title: 'Heatwave replay: start, play, scrub, peak, exit',
    async run(t) {
      const page = await t.open({ now: NOW_MILD, hash: '#/replay' });
      await page.waitForSelector('[data-replay-start="pnw-2021"]');
      const liveH1 = await textOf(page, 'main h1');
      await page.click('[data-replay-start="pnw-2021"]');
      t.check('the replay starts on Today', await until(page, () => window.__heatwise.getSession().mode === 'replay' && location.hash === '#/today', null, 10000));
      await page.waitForSelector('.replay-bar #replay-bar-play');
      await t.ready(page);
      let s = await getSession(page);
      t.check('playback begins at the event start', s.nowIndex === s.startIndex && s.place === 'Portland', JSON.stringify({ i: s.nowIndex, start: s.startIndex, place: s.place }));
      t.check('the location button shows the replay place and is locked', await page.isDisabled('#place-button')
        && (await textOf(page, '#place-button')).includes('Portland'));
      const replayH1 = await textOf(page, 'main h1');
      t.check('Today now shows the replay hour (26 June 2021, 6 am)', liveH1 !== replayH1
        && await until(page, () => /Jun 26, 2021 · 6 am/.test(document.querySelector('.card--hero')?.innerText.replace(/\s+/g, ' '))),
      `${liveH1} → ${replayH1}`);

      // Play / pause
      await page.click('#replay-bar-play');
      t.check('Play advances hour by hour', await until(page, (start) => window.__heatwise.getSession().nowIndex >= start + 2, s.startIndex, 6000));
      await page.click('#replay-bar-play');
      t.check('Pause stops it', await until(page, () => window.__heatwise.getSession().replay?.playing === false));

      // Speed
      if (await page.locator('.rb-speed:has(input[value="4"])').isVisible()) await page.click('.rb-speed:has(input[value="4"])');
      else {
        await page.click('#replay-bar-speed-cycle');
        await page.click('#replay-bar-speed-cycle');
      }
      t.check('speed can be set to 4×', (await getSession(page)).replay?.speed === 4);

      // Scrub with the slider (keyboard), then jump to the peak
      s = await getSession(page);
      await page.focus('#replay-bar-scrubber');
      await page.keyboard.press('ArrowRight');
      t.check('→ on the scrubber moves one hour', await until(page, (i) => window.__heatwise.getSession().nowIndex === i + 1, s.nowIndex));
      await page.keyboard.press('Home');
      t.check('Home jumps to the first hour', await until(page, () => window.__heatwise.getSession().nowIndex === 0));
      const box = await page.locator('#replay-bar-scrubber').boundingBox();
      await page.mouse.click(box.x + box.width * 0.75, box.y + box.height / 2);
      t.check('clicking the scrubber seeks', await until(page, (n) => window.__heatwise.getSession().nowIndex > n * 0.6, s.hours));
      await page.click('#replay-bar-peak');
      s = await getSession(page);
      t.check('"Peak" jumps to the hottest hour', s.nowIndex === s.peakIndex, `${s.nowIndex} vs ${s.peakIndex}`);
      t.check('at the peak a 75+ person without A/C is at Extreme risk', s.level === 4
        && (await textOf(page, '.card--hero .risk-badge')).startsWith('Extreme'));

      // Exit
      await page.click('#replay-bar-exit');
      t.check('Exit returns to live data and the page you came from', await until(page, () => window.__heatwise.getSession().mode === 'live' && location.hash === '#/replay'));
      t.check('the replay bar is gone and the location button works again', (await page.locator('.replay-bar').count()) === 0
        && !(await page.isDisabled('#place-button')));

      // A brand-new visitor can try the replay from Welcome, and Exit takes them back there.
      const fresh = await t.open({ state: null, hash: '' });
      await fresh.click('#onb-replay');
      t.check('"See a heatwave replay (no setup)" works for a new visitor', await until(fresh, () => window.__heatwise.getSession().mode === 'replay' && location.hash === '#/today', null, 10000));
      await fresh.waitForSelector('#replay-bar-exit');
      await fresh.click('#replay-bar-exit');
      t.check('…and Exit returns to Welcome', await until(fresh, () => location.hash === '#/welcome'));
    },
  },

  /* ---------------------------------------------------------------------------------------------- */
  {
    id: 'offline',
    title: 'Offline: banner, saved forecast, offline reload (service worker)',
    async run(t) {
      const page = await t.open({ now: NOW_MILD, sw: true });
      await t.ready(page);
      const cached = await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.ready;
        for (let i = 0; i < 80 && !navigator.serviceWorker.controller; i += 1) await new Promise((r) => setTimeout(r, 100));
        const names = await caches.keys();
        const cache = await caches.open(names.find((n) => n.startsWith('heatwise-')));
        return { scope: reg.scope, controlled: Boolean(navigator.serviceWorker.controller), count: (await cache.keys()).length };
      });
      const expected = precacheList().length;
      t.check('the service worker controls the page and precached every file', cached.controlled && cached.count === expected,
        `${cached.count}/${expected} files, scope ${cached.scope}`);

      await page.context().setOffline(true);
      t.check('going offline shows the offline banner', await until(page, () => /offline/i.test(document.querySelector('.banner--offline')?.textContent ?? '')));
      t.check('the forecast stays on screen', (await page.locator('.view--today[data-state="ready"]').count()) === 1);

      await page.reload();
      await page.waitForFunction(() => window.__heatwise, null, { timeout: 15000 });
      await t.ready(page);
      const s = await getSession(page);
      t.check('an offline reload opens the app with the saved forecast', s.status === 'ready' && s.source === 'cache' && s.hours === 168, JSON.stringify(s));
      t.check('…with the offline banner', await page.locator('.banner--offline').isVisible());
      await page.evaluate(() => { location.hash = '#/week'; });
      await t.ready(page, 'week');
      t.check('other pages work offline', (await page.locator('.week-day__toggle').count()) === 7);
      await page.evaluate(() => window.__heatwise.actions.startReplay('uk-2022'));
      t.check('replays work offline', (await getSession(page)).mode === 'replay');
      await page.evaluate(() => window.__heatwise.actions.exitReplay());

      await page.context().setOffline(false);
      t.check('back online: the banner goes away', await until(page, () => !document.querySelector('.banner--offline')));
      t.check('…and the forecast refreshes', await until(page, () => window.__heatwise.getSession().bundle?.source === 'network'
        && window.__heatwise.getSession().status === 'ready'));
    },
  },

  /* ---------------------------------------------------------------------------------------------- */
  {
    id: 'resilience',
    title: 'Resilience: weather service down, broken saved data, failed search',
    async run(t) {
      // These failures are deliberate, so their warnings are expected.
      t.allow = [/forecast update failed/, /Failed to load resource: the server responded with a status of 50\d/,
        /saved settings could not be read/];
      let down = true;
      const page = await t.open({ api: (name) => (down && name === 'forecast' ? { status: 503, body: '{"error":true,"reason":"Down for maintenance"}' } : null) });
      await page.waitForSelector('.view--today[data-state="error"]', { timeout: 20000 });
      t.check('no forecast and no saved copy: a friendly error card with "Try again"', await page.locator('.view--today [data-action="refresh"]').isVisible()
        && /couldn.t load the forecast/i.test(await textOf(page, '.view--today')));
      t.check('the error card is announced (role="alert")', (await page.locator('.view--today [role="alert"]').count()) === 1);
      down = false;
      await page.click('.view--today [data-action="refresh"]');
      await t.ready(page);
      t.check('"Try again" loads the forecast once the service is back', (await getSession(page)).status === 'ready');

      // The service fails again on a refresh: the saved forecast stays, with a Retry banner.
      down = true;
      await page.evaluate(() => window.__heatwise.actions.refresh({ force: true }));
      t.check('a failed refresh keeps the forecast on screen and offers Retry', await until(page, () => Boolean(document.getElementById('banner-retry')), null, 15000)
        && (await page.locator('.view--today[data-state="ready"]').count()) === 1);
      down = false;
      await page.click('#banner-retry');
      t.check('Retry clears the warning', await until(page, () => !document.getElementById('banner-retry') && window.__heatwise.getSession().status === 'ready', null, 15000));

      // Nine days later, still without the service: the saved forecast has run out, so its last hour
      // must never be shown as "now".
      down = true;
      await page.clock.setFixedTime(NOW_MILD + 9 * 24 * 3600 * 1000);
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      t.check('a saved forecast that has run out is not shown as the current risk', await until(page, () => {
        const view = document.querySelector('.view--today');
        return view?.dataset.state === 'error' && /run out/.test(view.textContent) && !window.__heatwise.getSession().bundle;
      }, null, 20000));
      down = false;

      // Corrupt saved data never breaks the app.
      const broken = await t.open({ state: '{"version":1,"onboarded":tru', hash: '#/today' });
      t.check('corrupt saved data: the app starts fresh on Welcome', await until(broken, () => location.hash === '#/welcome')
        && (await broken.locator('main h1').count()) === 1);

      // Place search that fails shows a calm message instead of breaking.
      const search = await t.open({ state: null, hash: '#/welcome/location', api: (name) => (name === 'geocode' ? { status: 500 } : null) });
      await search.fill('.place-search__input', 'Alice');
      t.check('a failed place search explains itself', await until(search, () => /isn.t working right now/.test(document.querySelector('.place-search__status')?.textContent ?? ''), null, 10000));
    },
  },

  /* ---------------------------------------------------------------------------------------------- */
  {
    id: 'live',
    title: 'Live smoke test against the real APIs',
    sizes: ['laptop'],
    async run(t) {
      if (!t.env.online) {
        t.skip('live APIs', t.env.offlineReason);
        return;
      }
      const page = await t.open({ state: null, hash: '#/welcome/location', fixtures: false, now: null });
      await page.fill('.place-search__input', 'London');
      t.check('real place search finds London', await until(page, () => /London/.test(document.querySelector('.place-option')?.textContent ?? ''), null, 15000));
      await page.click('.place-option >> nth=0');
      await page.waitForSelector('#onb-finish');
      await page.click('#onb-finish');
      await t.ready(page, 'today', 30000);
      const s = await getSession(page);
      t.check('the real forecast loads (7 days of hours) and is scored', s.source === 'network' && s.hours >= 160 && s.riskHours === s.hours, JSON.stringify(s));
      t.check('UK numbers: °C and 999', (await textOf(page, '.card--hero')).includes('°C')
        && (await page.getAttribute('.app-footer__call', 'href')) === 'tel:999');
      const hasAir = await page.evaluate(() => window.__heatwise.getSession().bundle.hours.some((h) => h.aqi !== null));
      t.check('air quality is joined onto the forecast', hasAir);
      if (await until(page, () => Boolean(window.__heatwise.getSession().bundle?.normals), null, 30000)) t.check('climate normals load from the archive', true);
      else t.warn('climate normals did not arrive within 30 s', 'the archive API can be slow; not counted as a failure');
      await page.evaluate(() => { location.hash = '#/week'; });
      await t.ready(page, 'week');
      t.check('7 days renders with live data', (await page.locator('.week-day__toggle').count()) >= 7);
    },
  },

  /* ---------------------------------------------------------------------------------------------- */
  {
    id: 'subpath',
    title: 'Hosted under a sub-path (GitHub Pages: /heatwise/)',
    async run(t) {
      const server = t.env.subpathServer;
      const page = await t.open({ state: null, hash: '#/welcome', base: server.url, sw: true });
      await page.click('#onb-start');
      await page.fill('.place-search__input', 'Alice');
      await page.click('.place-option >> nth=0');
      await page.waitForSelector('#onb-finish');
      await page.click('#onb-finish');
      await t.ready(page);
      for (const route of ['week', 'plan', 'people', 'learn/method', 'settings', 'replay']) {
        await page.evaluate((r) => { location.hash = `#/${r}`; }, route);
        await page.waitForSelector(`.view--${route.split('/')[0]}`);
      }
      await page.evaluate(() => window.__heatwise.actions.startReplay('delhi-2024'));
      t.check('replay data loads from the sub-path', (await getSession(page)).place === 'New Delhi');
      await page.evaluate(() => window.__heatwise.actions.exitReplay());
      const sw = await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.ready;
        const names = await caches.keys();
        const cache = await caches.open(names.find((n) => n.startsWith('heatwise-')));
        const paths = (await cache.keys()).map((r) => new URL(r.url).pathname);
        return { scope: reg.scope, count: paths.length, outside: paths.filter((p) => !p.startsWith('/heatwise/')) };
      });
      t.check('the service worker is scoped to /heatwise/ and precached everything there',
        sw.scope === `${server.origin}/heatwise/` && sw.count === precacheList().length && sw.outside.length === 0, JSON.stringify(sw));
      const manifest = await page.evaluate(async () => {
        const link = document.querySelector('link[rel="manifest"]').href;
        const json = await (await fetch(link)).json();
        return { start: new URL(json.start_url, link).href, scope: new URL(json.scope, link).href, icon: new URL(json.icons[0].src, link).href };
      });
      t.check('the manifest start_url, scope and icons resolve inside /heatwise/', [manifest.start, manifest.scope, manifest.icon]
        .every((u) => u.startsWith(`${server.origin}/heatwise/`)), JSON.stringify(manifest));
      const outside = page.appResponses.filter((r) => !r.path.startsWith('/heatwise/'));
      const failed = page.appResponses.filter((r) => r.status >= 400);
      t.check(`all ${page.appResponses.length} app requests stayed inside /heatwise/ (no root-absolute URLs)`, page.appResponses.length > 40
        && outside.length === 0, outside.slice(0, 5).map((r) => r.path).join(' '));
      t.check('no file failed to load', failed.length === 0, failed.slice(0, 5).map((r) => `${r.status} ${r.path}`).join(' '));
    },
  },
];

/* ================================================================================================
 * Main
 * ============================================================================================== */

/** Can we reach the real APIs? (Used to skip the live smoke test.) */
async function apisReachable() {
  // Some networks answer slowly over IPv4 and not at all over IPv6; give each address more than
  // Node's default 250 ms before trying the next (browsers are not affected).
  net.setDefaultAutoSelectFamilyAttemptTimeout?.(2500);
  const probes = [
    'https://api.open-meteo.com/v1/forecast?latitude=51.5&longitude=-0.13&hourly=temperature_2m&forecast_days=1',
    'https://geocoding-api.open-meteo.com/v1/search?name=London&count=1',
    'https://air-quality-api.open-meteo.com/v1/air-quality?latitude=51.5&longitude=-0.13&hourly=us_aqi&forecast_days=1',
  ];
  try {
    await Promise.all(probes.map(async (url) => {
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`${new URL(url).hostname} answered ${res.status}`);
    }));
    return { online: true, offlineReason: '' };
  } catch (err) {
    return { online: false, offlineReason: `real APIs unreachable (${err.cause?.code ?? err.message})` };
  }
}

async function main() {
  if (flag('list')) {
    for (const s of SCENARIOS) console.log(`${s.id.padEnd(12)} ${s.title}`);
    return 0;
  }
  const only = flagValue('only')?.split(',').filter(Boolean) ?? null;
  const skip = flagValue('skip')?.split(',').filter(Boolean) ?? [];
  const sizeFilter = flagValue('size');
  const unknown = [...(only ?? []), ...skip].filter((id) => !SCENARIOS.some((s) => s.id === id));
  if (unknown.length) {
    console.error(`Unknown scenario(s): ${unknown.join(', ')}. Use --list to see them.`);
    return 2;
  }
  if (sizeFilter && !SIZES[sizeFilter]) {
    console.error(`Unknown size "${sizeFilter}". Use --size=phone or --size=laptop.`);
    return 2;
  }
  const chosen = SCENARIOS.filter((s) => (!only || only.includes(s.id)) && !skip.includes(s.id));

  // --port=NNNN (or E2E_PORT) lets several runs happen side by side; otherwise 8110, then 8160.
  const requestedPort = Number(flagValue('port') ?? process.env.E2E_PORT ?? 0);
  const port = requestedPort > 0 ? requestedPort : (await portFree(8110)) ? 8110 : 8160;
  const env = { server: null, subpathServer: null, ...(chosen.some((s) => s.id === 'live') ? await apisReachable() : { online: false, offlineReason: 'not run' }) };
  let browser = null;
  const started = Date.now();
  try {
    env.server = await startServer(port);
    browser = await chromium.launch({ channel: process.env.E2E_CHANNEL || 'msedge', headless: !flag('headed') });
    console.log(paint(1, `HeatWise e2e · ${browser.version()} · ${env.server.url}`));
    for (const scenario of chosen) {
      if (scenario.id === 'subpath') {
        // Same port, now hosted like a GitHub Pages project site.
        await env.server.stop();
        env.server = null;
        env.subpathServer = await startServer(port, 'heatwise');
      }
      const sizes = (scenario.sizes ?? ['phone', 'laptop']).filter((s) => !sizeFilter || s === sizeFilter);
      for (const size of sizes) await runScenario(browser, scenario, size, env);
    }
  } catch (err) {
    results.push({ scenario: 'setup', size: '-', name: 'test setup', status: 'fail', detail: err.message });
    console.error(paint(31, `Setup failed: ${err.message}`));
    if (/Executable doesn't exist|channel/i.test(err.message)) console.error('Is Microsoft Edge installed? Set E2E_CHANNEL=chrome to use Chrome.');
  } finally {
    await browser?.close().catch(() => {});
    await env.server?.stop();
    await env.subpathServer?.stop();
  }

  // Summary
  const count = (status) => results.filter((r) => r.status === status).length;
  const failures = results.filter((r) => r.status === 'fail');
  console.log(paint(1, '\nSummary'));
  const byScenario = new Map();
  for (const r of results) {
    const key = `${r.scenario} @ ${r.size}`;
    const entry = byScenario.get(key) ?? { pass: 0, fail: 0, skip: 0, warn: 0 };
    entry[r.status] += 1;
    byScenario.set(key, entry);
  }
  for (const [key, e] of byScenario) {
    const status = e.fail ? MARK.fail : e.pass ? MARK.pass : MARK.skip;
    console.log(`  ${status} ${key.padEnd(20)} ${e.pass} passed${e.fail ? `, ${e.fail} failed` : ''}${e.skip ? `, ${e.skip} skipped` : ''}${e.warn ? `, ${e.warn} warnings` : ''}`);
  }
  if (failures.length) {
    console.log(paint(31, '\nFailures'));
    for (const f of failures) console.log(`  ${f.scenario} @ ${f.size}: ${f.name}${f.detail ? ` — ${f.detail}` : ''}`);
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`\n${failures.length ? MARK.fail : MARK.pass} ${count('pass')} passed, ${count('fail')} failed, ${count('skip')} skipped, ${count('warn')} warnings in ${seconds}s`);
  return failures.length ? 1 : 0;
}

process.exitCode = await main();
