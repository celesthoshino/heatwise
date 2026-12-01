#!/usr/bin/env node
/**
 * HeatWise screenshots for the README, Devpost and social previews (headless Microsoft Edge).
 *
 *   npm run screenshots
 *   node tools/demo-video/screenshots.mjs [--port=8141] [--only=today-desktop,og] [--city="Accra,GH"]
 *
 * Writes (light theme):
 *   docs/screenshots/today-desktop.png   Today at the peak of the Pacific Northwest heat dome replay (bundled data),
 *                                        1366×900 @1.5, profile 75+ · no A/C · heart condition · lives alone
 *   docs/screenshots/today-mobile.png    Today with live data for the hottest city right now, 390×844 @3
 *   docs/screenshots/plan-desktop.png    Plan: safest time for a walk (1366×900 @1.5)
 *   docs/screenshots/people-desktop.png  People: two people with their own risk today
 *   docs/screenshots/learn-desktop.png   Learn: the symptom checker's emergency result
 *   docs/screenshots/replay-desktop.png  Heatwave replay gallery
 *   docs/screenshots/week-desktop.png    7 days, with the heatwave marked
 *   docs/screenshots/devpost-cover.png   1500×1000 cover: desktop + phone screenshots, name and tagline
 *   assets/og-image.png                  1200×630 social card
 *
 * Data: today-mobile uses the live Open-Meteo APIs (the city is chosen like the demo video: hottest current feels-like
 * among hot cities whose local time is 10:00–17:00). The other desktop views use the recorded Open-Meteo responses in
 * tests/fixtures (Alice Springs, clock pinned as in the end-to-end tests), so they are the same on every run.
 */
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import {
  ROOT, flags, sleep, startServer, chooseHotCity, placeFor, savedState, seedState, watchConsole, SENIOR_PROFILE,
} from './common.mjs';

const args = flags();
const PORT = Number(args.port ?? 8141);
const ONLY = typeof args.only === 'string' ? new Set(args.only.split(',').map((s) => s.trim())) : null;
const want = (name) => !ONLY || ONLY.has(name);
const SHOTS = path.join(ROOT, 'docs', 'screenshots');
const OG = path.join(ROOT, 'assets', 'og-image.png');
const log = (...a) => console.log('[shots]', ...a);

/* ---------------------------------------------------------------- fixtures (see tests/fixtures/README.md) */

const NOW_MILD = 1796103000000; // 2026-12-01 15:00 Alice Springs (first forecast day)
const NOW_HOT = 1796621400000; // 2026-12-07 15:00, the hottest forecast day
const fixture = (name) => readFileSync(path.join(ROOT, 'tests', 'fixtures', name), 'utf8');
const FIXTURES = {
  'api.open-meteo.com': fixture('forecast.json'),
  'air-quality-api.open-meteo.com': fixture('air.json'),
  'geocoding-api.open-meteo.com': fixture('geocode.json'),
  'archive-api.open-meteo.com': fixture('archive-daily.json'),
  'api.bigdatacloud.net': JSON.stringify({ city: 'Alice Springs', principalSubdivision: 'Northern Territory', countryName: 'Australia', countryCode: 'AU' }),
};
const ALICE = {
  id: '-23.70,133.88', name: 'Alice Springs', admin1: 'Northern Territory', country: 'Australia', countryCode: 'AU',
  latitude: -23.7, longitude: 133.88, timezone: 'Australia/Darwin', source: 'search',
};
const PEOPLE = [
  { id: 'p_mary', name: 'Mary Collins', relation: 'neighbour', phone: '', notes: 'Spare key with Jo at number 14.', ageGroup: 'senior',
    livesAlone: true, homeCooling: 'none', hasCondition: true, checkTimes: ['10:00', '16:00'], checkins: [] },
  { id: 'p_dad', name: 'Dad', relation: 'family', phone: '', notes: '', ageGroup: 'older',
    livesAlone: false, homeCooling: 'ac', hasCondition: false, checkTimes: ['09:00', '18:00'], checkins: [] },
];
const COOL_PLACES = [
  { id: 'cool_lib', name: 'Alice Springs Public Library', address: 'Gregory Terrace', hours: 'Mon–Fri 10 am–6 pm', notes: 'Free, quiet and air-conditioned.' },
];
/** 65–74 with a fan: safe walking times exist on a mild day (the same profile as the Plan end-to-end test). */
const OLDER_FAN = { ...SENIOR_PROFILE, ageGroup: 'older', conditions: [], homeCooling: 'fan', livesAlone: false };

