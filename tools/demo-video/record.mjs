#!/usr/bin/env node
/**
 * HeatWise demo video: records the captioned product demo (about 2:10) with headless Microsoft Edge.
 *
 *   npm run demo
 *   node tools/demo-video/record.mjs [--port=8140] [--city="Accra,GH"] [--check-frames=<dir>] [--keep-frames] [--verbose]
 *
 * Writes demo-video/out/heatwise-demo.mp4 (1920×1080, 30 fps, H.264), heatwise-demo.srt and thumbnail.png (1280×720).
 *
 * How it works
 *  1. Picks the live city: the hottest current feels-like (Open-Meteo) among a list of hot cities whose local time is
 *     10:00–17:00 (--city skips the contest).
 *  2. Starts tools/serve.mjs on port 8140 and opens the app in headless Edge at 1280×720, device scale 1.5.
 *  3. Rehearsal (not recorded): walks through every view once with the same live city, so view modules, fonts,
 *     raster caches, the replay data and the Open-Meteo responses are all warm. The responses are kept in a
 *     pass-through cache (live data fetched seconds earlier), so the take never waits on the network.
 *  4. Clears all storage, reloads on Welcome and records the storyboard with tools/demo-video/recorder.mjs:
 *     title → problem → onboarding (live city) → Today → timeline → Plan → heatwave replay → People → Learn → closing.
 *  5. Verifies the MP4 with ffprobe and renders the thumbnail (an HTML composition with the Today hero) in Edge.
 *
 * Needs `npm install` (playwright-core), Microsoft Edge, ffmpeg/ffprobe on PATH and internet access (live data).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRecorder, probeVideo } from './recorder.mjs';
import {
  ROOT, flags, sleep, startServer, chooseHotCity, liveApiCache, watchConsole,
} from './common.mjs';

const args = flags();
const PORT = Number(args.port ?? 8140);
const VERBOSE = Boolean(args.verbose);
const OUT = path.join(ROOT, 'demo-video', 'out');
const MP4 = path.join(OUT, 'heatwise-demo.mp4');
const SRT = path.join(OUT, 'heatwise-demo.srt');
const THUMB = path.join(OUT, 'thumbnail.png');
const CHECK_DIR = typeof args['check-frames'] === 'string' ? path.resolve(args['check-frames']) : null;

const log = (...a) => console.log('[demo]', ...a);
const wallStart = Date.now();

/* ================================================================================================
 * Selectors (ids, data attributes and roles first: CSS class names may change)
 * ============================================================================================== */

const S = {
  nav: (route) => `#app-nav a[data-route="${route}"]`,
  start: '#onb-start',
  finish: '#onb-finish',
  age: (v) => `label:has(#onb-age-${v})`,
  cooling: (v) => `label:has(#onb-cool-${v})`,
  profileSwitch: (field) => `#onb-${field}`,
  preview: 'section:has(#onb-preview-title)',
  hero: '[data-key="hero"]',
  heroMain: '[data-key="hero"] .today-hero__main',
  why: '#today-why',
  whySummary: '#today-why-summary',
  whyTable: '#today-why table',
  actions: 'section:has(#today-actions-title)',
  actionItems: 'section:has(#today-actions-title) li:has(input[type="checkbox"])',
  firstCheck: 'section:has(#today-actions-title) input[type="checkbox"]',
  timelineCard: 'section:has(#today-timeline-title)',
  metric: (m) => `#today-metric-${m}`,
  todayPlot: '#today-timeline [role="slider"]',
  heatwave: '[data-key="heatwave"]',
  climateTile: '[data-key="tile-climate"]',
  planActivity: (v) => `label:has(input[name="plan-activity"][value="${v}"])`,
  planDuration: (v) => `label:has(input[name="plan-duration"][value="${v}"])`,
  planResults: '#plan-results',
  planLeast: '#plan-least > summary',
  planChart: 'section:has(#plan-chart-title)',
  planBands: '#plan-timeline .tl__hl-band',
  replayStart: (id) => `[data-replay-start="${id}"]`,
  rbPlay: '#replay-bar-play',
  rbSpeed: (v) => `label:has(input[name="replay-bar-speed"][value="${v}"])`,
  rbPeak: '#replay-bar-peak',
  rbExit: '#replay-bar-exit',
  personAdd: '#person-add',
  personName: '#person-name',
  personAge: '#person-age',
  personCooling: (v) => `dialog label:has(input[name="homeCooling"][value="${v}"])`,
  personAlone: 'dialog input[name="livesAlone"]',
  personSave: 'dialog [data-modal-action="save"]',
  personCard: '[data-person]',
  message: '[data-action="message"]',
  messageText: '#message-text',
  modalClose: 'dialog[open] [data-modal-close]',
  checkerCard: 'div[role="group"]:has(#learn-checker-title)',
  checkerYes: '#learn-checker-yes',
  checkerStage: '#learn-checker-stage',
};