const problems = [];

/* ---------------------------------------------------------------- browser helpers */

async function openPage(browser, app, { width = 1366, height = 900, dsf = 1.5, state, now = null, hash = '#/today', fixtures = true }) {
  const context = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: dsf, colorScheme: 'light', locale: 'en-US', serviceWorkers: 'block',
    isMobile: width < 600, hasTouch: width < 600,
  });
  if (state) await seedState(context, state);
  if (fixtures) {
    await context.route(/^https:\/\/([a-z-]+\.open-meteo\.com|api\.bigdatacloud\.net)\//, (route) => {
      const host = new URL(route.request().url()).hostname;
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: FIXTURES[host] ?? '{}' });
    });
  }
  const page = await context.newPage();
  watchConsole(page, problems, `[${hash}] `);
  if (now != null) await page.clock.setFixedTime(now);
  await page.goto(`${app}${hash}`);
  await page.waitForFunction(() => window.__heatwise, null, { timeout: 20000 });
  await page.evaluate(() => window.__heatwise.ready);
  return { context, page };
}

/** Let the page settle, drop focus rings and scroll to `y` (or an element), then screenshot the viewport. */
async function shoot(page, file, { scrollTo = 0, block = 'start', offset = 0 } = {}) {
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(({ scrollTo, block, offset }) => {
    document.activeElement?.blur?.();
    if (typeof scrollTo === 'string') {
      const el = document.querySelector(scrollTo);
      if (el) {
        const r = el.getBoundingClientRect();
        const header = document.getElementById('app-header')?.getBoundingClientRect().height ?? 0;
        const y = block === 'center' ? r.top + window.scrollY - (window.innerHeight - r.height) / 2 : r.top + window.scrollY - header - 16;
        window.scrollTo({ top: Math.max(0, y + offset), behavior: 'instant' });
      }
    } else window.scrollTo({ top: scrollTo, behavior: 'instant' });
  }, { scrollTo, block, offset });
  await sleep(700);
  await page.mouse.move(1, 1);
  await page.screenshot({ path: file, animations: 'disabled', caret: 'hide' });
  log(`wrote ${path.relative(ROOT, file)}`);
}

const ready = (page, view = 'today', timeout = 30000) => page.waitForSelector(`.view--${view}[data-state="ready"]`, { timeout });

/* ---------------------------------------------------------------- the shots */