/* ================================================================================================
 * Page helpers
 * ============================================================================================== */

async function appReady(page) {
  await page.waitForFunction(() => window.__heatwise, null, { timeout: 20000 });
  await page.evaluate(() => window.__heatwise.ready);
  await page.evaluate(() => document.fonts.ready);
}
const waitHash = (page, prefix, timeout = 15000) => page.waitForFunction((p) => location.hash.startsWith(p), prefix, { timeout });
const todayReady = (page, timeout = 30000) => page.waitForSelector('.view--today[data-state="ready"]', { timeout });
const levelNow = (page) => page.evaluate(() => {
  const s = window.__heatwise.getSession();
  return s.risk?.hours?.[s.nowIndex]?.level ?? null;
});

/** The search box on the "Where are you?" step. */
const searchBox = (page) => page.getByRole('searchbox').first();
/** The search result for the chosen city (matched by name and country, e.g. "Lagos, Nigeria"). */
function placeOption(page, city) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return page.locator('button.place-option, [role="listbox"] button, ul button')
    .filter({ hasText: new RegExp(esc(city.name), 'i') })
    .filter({ hasText: new RegExp(esc(city.country), 'i') })
    .first();
}

/** Viewport rectangle around all elements matching `selector` (first `max`), or null. */
async function unionRect(page, selector, { max = 99, pad = 0 } = {}) {
  return page.evaluate(({ selector, max, pad }) => {
    const els = [...document.querySelectorAll(selector)].filter((e) => e.getClientRects().length).slice(0, max);
    if (!els.length) return null;
    const rs = els.map((e) => e.getBoundingClientRect());
    const x = Math.min(...rs.map((r) => r.left)) - pad;
    const y = Math.min(...rs.map((r) => r.top)) - pad;
    const right = Math.max(...rs.map((r) => r.right)) + pad;
    const bottom = Math.max(...rs.map((r) => r.bottom)) + pad;
    return { x, y, width: right - x, height: bottom - y };
  }, { selector, max, pad });
}

/** Text of the first element matching `selector` (whitespace collapsed), or ''. */
const textOf = (page, selector) => page.evaluate((s) => (document.querySelector(s)?.innerText ?? '').replace(/\s+/g, ' ').trim(), selector);

/* ================================================================================================
 * Rehearsal: visit every view once (not recorded)
 * ============================================================================================== */