const SHOTS_LIST = {
  /** Today at the peak of the PNW heat dome replay. */
  async 'today-desktop'(browser, app) {
    const { context, page } = await openPage(browser, app, { state: savedState({ places: [ALICE] }), now: NOW_MILD });
    await ready(page);
    await page.evaluate(async () => {
      await window.__heatwise.actions.startReplay('pnw-2021');
      window.__heatwise.actions.setReplayIndex(window.__heatwise.getSession().bundle.replay.peakIndex);
    });
    await ready(page);
    await page.waitForFunction(() => window.__heatwise.getSession().risk?.hours?.[window.__heatwise.getSession().nowIndex]?.level === 4);
    await sleep(800);
    await shoot(page, path.join(SHOTS, 'today-desktop.png'));
    const hero = await page.locator('[data-key="hero"]').screenshot({ animations: 'disabled' });
    await context.close();
    return { hero };
  },

  /** Today on a phone with live data for the hottest city right now. */
  async 'today-mobile'(browser, app) {
    const city = await chooseHotCity({ force: typeof args.city === 'string' ? args.city : null, log: (s) => console.log(s) });
    log(`live city: ${city.name}, ${city.country} (feels like ${city.feelsLike.toFixed(1)} °C at ${city.localTime})`);
    const { context, page } = await openPage(browser, app, {
      width: 390, height: 844, dsf: 3, fixtures: false, state: savedState({ places: [placeFor(city)] }),
    });
    await ready(page, 'today', 45000);
    await sleep(800);
    await shoot(page, path.join(SHOTS, 'today-mobile.png'));
    await context.close();
    return { city };
  },

  async 'plan-desktop'(browser, app) {
    const { context, page } = await openPage(browser, app, {
      state: savedState({ places: [ALICE], profile: OLDER_FAN, coolPlaces: COOL_PLACES }), now: NOW_MILD,
      hash: '#/plan?activity=walk&duration=60&range=3days',
    });
    await page.waitForSelector('#plan-results h2', { timeout: 20000 });
    await sleep(1000);
    await shoot(page, path.join(SHOTS, 'plan-desktop.png'), { scrollTo: '#plan-results' });
    await context.close();
  },

  async 'people-desktop'(browser, app) {
    const { context, page } = await openPage(browser, app, {
      state: savedState({ places: [ALICE], people: PEOPLE, coolPlaces: COOL_PLACES }), now: NOW_HOT, hash: '#/people',
    });
    await page.waitForSelector('[data-person] .risk-badge', { timeout: 20000 });
    await sleep(800);
    await shoot(page, path.join(SHOTS, 'people-desktop.png'), { scrollTo: '#people-list-title' });
    await context.close();
  },

  async 'learn-desktop'(browser, app) {
    const { context, page } = await openPage(browser, app, { state: savedState({ places: [ALICE] }), now: NOW_HOT, hash: '#/learn/symptoms' });
    await page.waitForSelector('#learn-checker-yes', { timeout: 20000 });
    await page.click('#learn-checker-yes');
    await page.waitForSelector('[data-result="emergency"]');
    await sleep(500);
    await shoot(page, path.join(SHOTS, 'learn-desktop.png'), { scrollTo: 'div[role="group"]:has(#learn-checker-title)', offset: -70 });
    await context.close();
  },

  async 'replay-desktop'(browser, app) {
    const { context, page } = await openPage(browser, app, { state: savedState({ places: [ALICE] }), now: NOW_HOT, hash: '#/replay' });
    await page.waitForSelector('[data-replay-start="pnw-2021"]', { timeout: 20000 });
    await sleep(1000);
    await shoot(page, path.join(SHOTS, 'replay-desktop.png'));
    await context.close();
  },

  async 'week-desktop'(browser, app) {
    const { context, page } = await openPage(browser, app, { state: savedState({ places: [ALICE] }), now: NOW_MILD, hash: '#/week' });
    await ready(page, 'week');
    await page.waitForFunction(() => Boolean(window.__heatwise.getSession().bundle?.normals), null, { timeout: 15000 }).catch(() => {});
    await sleep(1000);
    await shoot(page, path.join(SHOTS, 'week-desktop.png'));
    await context.close();
  },
};

/* ---------------------------------------------------------------- compositions (HTML rendered in Edge) */

const dataUrl = async (file, type = 'image/png') => `data:${type};base64,${(await fs.readFile(file)).toString('base64')}`;

const BASE_CSS = `
  * { box-sizing: border-box; margin: 0; }
  body { overflow: hidden; color: #fff; font-family: "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif;
    background: radial-gradient(70% 90% at 92% 0%, rgba(255,196,92,.36) 0%, rgba(255,196,92,0) 60%),
      radial-gradient(60% 80% at 0% 100%, rgba(0,16,20,.55) 0%, rgba(0,16,20,0) 70%),
      linear-gradient(150deg, #138593 0%, #0B6E79 45%, #06454d 100%); }
  .rings { position: absolute; inset: 0; width: 100%; height: 100%; }
  .rings circle { fill: none; stroke: #fff; }
  .kicker { display: inline-flex; align-items: center; gap: 10px; padding: 8px 17px 9px 13px; border-radius: 999px;
    background: rgba(255,255,255,.14); box-shadow: inset 0 0 0 1px rgba(255,255,255,.26);
    font: 700 16px/1 "Segoe UI Variable Text", "Segoe UI", sans-serif; letter-spacing: .16em; text-transform: uppercase; }
  .kicker i { width: 9px; height: 9px; border-radius: 50%; background: #F08C00; box-shadow: 0 0 0 4px rgba(240,140,0,.3); }
  .brand { display: flex; align-items: center; gap: 20px; }
  .brand img { border-radius: 24%; box-shadow: 0 12px 30px rgba(0,0,0,.28); }
  h1 { font-weight: 700; letter-spacing: -.035em; line-height: 1; text-shadow: 0 4px 30px rgba(0,0,0,.2); }
  .bar { width: 84px; height: 6px; border-radius: 3px; background: #F08C00; }
  .tag { font-weight: 600; letter-spacing: -.01em; line-height: 1.18; }
  .tag b { color: #FFC872; font-weight: 700; }
  .chips { display: flex; gap: 10px; flex-wrap: wrap; }
  .chips span { padding: 8px 15px; border-radius: 999px; background: rgba(0,0,0,.22); box-shadow: inset 0 0 0 1px rgba(255,255,255,.18);
    font: 600 17px/1 "Segoe UI Variable Text", "Segoe UI", sans-serif; color: rgba(255,255,255,.92); }
  .laptop { position: absolute; border-radius: 16px; overflow: hidden; background: #fff;
    box-shadow: 0 40px 90px rgba(0,20,25,.5), 0 0 0 1px rgba(255,255,255,.25); }
  .laptop .bar-top { height: 30px; background: #e9eef0; display: flex; align-items: center; gap: 7px; padding: 0 13px; }
  .laptop .bar-top i { width: 11px; height: 11px; border-radius: 50%; background: #c9d2d6; }
  .laptop img { display: block; width: 100%; }
  .phone { position: absolute; border-radius: 46px; padding: 12px; background: #0e1417;
    box-shadow: 0 40px 80px rgba(0,20,25,.55), 0 0 0 2px rgba(255,255,255,.18); }
  .phone img { display: block; width: 100%; border-radius: 35px; }
`;
const rings = (w, h, cx, cy) => `<svg class="rings" viewBox="0 0 ${w} ${h}" aria-hidden="true">${[0.2, 0.31, 0.44, 0.6, 0.79]
  .map((f, i) => `<circle cx="${cx}" cy="${cy}" r="${(w * f).toFixed(0)}" stroke-width="1.4" stroke-opacity="${[0.2, 0.15, 0.11, 0.08, 0.055][i]}"/>`).join('')}</svg>`;

async function renderHtml(browser, html, { width, height, file }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode().catch(() => {}))));
    await page.screenshot({ path: file });
    log(`wrote ${path.relative(ROOT, file)}`);
  } finally {
    await context.close();
  }
}