async function rehearse(page, app, city) {
  const t0 = Date.now();
  await page.goto(`${app}#/welcome`);
  await appReady(page);
  await page.click(S.start);
  const search = searchBox(page);
  await search.waitFor({ timeout: 15000 });
  await search.click();
  await page.keyboard.type(city.query, { delay: 70 });
  await placeOption(page, city).waitFor({ timeout: 30000 });
  await sleep(300);
  await placeOption(page, city).click();
  await waitHash(page, '#/welcome/profile');
  await page.click(S.age('senior'));
  await page.click(S.cooling('none'));
  await page.click(S.profileSwitch('hasCondition'));
  await page.click(S.profileSwitch('livesAlone'));
  await page.click(S.finish);
  await todayReady(page, 45000);
  // climate normals (archive API) arrive in the background; wait so the response is cached for the take
  await page.waitForFunction(() => Boolean(window.__heatwise.getSession().bundle?.normals), null, { timeout: 45000 }).catch(() => log('note: climate normals did not arrive in the rehearsal'));
  await sleep(600);
  await page.click(S.whySummary);
  await sleep(300);
  await page.click(S.whySummary);
  for (const m of ['air', 'uv', 'heat']) { await page.click(S.metric(m)); await sleep(250); }
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(400);
  const heroPng = await page.locator(S.hero).screenshot({ animations: 'disabled' }).catch(() => null);
  const todayFacts = await page.evaluate(() => {
    const s = window.__heatwise.getSession();
    const r = s.risk?.hours?.[s.nowIndex];
    return { level: r?.level ?? null, feels: r?.feelsLike ?? null, headline: document.querySelector('#today-title')?.innerText.trim() ?? '' };
  });

  await page.click(S.nav('plan'));
  await page.waitForSelector(S.planResults, { timeout: 20000 });
  await page.click(S.planActivity('run'));
  await page.click(S.planDuration('60'));
  await sleep(500);
  await page.click(S.planActivity('walk'));
  await sleep(300);

  await page.click(S.nav('replay'));
  await page.waitForSelector(S.replayStart('pnw-2021'), { timeout: 15000 });
  await page.click(S.replayStart('pnw-2021'));
  await page.waitForSelector(S.rbPlay, { timeout: 20000 });
  await todayReady(page);
  await page.click(S.rbSpeed('4'));
  await page.click(S.rbPlay);
  await sleep(1200);
  await page.click(S.rbPlay);
  await page.click(S.rbPeak);
  await sleep(800);
  const replayFacts = await page.evaluate(() => {
    const tile = document.querySelector('[data-key="tile-climate"]');
    const text = (tile?.innerText ?? '').replace(/\s+/g, ' ');
    const high = /high of\s+([\d.,]+\s*°\s*[FC])/i.exec(text)?.[1]?.replace(/\s+/g, '') ?? null;
    const years = /in\s+(\d{4})\s*[–-]\s*(\d{4})/.exec(text);
    return { tile: text, high, years: years ? Number(years[2]) - Number(years[1]) + 1 : null, record: /\b(hottest|warmest) in\b/i.test(text) };
  });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.click(S.rbExit);
  await waitHash(page, '#/replay');

  await page.click(S.nav('people'));
  await page.waitForSelector(S.personAdd, { timeout: 15000 });
  await page.click(S.personAdd);
  await page.waitForSelector('dialog[open] #person-name');
  await sleep(300);
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { state: 'detached' }).catch(() => {});

  await page.click(S.nav('learn'));
  await page.waitForSelector(S.checkerYes, { timeout: 15000 });
  await page.click(S.checkerYes);
  await page.waitForSelector('[data-result="emergency"]', { timeout: 5000 });
  await page.click('#learn-checker-restart');
  await sleep(300);
  log(`rehearsal done in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  return { heroPng, todayFacts, replayFacts };
}

/** Forget everything (storage of all kinds), then open Welcome as a brand-new visitor. */
async function freshStart(page, app) {
  await page.evaluate(async () => {
    try { localStorage.clear(); sessionStorage.clear(); } catch { /* blocked */ }
    try { if (indexedDB.databases) for (const db of await indexedDB.databases()) indexedDB.deleteDatabase(db.name); } catch { /* none */ }
    try { if (self.caches) for (const key of await caches.keys()) await caches.delete(key); } catch { /* none */ }
  });
  await page.goto('about:blank');
  await page.goto(`${app}#/welcome`);
  await appReady(page);
  await page.waitForSelector(S.start, { timeout: 15000 });
  const fresh = await page.evaluate(() => !window.__heatwise.getState().onboarded && window.__heatwise.getState().places.length === 0);
  if (!fresh) throw new Error('storage was not cleared: the app is not in its first-visit state');
  await sleep(1200);
}

/** A plain dark layer under the title cards, so card-to-card fades dip to dark instead of flashing the app. */
async function curtain(page, on) {
  await page.evaluate((show) => {
    let el = document.getElementById('demo-curtain');
    if (show && !el) {
      el = document.createElement('div');
      el.id = 'demo-curtain';
      el.setAttribute('aria-hidden', 'true');
      el.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:#0b1518;pointer-events:none;';
      document.documentElement.appendChild(el);
    } else if (!show && el) el.remove();
  }, on);
}

/* ================================================================================================
 * The take
 * ============================================================================================== */

async function take(rec, city, facts) {
  const { page } = rec;
  /** Wait for `promise`; if it takes longer than `grace` ms, cut the wait out of the video. */
  async function settle(promise, grace = 1500, what = 'the app') {
    let done = false;
    const p = Promise.resolve(promise).then((v) => { done = true; return v; });
    await Promise.race([p, sleep(grace)]);
    if (done) return p;
    log(`waiting for ${what}: pausing the recording`);
    rec.pause();
    try { return await p; } finally { await rec.resume(); }
  }
  /** Scroll `target` into the band between the sticky header and the caption, if it is not there already. */
  async function intoView(target, { top = 84, bottom = 570, offset = -40 } = {}) {
    const loc = typeof target === 'string' ? page.locator(target).first() : target;
    const b = await loc.boundingBox().catch(() => null);
    if (b && (b.y < top || b.y + b.height > bottom)) await rec.scrollTo(loc, { block: 'center', offset, duration: 800 });
  }
  /** intoView + click. */
  async function clickInView(target, o = {}) {
    await intoView(target);
    return rec.click(target, o);
  }
  /** Highlight the union of several elements (static rectangle; nothing may scroll meanwhile). */
  async function highlightAll(selector, o = {}) {
    const r = await unionRect(page, selector, { max: o.max ?? 99, pad: 0 });
    if (!r) { log(`highlight skipped (nothing matches ${selector})`); await rec.wait(o.duration ?? 2000); return; }
    await rec.highlight(r, o);
  }
  /** Highlight the first match of `selector` if there is one (else just wait), without scrolling. */
  async function highlightIf(selector, o = {}) {
    const loc = typeof selector === 'string' ? page.locator(selector).first() : selector;
    if (await loc.count()) await rec.highlight(loc, { scroll: false, ...o });
    else { log(`highlight skipped (${selector} not found)`); await rec.wait(o.duration ?? 2000); }
  }
  /** A caption that stays up until the next caption or unsay(). */
  const say = (text) => rec.caption(text, { duration: 0, wait: false });
  const unsay = () => rec.hideCaption().catch(() => {});

  /* ---------- 1. title + problem ---------- */
  await curtain(page, true);
  await rec.start();
  rec.mark('title');
  await rec.titleCard({ kicker: 'Code for Change 2026', title: 'HeatWise', subtitle: 'Personal heat & air safety, hour by hour', duration: 3300 });
  rec.mark('problem-1');
  await rec.titleCard({
    theme: 'dark', kicker: 'The problem', title: 'Extreme heat kills about **489,000** people a year',
    subtitle: 'World Health Organization', duration: 3000,
  });
  rec.mark('problem-2');
  await rec.titleCard({
    theme: 'dark', kicker: 'The problem', title: 'In BC’s 2021 heat dome, **98%** died indoors and **56%** lived alone',
    subtitle: 'BC Coroners Service, 2022', duration: 3700, fadeOut: false,
  });
  await curtain(page, false);
  await rec.hideTitleCard({ duration: 800 });

  /* ---------- 2. onboarding with the live city ---------- */
  rec.mark('welcome');
  say('No sign-up. No API keys.');
  await rec.wait(1300);
  await rec.click(S.start);
  await settle(searchBox(page).waitFor({ timeout: 15000 }), 1500, 'the location step');
  rec.mark('location');
  await rec.wait(500);
  await rec.type(searchBox(page), city.query, { delay: 115 });
  await settle(placeOption(page, city).waitFor({ timeout: 30000 }), 1800, 'place search results');
  await rec.wait(700);
  await rec.click(placeOption(page, city));
  await settle(waitHash(page, '#/welcome/profile'), 1500, 'the profile step');
  rec.mark('profile');
  say('Your profile **never leaves** your device.');
  await rec.wait(800);
  await clickInView(S.age('senior'), { after: 260 });
  await clickInView(S.cooling('none'), { after: 260 });
  await clickInView(S.profileSwitch('hasCondition'), { after: 260 });
  await clickInView(S.profileSwitch('livesAlone'), { after: 260 });
  await rec.scrollTo(S.preview, { block: 'center', offset: -40, duration: 900 });
  // the personal warning levels update as you answer
  await highlightIf(S.preview, { duration: 2000, padding: 6 });
  unsay();
  await clickInView(S.finish);
  await settle(todayReady(page, 45000), 1000, 'the forecast');
  await settle(page.waitForFunction(() => Boolean(window.__heatwise.getSession().bundle?.normals), null, { timeout: 15000 }).catch(() => {}), 400, 'climate normals');

  /* ---------- 3. Today ---------- */
  rec.mark('today');
  await rec.wait(400);
  say('Real forecasts become **your** personal risk');
  await rec.wait(400);
  if (await page.locator(S.heroMain).count()) await rec.highlight(S.heroMain, { duration: 2900, padding: 10, scroll: false });
  else await highlightIf('#today-title', { duration: 2900, padding: 12 });
  await rec.wait(250);
  await rec.click(S.whySummary);
  rec.mark('why');
  await rec.wait(400);
  await rec.scrollTo(S.why, { block: 'start', offset: 76, duration: 1100 });
  await rec.wait(600);
  // "Standard" vs "Yours": where this person's heat levels start
  await highlightIf(S.whyTable, { duration: 2400, padding: 6 });
  await rec.wait(150);
  rec.mark('checklist');
  say('What to do, **ranked**');
  await rec.scrollTo(0, { duration: 1000 });
  await rec.wait(200);
  await highlightAll(S.actionItems, { max: 3, duration: 2400, padding: 8 });
  await rec.click(S.firstCheck, { after: 600 });
  await rec.wait(400);

  /* ---------- 4. timeline ---------- */
  rec.mark('timeline');
  say('Hour by hour: heat, air quality, UV');
  await rec.scrollTo(S.timelineCard, { block: 'center', offset: -40, duration: 1100 });
  await rec.wait(400);
  const plot = page.locator(S.todayPlot).first();
  if (await plot.count()) {
    const box = await plot.boundingBox();
    await rec.moveTo(plot, { position: { x: box.width * 0.12, y: box.height * 0.55 } });
    await rec.moveTo(plot, { position: { x: box.width * 0.45, y: box.height * 0.55 }, duration: 1200 });
    await rec.wait(500);
  }
  await rec.click(S.metric('air'));
  await rec.wait(1500);
  await rec.click(S.metric('uv'));
  await rec.wait(1500);

  /* ---------- 5. Plan ---------- */
  rec.mark('plan');
  unsay();
  await rec.click(S.nav('plan'));
  await settle(page.waitForSelector(S.planResults, { timeout: 20000 }), 1200, 'the plan');
  say('Find the **safest time** to go out');
  await rec.wait(700);
  await rec.click(S.planActivity('run'), { after: 400 });
  await rec.click(S.planDuration('60'), { after: 500 });
  await rec.scrollTo(S.planResults, { block: 'start', offset: 76, duration: 1100 });
  await rec.wait(1600);
  if (await page.locator(S.planLeast).count()) {
    // no safe hour for this person: HeatWise still ranks the least risky ones
    await clickInView(S.planLeast, { after: 500 });
    await rec.wait(1300);
  }
  await rec.scrollTo(S.planChart, { block: 'center', offset: -40, duration: 1000 });
  await rec.wait(300);
  // the first outlined band is the best window ("Best" / "Least risky"); later ones are alternatives
  await highlightIf(S.planBands, { duration: 2600, padding: 7 });

  /* ---------- 6. heatwave replay ---------- */
  rec.mark('replay');
  unsay();
  await rec.click(S.nav('replay'));
  await settle(page.waitForSelector(S.replayStart('pnw-2021'), { timeout: 15000 }), 1200, 'the replay gallery');
  say('Replay real heatwaves, hour by hour');
  await rec.wait(900);
  await rec.click(S.replayStart('pnw-2021'));
  await settle(page.waitForSelector(S.rbPlay, { timeout: 20000 }).then(() => todayReady(page)), 1200, 'the replay');
  rec.mark('replay-start');
  await rec.wait(900);
  await rec.click(S.rbSpeed('4'), { after: 300 });
  await rec.click(S.rbPlay);
  rec.mark('replay-play');
  const playStart = Date.now();
  let extremeAt = null;
  while (Date.now() - playStart < 9000) {
    const lvl = await levelNow(page);
    if (lvl === 4 && !extremeAt) extremeAt = Date.now();
    if (extremeAt && Date.now() - extremeAt > 2600) break;
    await sleep(100);
  }
  await rec.click(S.rbPlay, { after: 250 });
  unsay();
  await rec.click(S.rbPeak, { after: 300 });
  rec.mark('replay-peak');
  await rec.wait(1700); // the peak hour: Extreme, with the big feels-like number in full view
  await rec.scrollTo(S.heatwave, { block: 'center', offset: 40, duration: 1000 });
  await highlightIf(S.heatwave, { duration: 2100, padding: 8 });
  await rec.scrollTo(S.climateTile, { block: 'center', offset: 40, duration: 1100 });
  rec.mark('record');
  const high = facts.replayFacts?.high || '115°F';
  const years = facts.replayFacts?.years || 10;
  rec.highlight(S.climateTile, { duration: 5900, padding: 8, scroll: false, wait: false }).catch(() => {});
  say(`Portland, June 28, 2021: **${high}**`);
  await rec.wait(2700);
  say(`Hotter than any late-June day here in **${years} years**`);
  await rec.wait(3400);
  unsay();
  await rec.click(S.rbExit);
  await settle(waitHash(page, '#/replay'), 1200, 'leaving the replay');

  /* ---------- 7. People ---------- */
  rec.mark('people');
  await rec.click(S.nav('people'));
  await settle(page.waitForSelector(S.personAdd, { timeout: 15000 }), 1200, 'People');
  say('Check on the people **most at risk**');
  await rec.wait(1000);
  await rec.click(S.personAdd);
  await page.waitForSelector(`dialog[open] ${S.personName}`, { timeout: 10000 });
  await rec.wait(400);
  await rec.type(S.personName, 'Mary', { delay: 120 });
  await rec.wait(250);
  // native <select> pop-ups are not captured, so show the click and set the value directly
  const agePoint = await rec.moveTo(S.personAge);
  await rec.wait(150);
  await rec.overlay('clickFx', agePoint).catch(() => {});
  await page.focus(S.personAge);
  await page.selectOption(S.personAge, 'senior');
  await rec.wait(500);
  await rec.click(S.personCooling('none'), { after: 300 });
  await rec.click(S.personAlone, { after: 450 });
  unsay(); // keep the dialog's buttons clear
  await rec.click(S.personSave);
  await page.waitForSelector(`dialog[open] ${S.personName}`, { state: 'detached', timeout: 10000 }).catch(() => {});
  rec.mark('people-card');
  await rec.wait(500);
  await rec.scrollTo(S.personCard, { block: 'center', offset: -30, duration: 1100 });
  const badge = page.locator(`${S.personCard} .risk-badge`).first();
  await rec.highlight((await badge.count()) ? badge : page.locator(S.personCard).first(), { duration: 2200, padding: 6, scroll: false });
  await rec.click(page.locator(S.personCard).first().locator(S.message));
  await page.waitForSelector(`dialog[open] ${S.messageText}`, { timeout: 10000 });
  rec.mark('message');
  await rec.wait(300);
  const msgBox = await page.locator(S.messageText).boundingBox();
  await rec.moveTo(S.messageText, { position: { x: msgBox.width * 0.82, y: msgBox.height * 0.84 } });
  await highlightIf(S.messageText, { duration: 2700, padding: 6 });
  await rec.click(S.modalClose);
  await page.waitForSelector(`dialog[open] ${S.messageText}`, { state: 'detached', timeout: 5000 }).catch(() => {});
  await rec.wait(300);

  /* ---------- 8. Learn ---------- */
  rec.mark('learn');
  await rec.click(S.nav('learn'));
  await settle(page.waitForSelector(S.checkerYes, { timeout: 15000 }), 1200, 'Learn');
  say('Know the signs. Get help **fast**.');
  await rec.wait(700);
  await rec.scrollTo(S.checkerCard, { block: 'start', offset: 150, duration: 1100 });
  await rec.wait(700);
  await rec.click(S.checkerYes);
  await page.waitForSelector('[data-result="emergency"]', { timeout: 5000 });
  rec.mark('emergency');
  await rec.wait(300);
  await rec.scrollTo(S.checkerStage, { block: 'start', offset: 150, duration: 900 });
  await rec.wait(200);
  const call = page.getByRole('link', { name: /call .* now/i }).first();
  const callTarget = (await call.count()) ? call : page.locator('[data-result="emergency"]').first();
  rec.moveTo(callTarget).catch(() => {}); // hover the big call button (a tel: link is never clicked here)
  await rec.highlight(callTarget, { duration: 2800, padding: 8, scroll: false });
  await rec.wait(300);

  /* ---------- 9. closing ---------- */
  rec.mark('closing');
  unsay();
  await rec.titleCard({
    title: 'HeatWise', subtitle: 'Free · Open source · Works offline · Any city on Earth',
    footer: 'Built with HTML, CSS & JavaScript + Open-Meteo data', duration: 4200, fadeOut: false,
  });
}