async function devpostCover(browser) {
  const icon = await dataUrl(path.join(ROOT, 'assets', 'icons', 'icon.svg'), 'image/svg+xml');
  const desktop = await dataUrl(path.join(SHOTS, 'today-desktop.png'));
  const phone = await dataUrl(path.join(SHOTS, 'today-mobile.png'));
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}
    body { width: 1500px; height: 1000px; }
    .head { position: absolute; left: 80px; top: 70px; right: 80px; display: flex; align-items: flex-end; justify-content: space-between; gap: 40px; }
    .brand img { width: 92px; height: 92px; }
    h1 { font-size: 100px; }
    .tagline { display: grid; gap: 18px; justify-items: end; text-align: right; padding-bottom: 6px; }
    .tag { font-size: 36px; }
    .laptop { left: 80px; top: 262px; width: 1000px; }
    .phone { left: 1100px; top: 236px; width: 322px; }
  </style></head><body>
    ${rings(1500, 1000, 1380, -60)}
    <div class="head">
      <div style="display:grid; gap:24px">
        <span class="kicker" style="justify-self:start"><i></i>Code for Change 2026</span>
        <div class="brand"><img src="${icon}" alt=""><h1>HeatWise</h1></div>
      </div>
      <div class="tagline">
        <p class="tag">Personal <b>heat &amp; air</b> safety,<br>hour by hour</p>
        <div class="chips"><span>Free</span><span>Private</span><span>Works offline</span><span>Any city</span></div>
      </div>
    </div>
    <div class="laptop"><div class="bar-top"><i></i><i></i><i></i></div><img src="${desktop}" alt=""></div>
    <div class="phone"><img src="${phone}" alt=""></div>
  </body></html>`;
  await renderHtml(browser, html, { width: 1500, height: 1000, file: path.join(SHOTS, 'devpost-cover.png') });
}

async function ogImage(browser, heroPng) {
  const icon = await dataUrl(path.join(ROOT, 'assets', 'icons', 'icon.svg'), 'image/svg+xml');
  const hero = heroPng ? `data:image/png;base64,${heroPng.toString('base64')}` : await dataUrl(path.join(SHOTS, 'today-desktop.png'));
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}
    body { width: 1200px; height: 630px; }
    .left { position: absolute; left: 70px; top: 0; bottom: 0; width: 560px; display: flex; flex-direction: column; justify-content: center; gap: 0; }
    .brand { margin-top: 26px; }
    .brand img { width: 88px; height: 88px; }
    h1 { font-size: 96px; }
    .bar { margin: 28px 0 22px; }
    .tag { font-size: 36px; }
    .chips { margin-top: 26px; }
    .card { position: absolute; right: 56px; top: 50%; width: 470px; transform: translateY(-50%) rotate(2deg); border-radius: 26px; overflow: hidden;
      box-shadow: 0 36px 70px rgba(0,20,25,.45), 0 0 0 7px rgba(255,255,255,.16); background: #fff; }
    .card img { display: block; width: 100%; }
  </style></head><body>
    ${rings(1200, 630, 1080, -40)}
    <div class="left">
      <span class="kicker" style="align-self:flex-start"><i></i>Heat &amp; air safety</span>
      <div class="brand"><img src="${icon}" alt=""><h1>HeatWise</h1></div>
      <div class="bar"></div>
      <p class="tag">Know when heat is dangerous<br><b>for you</b>, hour by hour</p>
      <div class="chips"><span>Free</span><span>Private</span><span>Works offline</span><span>Any city</span></div>
    </div>
    <div class="card"><img src="${hero}" alt=""></div>
  </body></html>`;
  await renderHtml(browser, html, { width: 1200, height: 630, file: OG });
}

/* ---------------------------------------------------------------- main */

async function main() {
  await fs.mkdir(SHOTS, { recursive: true });
  const server = await startServer(PORT);
  const app = `${server.url}?nosw`;
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const out = {};
  try {
    for (const [name, fn] of Object.entries(SHOTS_LIST)) {
      if (!want(name)) continue;
      Object.assign(out, await fn(browser, app) ?? {});
    }
    if (want('devpost-cover')) await devpostCover(browser);
    if (want('og')) {
      let hero = out.hero;
      if (!hero) hero = (await SHOTS_LIST['today-desktop'](browser, app)).hero;
      await ogImage(browser, hero);
    }
  } finally {
    await browser.close();
    await server.stop();
  }
  if (out.city) log(`today-mobile city: ${out.city.name}, ${out.city.country}`);
  if (problems.length) log(`console problems:\n  ${problems.slice(0, 12).join('\n  ')}`);
  else log('no console errors or warnings');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