/* ================================================================================================
 * Thumbnail (1280×720): title + the live Today hero, rendered as HTML in Edge
 * ============================================================================================== */

async function makeThumbnail(browser, heroPng, city, facts) {
  const hero = heroPng ? `data:image/png;base64,${heroPng.toString('base64')}` : '';
  const icon = `data:image/svg+xml;base64,${(await fs.readFile(path.join(ROOT, 'assets', 'icons', 'icon.svg'))).toString('base64')}`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; }
    body { width: 1280px; height: 720px; overflow: hidden; font-family: "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif; color: #fff;
      background: radial-gradient(70% 90% at 92% 0%, rgba(255,196,92,.38) 0%, rgba(255,196,92,0) 60%),
        radial-gradient(60% 80% at 0% 100%, rgba(0,16,20,.55) 0%, rgba(0,16,20,0) 70%),
        linear-gradient(150deg, #138593 0%, #0B6E79 45%, #06454d 100%); }
    .rings { position: absolute; inset: 0; }
    .rings circle { fill: none; stroke: #fff; }
    .left { position: absolute; left: 76px; top: 0; bottom: 0; width: 600px; display: flex; flex-direction: column; justify-content: center; }
    .kicker { align-self: flex-start; display: inline-flex; align-items: center; gap: 10px; padding: 9px 18px 10px 14px; border-radius: 999px;
      background: rgba(255,255,255,.14); box-shadow: inset 0 0 0 1px rgba(255,255,255,.26); font: 700 17px/1 "Segoe UI Variable Text", "Segoe UI", sans-serif;
      letter-spacing: .16em; text-transform: uppercase; }
    .kicker i { width: 9px; height: 9px; border-radius: 50%; background: #F08C00; box-shadow: 0 0 0 4px rgba(240,140,0,.3); }
    .brand { display: flex; align-items: center; gap: 22px; margin: 30px 0 0; }
    .brand img { width: 104px; height: 104px; border-radius: 26px; box-shadow: 0 14px 34px rgba(0,0,0,.28); }
    h1 { font-size: 112px; line-height: 1; font-weight: 700; letter-spacing: -.035em; text-shadow: 0 4px 30px rgba(0,0,0,.2); }
    .bar { width: 84px; height: 6px; border-radius: 3px; background: #F08C00; margin: 30px 0 24px; }
    .tag { font: 600 40px/1.18 "Segoe UI Variable Display", "Segoe UI", sans-serif; letter-spacing: -.01em; max-width: 560px; }
    .tag b { color: #FFC872; font-weight: 700; }
    .chips { display: flex; gap: 10px; margin-top: 30px; flex-wrap: wrap; }
    .chips span { padding: 8px 15px; border-radius: 999px; background: rgba(0,0,0,.22); box-shadow: inset 0 0 0 1px rgba(255,255,255,.18);
      font: 600 18px/1 "Segoe UI Variable Text", "Segoe UI", sans-serif; color: rgba(255,255,255,.92); }
    .shot { position: absolute; right: 64px; top: 50%; width: 500px; transform: translateY(-50%) rotate(2.2deg); border-radius: 30px; overflow: hidden;
      box-shadow: 0 40px 80px rgba(0,20,25,.45), 0 0 0 8px rgba(255,255,255,.16); background: #fff; }
    .shot img { display: block; width: 100%; }
    .live { position: absolute; right: 86px; bottom: 54px; padding: 10px 16px; border-radius: 14px; background: rgba(10,22,26,.82);
      font: 600 18px/1 "Segoe UI Variable Text", "Segoe UI", sans-serif; box-shadow: 0 10px 30px rgba(0,0,0,.3); }
    .live i { display: inline-block; width: 10px; height: 10px; border-radius: 50%; background: #3ddc84; margin-right: 9px; vertical-align: 1px; }
  </style></head><body>
    <svg class="rings" viewBox="0 0 1280 720" aria-hidden="true">${[0.2, 0.31, 0.44, 0.6, 0.79].map((f, i) => `<circle cx="1150" cy="-40" r="${(1280 * f).toFixed(0)}" stroke-width="1.4" stroke-opacity="${[0.2, 0.15, 0.11, 0.08, 0.055][i]}"/>`).join('')}</svg>
    <div class="left">
      <span class="kicker"><i></i>Code for Change 2026</span>
      <div class="brand"><img src="${icon}" alt=""><h1>HeatWise</h1></div>
      <div class="bar"></div>
      <p class="tag">Personal <b>heat &amp; air</b> safety,<br>hour by hour</p>
      <div class="chips"><span>Free</span><span>Open source</span><span>Works offline</span><span>Any city</span></div>
    </div>
    ${hero ? `<div class="shot"><img src="${hero}" alt=""></div>` : ''}
    ${hero ? `<div class="live"><i></i>Live: ${city.name}, ${city.country}</div>` : ''}
  </body></html>`;
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: THUMB });
  } finally {
    await context.close();
  }
}

/* ================================================================================================
 * Verification
 * ============================================================================================== */

function extractFrames(mp4, dir, times) {
  for (const [name, t] of times) {
    const file = path.join(dir, `${name}.png`);
    spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-ss', t.toFixed(3), '-i', mp4, '-frames:v', '1', '-update', '1', file]);
  }
}

/* ================================================================================================
 * Main
 * ============================================================================================== */

async function main() {
  await fs.mkdir(OUT, { recursive: true });
  log('choosing the live city (hottest feels-like with local time 10:00–17:00):');
  const city = await chooseHotCity({ force: typeof args.city === 'string' ? args.city : null, log: (s) => console.log(s) });
  log(`live city: ${city.name}, ${city.country} — feels like ${city.feelsLike.toFixed(1)} °C at ${city.localTime} local time`);

  const server = await startServer(PORT);
  const app = `${server.url}?nosw`;
  const cache = liveApiCache({ log: VERBOSE ? (m) => log(m) : () => {} });
  const problems = [];
  let rec;
  let result;
  let facts;
  try {
    rec = await createRecorder({
      outDir: OUT,
      cursorIdleHide: 2200,
      verbose: VERBOSE,
      contextOptions: { colorScheme: 'light', locale: 'en-US', serviceWorkers: 'block' },
    });
    await cache.attach(rec.context);
    watchConsole(rec.page, problems);
    facts = await rehearse(rec.page, app, city);
    log(`Today: level ${facts.todayFacts.level}, feels like ${facts.todayFacts.feels?.toFixed?.(1)} °C — "${facts.todayFacts.headline}"`);
    log(`replay peak tile: ${facts.replayFacts.tile}`);
    await freshStart(rec.page, app);
    const apiBefore = { ...cache.stats };
    log('recording…');
    await take(rec, city, facts);
    log(`network during the take: ${cache.stats.misses - apiBefore.misses} live request(s), ${cache.stats.hits - apiBefore.hits} from the rehearsal cache`);
    result = await rec.finish({ mp4Path: MP4, srtPath: SRT, posterPath: false, titlesInSrt: true, close: false, keepFrames: Boolean(args['keep-frames']) });
    await makeThumbnail(rec.browser, facts.heroPng, city, facts);
  } finally {
    // rec.close() also deletes the captured frames, so after a successful finish() just close the browser
    if (rec) await (result ? rec.browser.close() : rec.close()).catch(() => {});
    await server.stop();
  }

  const probe = await probeVideo(MP4);
  const sizes = Object.fromEntries(await Promise.all([MP4, SRT, THUMB].map(async (f) => [path.basename(f), (await fs.stat(f)).size])));
  const ok = probe.width === 1920 && probe.height === 1080 && Math.abs(probe.fps - 30) < 0.01 && Math.abs(probe.duration - result.duration) <= 0.5;
  log(`ffprobe: ${probe.width}×${probe.height} ${probe.fps} fps ${probe.codec}/${probe.pixFmt} ${probe.duration.toFixed(2)} s, ${probe.frames} frames — ${ok ? 'OK' : 'UNEXPECTED'}`);
  log(`files: ${Object.entries(sizes).map(([k, v]) => `${k} ${(v / 1048576).toFixed(2)} MB`).join(', ')}`);
  if (result.framesDir) log(`frames kept in ${result.framesDir}`);
  log(`captions: ${result.captions.length}; markers: ${result.markers.map((m) => `${m.name}@${m.time.toFixed(1)}`).join(' ')}`);
  if (problems.length) log(`console problems:\n  ${problems.slice(0, 12).join('\n  ')}`);
  await fs.writeFile(path.join(OUT, 'recording.json'), `${JSON.stringify({
    recordedAt: new Date().toISOString(),
    city: { name: city.name, country: city.country, cc: city.cc, localTime: city.localTime, feelsLikeC: city.feelsLike, airC: city.temp },
    candidates: city.table.map((c) => ({ name: c.name, cc: c.cc, localTime: c.localTime, feelsLikeC: c.feelsLike, inWindow: c.inWindow })),
    today: facts.todayFacts,
    replayPeak: facts.replayFacts,
    video: { file: path.relative(ROOT, MP4), width: probe.width, height: probe.height, fps: probe.fps, duration: probe.duration, bytes: sizes[path.basename(MP4)] },
    captions: result.captions,
    markers: result.markers,
    consoleProblems: problems,
  }, null, 2)}\n`);

  if (CHECK_DIR) {
    await fs.mkdir(CHECK_DIR, { recursive: true });
    const times = [];
    for (let t = 1; t < probe.duration; t += 10) times.push([`t${String(Math.round(t)).padStart(3, '0')}`, t]);
    for (const m of result.markers) times.push([`m-${m.name}`, Math.min(m.time + 1.2, probe.duration - 0.05)]);
    times.push(['zz-last', probe.duration - 0.05]);
    extractFrames(MP4, CHECK_DIR, times);
    log(`check frames: ${CHECK_DIR}`);
  }
  log(`done in ${((Date.now() - wallStart) / 1000).toFixed(0)} s → ${path.relative(ROOT, MP4)} (${probe.duration.toFixed(1)} s)`);
  if (!ok) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
