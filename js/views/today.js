/**
 * HeatWise · Today view — the hero screen.
 *
 * It answers three questions within a few seconds:
 *   1. How dangerous is it for me right now?  → risk hero: level badge, headline, feels-like (or AQI)
 *   2. Why?                                    → summary line + "Why this level?" disclosure
 *   3. What should I do?                       → "Do this now" checklist and the safest time to go out
 * …then the next 24–36 hours, stat tiles, check-ins and the replay promo.
 *
 * Rendering strategy
 *   The whole view is described as one HTML string (built with the escaping `html` template) and then
 *   *morphed* into the page: existing elements are kept and only changed attributes and text are touched.
 *   That makes replay ticks, checklist ticks and data refreshes flicker-free. It also keeps focus and open
 *   disclosures where they are, lets CSS transitions animate level changes and keeps the mounted timeline
 *   alive (its host is marked `data-morph-skip`). The morph helpers are exported for the 7-day view.
 */
import { html, setHTML, icon, riskBadge, levelLabel, levelIcon, normalizeLevel, emptyState, announce, toast } from '../ui.js';
import { buildAdvice } from '../advice.js';
import { findWindows } from '../planner.js';
import {
  computeRisk, BASE_THRESHOLDS, LEVELS, DEFAULT_PROFILE, heatLevelFromFeels, wbgtLevel, normalizeProfile,
} from '../risk.js';
import { aqiCategory, uvCategory, POLLUTANT_LABELS } from '../science.js';
import { placeLabel } from '../geo.js';
import { REPLAY_PRESETS } from '../replay.js';
import { mountTimeline } from '../components/timeline.js';
import { clockLabel, clockMinutes, extraCheckTime } from '../print-plan.js';
import { preciseTemp, listSentence } from '../content/text.js';
import { checkinsFor, addPracticeCheckin } from './people.js';

export const meta = { title: 'Today' };

const HOUR_MS = 3600 * 1000;
const WIDE_QUERY = '(min-width: 720px)'; // 36 hours of timeline from here up, 24 below
const DEMO_REPLAY = 'pnw-2021';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
  'October', 'November', 'December'];

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/* ================================================================================================
 * Shared view helpers (also used by week.js)
 * ============================================================================================== */

const SKIP_ATTR = 'data-morph-skip';

/** Identity of an element across renders: its data-key, else its id. */
function nodeKey(node) {
  return node.nodeType === 1 ? node.getAttribute('data-key') || node.id || null : null;
}

/**
 * Copy attributes from `to` onto `from`. The user owns <details open>; checkboxes sync their property;
 * transient `js-*` classes added by code (e.g. a running animation) survive.
 */
function syncAttributes(from, to) {
  const userOpen = from.tagName === 'DETAILS';
  for (const { name } of [...from.attributes]) {
    if (userOpen && name === 'open') continue;
    if (!to.hasAttribute(name)) from.removeAttribute(name);
  }
  for (const { name, value } of to.attributes) {
    if (userOpen && name === 'open') continue;
    let next = value;
    if (name === 'class') {
      const keep = [...from.classList].filter((c) => c.startsWith('js-'));
      if (keep.length) next = `${value} ${keep.join(' ')}`;
    }
    if (from.getAttribute(name) !== next) from.setAttribute(name, next);
  }
  if (from.tagName === 'INPUT' && (from.type === 'checkbox' || from.type === 'radio')) {
    const checked = to.hasAttribute('checked');
    if (from.checked !== checked) from.checked = checked;
  }
}

/** Make one node match another (same tag), then recurse into its children. */
function morphNode(from, to) {
  if (from.nodeType !== 1) {
    if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
    return;
  }
  syncAttributes(from, to);
  if (!from.hasAttribute(SKIP_ATTR)) morphChildren(from, to);
}

/**
 * Make `target`'s children match `source`'s children, reusing nodes: keyed elements (data-key or id)
 * are matched by key, everything else by position and tag.
 */
function morphChildren(target, source) {
  const wanted = new Set();
  for (let c = source.firstChild; c; c = c.nextSibling) {
    const key = nodeKey(c);
    if (key) wanted.add(key);
  }
  // Drop keyed children that are gone first, so the rest never has to move.
  const keyed = new Map();
  for (let c = target.firstChild; c;) {
    const next = c.nextSibling;
    const key = nodeKey(c);
    if (key && !wanted.has(key)) c.remove();
    else if (key) keyed.set(key, c);
    c = next;
  }

  let cursor = target.firstChild;
  for (let next = source.firstChild; next;) {
    const following = next.nextSibling; // `next` may be moved into the page below
    const key = nodeKey(next);
    let match = null;
    if (key) {
      const candidate = keyed.get(key);
      if (candidate && candidate.nodeName === next.nodeName) {
        match = candidate;
        keyed.delete(key);
        // Unkeyed nodes (usually whitespace) between the cursor and the match are dropped, not shuffled.
        if (cursor && cursor !== match && (cursor.compareDocumentPosition(match) & Node.DOCUMENT_POSITION_FOLLOWING)) {
          while (cursor && cursor !== match && !nodeKey(cursor)) {
            const after = cursor.nextSibling;
            cursor.remove();
            cursor = after;
          }
        }
      }
    } else if (cursor && !nodeKey(cursor) && cursor.nodeName === next.nodeName) {
      match = cursor;
    }

    if (match) {
      if (match === cursor) cursor = cursor.nextSibling;
      else target.insertBefore(match, cursor);
      morphNode(match, next);
    } else {
      target.insertBefore(next, cursor);
    }
    next = following;
  }
  while (cursor) {
    const after = cursor.nextSibling;
    cursor.remove();
    cursor = after;
  }
}

/** A selector that finds "the same" control again after a morph. */
function focusSelector(el) {
  if (!(el instanceof HTMLElement)) return null;
  if (el.id) return `#${CSS.escape(el.id)}`;
  const key = el.getAttribute('data-focus-key');
  return key ? `[data-focus-key="${CSS.escape(key)}"]` : null;
}

/**
 * Update `container`'s content to `markup` in place (see "Rendering strategy" above).
 * Focus stays put; if the focused control was replaced, its successor (same id) gets focus.
 * @param {HTMLElement} container
 * @param {string|object} markup SafeHTML from the `html` template
 */
export function morphInto(container, markup) {
  const template = document.createElement('template');
  template.innerHTML = String(markup);
  const active = document.activeElement;
  const selector = active && active !== container && container.contains(active) ? focusSelector(active) : null;
  morphChildren(container, template.content);
  if (selector && !active.isConnected) container.querySelector(selector)?.focus({ preventScroll: true });
}

/**
 * Which state a data view is in.
 * @param {object} ctx view context
 * @returns {'ready'|'no-place'|'loading'|'error'}
 */
export function dataStatus(ctx) {
  if (ctx.bundle?.hours?.length && ctx.risk?.hours?.length) return 'ready';
  if (ctx.mode === 'live' && !ctx.place) return 'no-place';
  const status = ctx.session?.status;
  if (status === 'error') return 'error';
  // A bundle we cannot use (no hours, or the risk could not be worked out) once loading has finished.
  if (ctx.bundle && status !== 'loading') return 'error';
  return 'loading';
}

/**
 * Page header + friendly card for the no-place, loading and error states.
 * Buttons use data-action="choose-place" | "start-replay" | "refresh" (handled by `handleCommonAction`).
 * @param {'no-place'|'loading'|'error'} status
 * @param {object} ctx
 * @param {{ title: string, intro: string, titleId: string }} options
 * @returns {object} SafeHTML
 */
export function statusMarkup(status, ctx, { title, intro, titleId }) {
  const header = html`<header class="page-header">
    <h1 id="${titleId}" tabindex="-1">${title}</h1>
    <p class="page-header__intro">${intro}</p>
  </header>`;
  const replayButton = html`<button type="button" class="btn btn--secondary" data-action="start-replay" data-id="${DEMO_REPLAY}">
    ${icon('history', { size: 18 })}<span>Try a heatwave replay</span></button>`;

  if (status === 'no-place') {
    return html`${header}
      <section class="card state-card" data-key="state-no-place">
        ${emptyState({
          icon: 'map-pin',
          title: 'Choose a location to get started',
          body: 'HeatWise checks the forecast where you are and tells you, hour by hour, when heat or air quality is risky for you.',
          action: html`<button type="button" class="btn btn--primary" data-action="choose-place">${icon('map-pin', { size: 18 })}<span>Choose a location</span></button>${replayButton}`,
        })}
      </section>`;
  }
  if (status === 'error') {
    return html`${header}
      <section class="card state-card state-card--error" data-key="state-error" role="alert">
        ${emptyState({
          icon: 'wifi-off',
          title: "We couldn't load the forecast",
          body: `${ctx.session?.error || 'Something went wrong while loading the forecast.'} Check your connection and try again.`,
          action: html`<button type="button" class="btn btn--primary" data-action="refresh">${icon('refresh', { size: 18 })}<span>Try again</span></button>${replayButton}`,
        })}
      </section>`;
  }
  return html`${header}
    <section class="card state-card state-card--loading" data-key="state-loading" aria-busy="true">
      <p class="visually-hidden" role="status">Loading the forecast…</p>
      <div class="state-skeleton" aria-hidden="true">
        <span class="skeleton__line state-skeleton__badge"></span>
        <span class="skeleton__line state-skeleton__title"></span>
        <span class="skeleton__line"></span>
        <span class="skeleton__line"></span>
        <span class="skeleton__line skeleton__block"></span>
      </div>
    </section>`;
}

/**
 * Handle the buttons every data view shares. Returns true when the click was handled.
 * @param {string} action data-action value
 * @param {HTMLElement} el the clicked element
 * @param {object} ctx
 */
export function handleCommonAction(action, el, ctx) {
  if (action === 'choose-place') ctx.actions.openPlacePicker();
  else if (action === 'start-replay') ctx.actions.startReplay(el.dataset.id || DEMO_REPLAY);
  else if (action === 'refresh') ctx.actions.refresh({ force: true });
  else if (action === 'exit-replay') ctx.actions.exitReplay();
  else return false;
  return true;
}

/** UV index for display: at most one decimal ('7.9', '8'). */
export function uvText(uv, fmt) {
  if (!isNum(uv)) return '–';
  const shown = Math.round(Math.max(0, uv) * 10) / 10;
  return fmt.number(shown, Number.isInteger(shown) ? 0 : 1);
}

/** Risk class (0–4) used to colour an AQI category (EPA colours map onto the risk palette). */
export function aqiTone(aqi) {
  const cat = aqiCategory(aqi);
  return cat ? Math.min(4, cat.index) : null;
}

/**
 * The person whose risk this is, in a few words: { name: 'You', parts: ['age 75+', 'no A/C', …] }.
 * @param {object} profile
 */
export function profileParts(profile) {
  // The profile as the risk engine reads it (e.g. a child is never counted as pregnant).
  const p = normalizeProfile(profile);
  const age = { baby: 'under 5', child: 'age 5–12', teen: 'age 13–17', adult: 'adult', older: 'age 65–74', senior: 'age 75+' };
  const cooling = { ac: 'has A/C', fan: 'fan only', none: 'no A/C' };
  const conditionNames = { heart: 'heart condition', lung: 'lung condition', kidney: 'kidney condition',
    diabetes: 'diabetes', mental: 'mental health condition', other: 'health condition' };
  const parts = [age[p.ageGroup] ?? 'adult', cooling[p.homeCooling] ?? 'has A/C'];
  const conditions = Array.isArray(p.conditions) ? p.conditions : [];
  if (conditions.length === 1) parts.push(conditionNames[conditions[0]] ?? 'health condition');
  else if (conditions.length > 1) parts.push('health conditions');
  if (p.pregnant) parts.push('pregnant');
  if (p.medications) parts.push('medicines that affect heat tolerance');
  if (p.livesAlone) parts.push('lives alone');
  if (p.outdoorWork) parts.push('works outdoors');
  if (p.acclimatized === false) parts.push('not used to heat');
  const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'You';
  return { name, parts };
}

/* ================================================================================================
 * View model — everything the markup needs, worked out once per render / tick
 * ============================================================================================== */

/** Remembered between renders (and visits) in this session. */
const prefs = { metric: 'heat', whyOpen: false, allActions: false };

/** On phones and tablets the checklist shows this many items, then "Show N more". */
const ACTIONS_SHOWN = 4;

/** Live DOM bookkeeping for the mounted view. */
const view = {
  el: null, // the .view--today element we built
  signal: null, // signal of the latest render; when it aborts without a new render, we clean up
  wiredSignal: null,
  wiredEl: null,
  ctx: null, // latest ctx (event handlers read it)
  timeline: null, // { host, handle } of the mounted chart
  lastLevel: null,
};

/** Rest-of-today hour range [from, to] (inclusive) for the hour at `index`. */
function todayRange(risk, index) {
  const day = risk.days?.[risk.hours[index]?.dayIndex];
  const end = isNum(day?.endIndex) ? day.endIndex : Math.min(risk.hours.length - 1, index + 23);
  return [index, Math.max(index, end)];
}

/** The highest level coming later today (when it is above the current one), with its time span. */
function laterToday(risk, index, levelNow) {
  const [, end] = todayRange(risk, index);
  let top = levelNow;
  for (let i = index + 1; i <= end; i++) top = Math.max(top, risk.hours[i]?.level ?? 0);
  if (top <= levelNow) return null;
  // From the first to the last hour at that level (a one-hour dip in between does not end it).
  let first = index + 1;
  while (first <= end && (risk.hours[first]?.level ?? 0) < top) first++;
  let last = end;
  while (last > first && (risk.hours[last]?.level ?? 0) < top) last--;
  return { level: top, startTs: risk.hours[first].ts, endTs: risk.hours[last].ts + HOUR_MS };
}

/** The safest 60-minute walk between now and the end of tomorrow. */
function bestWalk(ctx, nowIndex) {
  const { bundle, risk, profile, fmt } = ctx;
  const today = risk.days?.[risk.hours[nowIndex]?.dayIndex];
  const tomorrow = risk.days?.[(risk.hours[nowIndex]?.dayIndex ?? -2) + 1];
  const end = isNum(tomorrow?.endIndex) ? tomorrow.endIndex : isNum(today?.endIndex) ? today.endIndex : nowIndex + 47;
  try {
    const plan = findWindows(bundle, risk, profile, {
      activityId: 'walk', durationMinutes: 60, fromIndex: nowIndex, horizonHours: Math.max(1, end - nowIndex + 1),
      maxResults: 1, fmt, now: ctx.now,
    });
    return { window: plan.windows[0] ?? null, noSafeWindow: plan.noSafeWindow };
  } catch (err) {
    console.warn('HeatWise: could not find a safe time to go out', err);
    return { window: null, noSafeWindow: false };
  }
}

/** Personal risk per person, cached per bundle (day levels do not depend on "now"). */
const peopleRiskCache = new WeakMap();

function personProfile(person) {
  return {
    ...DEFAULT_PROFILE,
    name: person.name ?? '',
    ageGroup: person.ageGroup ?? 'older',
    livesAlone: Boolean(person.livesAlone),
    homeCooling: person.homeCooling ?? 'ac',
    conditions: person.hasCondition ? ['other'] : [],
  };
}

function personRisk(bundle, person, ctx) {
  let byProfile = peopleRiskCache.get(bundle);
  if (!byProfile) {
    byProfile = new Map();
    peopleRiskCache.set(bundle, byProfile);
  }
  const profile = personProfile(person);
  const key = JSON.stringify(profile);
  if (!byProfile.has(key)) {
    let risk = null;
    try {
      risk = computeRisk(bundle, profile, { now: ctx.now, fmt: ctx.fmt });
    } catch (err) {
      console.warn('HeatWise: could not work out a check-in level', err);
    }
    byProfile.set(key, risk);
  }
  return byProfile.get(key);
}

/** A person's usual check-in times ('HH:MM'), valid, without repeats and in order (as on People). */
function usualTimes(person) {
  const valid = (Array.isArray(person.checkTimes) ? person.checkTimes : []).filter((t) => clockMinutes(t) !== null);
  return [...new Set(valid)].sort((a, b) => clockMinutes(a) - clockMinutes(b));
}

/** 'early December' / 'mid June' / 'late July' for a timestamp in the place's zone. */
function seasonPhrase(fmt, ts) {
  const p = fmt.parts(ts);
  if (!p) return 'this time of year';
  const part = p.day <= 10 ? 'early' : p.day <= 20 ? 'mid' : 'late';
  return `${part}-${MONTHS[p.month - 1]}`;
}

/** Everything the Today markup needs. */
function buildModel(ctx) {
  const { bundle, risk, fmt } = ctx;
  const total = Math.min(bundle.hours.length, risk.hours.length);
  const nowIndex = clamp(Math.round(isNum(ctx.nowIndex) ? ctx.nowIndex : risk.nowIndex ?? 0), 0, total - 1);
  const point = bundle.hours[nowIndex] ?? {};
  const hourRisk = risk.hours[nowIndex] ?? {};
  const dayIndex = hourRisk.dayIndex ?? -1;
  const day = risk.days?.[dayIndex] ?? null;

  let advice;
  try {
    advice = buildAdvice({
      bundle, risk, profile: ctx.profile, people: ctx.people, emergency: ctx.emergency, fmt, now: ctx.now,
    });
  } catch (err) {
    console.warn('HeatWise: advice failed', err);
    advice = { level: hourRisk.level ?? 0, driver: hourRisk.driver ?? 'none', headline: 'Forecast loaded', summary: '',
      actions: [], tonight: null, prepare: [], context: null };
  }

  const level = normalizeLevel(hourRisk.level) ?? 0;
  const driver = level === 0 ? 'none' : hourRisk.driver ?? 'heat';
  const isReplay = ctx.mode === 'replay';
  const place = bundle.place ?? ctx.place ?? null;
  return {
    ctx, fmt, bundle, risk, nowIndex, point, hourRisk, day, advice, level, driver, isReplay, place,
    later: laterToday(risk, nowIndex, level),
    walk: bestWalk(ctx, nowIndex),
    total,
  };
}

/* ================================================================================================
 * Markup — hero
 * ============================================================================================== */

const LEVEL_WORDS = LEVELS.map((l) => l.label);

/** Big readout: feels-like for heat (or calm) hours, AQI when air quality drives the risk. */
function readoutMarkup(m) {
  const { fmt, point, hourRisk } = m;
  const aqi = isNum(point.aqi) ? Math.round(point.aqi) : null;
  const cat = aqiCategory(point.aqi);
  const pollutant = POLLUTANT_LABELS[point.aqiPollutant] ?? null;
  const uvCat = uvCategory(point.uv);
  const facts = [];

  let primary;
  if (m.driver === 'air' && aqi != null) {
    primary = html`<p class="today-readout__label">Air quality now</p>
      <p class="today-readout__value"><span class="today-readout__num">${fmt.number(aqi)}</span><span class="today-readout__unit">AQI</span></p>
      <p class="today-readout__caption">${cat.label}${pollutant ? ` · mostly ${pollutant}` : ''}</p>`;
    facts.push(['Feels like', `${fmt.temp(hourRisk.feelsLike)} (air ${fmt.temp(point.temp)})`]);
  } else {
    const num = fmt.tempNumber(hourRisk.feelsLike);
    primary = html`<p class="today-readout__label">Feels like now</p>
      <p class="today-readout__value"><span class="today-readout__num">${num == null ? '–' : fmt.number(num)}</span><span class="today-readout__unit">${num == null ? '' : fmt.tempUnit}</span></p>
      <p class="today-readout__caption">Air ${fmt.temp(point.temp)} · humidity ${fmt.percent(point.humidity)}</p>`;
    facts.push(['Air quality', aqi == null ? 'No data' : `${fmt.number(aqi)} · ${cat.label}`]);
  }
  facts.push(['UV index', isNum(point.uv) ? `${uvText(point.uv, fmt)} · ${uvCat.label}` : 'No data']);
  const low = m.advice.context?.tonightMin;
  facts.push(['Tonight', isNum(low) ? `Low ${fmt.temp(low)}` : '–']);

  return html`<div class="today-readout" data-key="readout">
    <div class="today-readout__primary">${primary}</div>
    <dl class="today-readout__facts">
      ${facts.map(([label, value]) => html`<div class="today-readout__fact"><dt>${label}</dt><dd>${value}</dd></div>`)}
    </dl>
  </div>`;
}

/** Five-step scale with the current level raised and labelled. */
function scaleMarkup(level, driver) {
  const what = driver === 'air' ? 'Air-quality risk' : 'Heat risk';
  return html`<div class="today-scale" data-key="scale" role="img" aria-label="${what} for you: ${levelLabel(level)}, level ${level + 1} of 5">
    <div class="today-scale__track">
      ${[0, 1, 2, 3, 4].map((i) => html`<span class="today-scale__seg risk-${i}${i === level ? ' is-current' : ''}${i < level ? ' is-below' : ''}"></span>`)}
    </div>
    <div class="today-scale__labels" aria-hidden="true">
      ${LEVEL_WORDS.map((word, i) => html`<span class="${i === level ? 'is-current' : ''}">${word}</span>`)}
    </div>
  </div>`;
}

/** "Planning for: You · age 75+, no A/C, heart condition" → Settings. */
function profileChipMarkup(ctx) {
  const { name, parts } = profileParts(ctx.profile);
  const shown = parts.slice(0, 3);
  const more = parts.length - shown.length;
  const full = `Planning for ${name === 'You' ? 'you' : name}: ${parts.join(', ')}. Change the profile in Settings.`;
  return html`<a class="today-profile" id="today-profile" href="#/settings/profile" aria-label="${full}" title="${parts.join(', ')}">
    <span class="today-profile__icon">${icon('user', { size: 16 })}</span>
    <span class="today-profile__text"><span class="today-profile__lead">Planning for:</span> <strong>${name}</strong> · ${shown.join(', ')}${more > 0 ? ` +${more}` : ''}</span>
    ${icon('chevron-right', { size: 16, className: 'today-profile__go' })}
  </a>`;
}

const REASON_ICONS = {
  feels: 'thermometer', threshold: 'sliders', profile: 'user', typical: 'chart-bar', unusual: 'chart-bar',
  streak: 'calendar', warmNight: 'moon', work: 'hardhat', air: 'air', 'air-sensitive': 'lungs', 'air-none': 'air',
  'no-data': 'info',
};

/** Reasons for the current hour, plus any day adjustments that only apply to hotter hours today. */
function reasonItems(m) {
  const reasons = Array.isArray(m.hourRisk.reasons) ? m.hourRisk.reasons : [];
  const codes = new Set(reasons.map((r) => r.code));
  const items = reasons.map((r) => ({ code: r.code, text: r.text, effect: r.effect, later: false }));
  for (const a of m.day?.adjustments ?? []) {
    if (!codes.has(a.code) && a.text) items.push({ code: a.code, text: a.text, effect: a.effect, later: true });
  }
  return items;
}

function effectTag(item) {
  if (item.later) return html`<span class="today-reason__effect">Applies to hotter hours today</span>`;
  if (item.effect > 0) return html`<span class="today-reason__effect is-up">${icon('chevron-up', { size: 14 })}Raises your level</span>`;
  if (item.effect < 0) return html`<span class="today-reason__effect is-down">${icon('chevron-down', { size: 14 })}Lowers your level</span>`;
  return '';
}

/** A threshold shift as a temperature difference, with one decimal only when needed ('4.5°C', '8.1°F'). */
function shiftText(shift, fmt) {
  const shown = Math.round((fmt.units === 'imperial' ? shift * 1.8 : shift) * 10) / 10;
  return fmt.tempDelta(shift, { decimals: Number.isInteger(shown) ? 0 : 1 });
}

/** "Why this level?" — reasons, the Standard-vs-Yours thresholds table and what changes them. */
function whyMarkup(m) {
  const { fmt, risk, hourRisk } = m;
  const summary = risk.profileSummary ?? {};
  const mine = summary.thresholds ?? BASE_THRESHOLDS;
  const feels = hourRisk.feelsLike;
  const band = isNum(feels) ? heatLevelFromFeels(feels, mine) : null;
  const rows = [
    { level: 1, key: 'caution' }, { level: 2, key: 'high' }, { level: 3, key: 'veryHigh' }, { level: 4, key: 'extreme' },
  ];
  const factors = Array.isArray(summary.factors) ? summary.factors : [];
  const shift = isNum(summary.shift) ? summary.shift : 0;
  const capped = factors.reduce((sum, f) => sum + (f.points || 0), 0) > (summary.points ?? 0);
  const factorText = factors.map((f) => f.label.charAt(0).toLowerCase() + f.label.slice(1)).join(', ');
  const airFactors = Array.isArray(summary.airFactors) ? summary.airFactors : [];
  const items = reasonItems(m);
  const listed = items.some((item) => item.code === 'profile'); // the factors are already in the list above

  return html`<details class="details today-why" id="today-why" data-focus-key="today-why"${prefs.whyOpen ? ' open' : ''}>
    <summary id="today-why-summary">${icon('help-circle', { size: 18 })}<span>Why is it ${levelLabel(m.level).toLowerCase()}?</span></summary>
    <div class="today-why__body">
      <ul class="today-reasons" role="list">
        ${items.map((item) => html`<li class="today-reason${item.effect > 0 && !item.later ? ' is-up' : ''}${item.effect < 0 ? ' is-down' : ''}">
          <span class="today-reason__icon">${icon(REASON_ICONS[item.code] ?? 'info', { size: 16 })}</span>
          <span class="today-reason__text">${item.text}${effectTag(item)}</span>
        </li>`)}
      </ul>
      <div class="today-why__table">
        <h2 class="today-why__title">Where your heat levels start</h2>
        <div class="table-wrap">
          <table class="table today-thresholds">
            <caption class="visually-hidden">Feels-like temperature at which each heat level starts: standard adult compared with you</caption>
            <thead><tr><th scope="col">Level</th><th scope="col" class="num">Standard</th><th scope="col" class="num">Yours</th></tr></thead>
            <tbody>
              ${rows.map((row) => html`<tr class="${band === row.level ? 'is-current' : ''}">
                <th scope="row">${riskBadge(row.level, { size: 'sm' })}${band === row.level ? html`<span class="today-thresholds__now">Now ${fmt.temp(feels)}</span>` : ''}</th>
                <td class="num">${preciseTemp(fmt, BASE_THRESHOLDS[row.key])}</td>
                <td class="num"><strong>${preciseTemp(fmt, mine[row.key])}</strong></td>
              </tr>`)}
            </tbody>
          </table>
        </div>
        <p class="today-why__note">${shift > 0
          ? html`Your levels start <strong>${shiftText(shift, fmt)}</strong> lower than the standard ones${capped ? ' (the most HeatWise lowers them)' : ''}${listed ? '' : ` because of: ${factorText}`}.`
          : 'You have no extra heat risk factors, so your levels match the standard ones from the US National Weather Service.'}
        ${airFactors.length ? html` Polluted air also affects you more (${airFactors.map((x) => x.charAt(0).toLowerCase() + x.slice(1)).join(', ')}).` : ''}
        <a href="#/learn/method">How HeatWise works</a></p>
      </div>
    </div>
  </details>`;
}

/** Badge for a later, higher level today: "Rising to High · 2–7 pm". */
function laterMarkup(m) {
  if (!m.later) return '';
  return html`<p class="today-later risk-${m.later.level}" data-key="later">
    ${icon('chevron-up', { size: 16, className: 'today-later__icon' })}
    <span>Rising to <strong>${levelLabel(m.later.level)}</strong> ${m.fmt.timeRange(m.later.startTs, m.later.endTs)}</span>
  </p>`;
}

function heroMarkup(m) {
  const { fmt, ctx, isReplay } = m;
  const where = m.place?.name || (m.place ? placeLabel(m.place, { short: true }) : '');
  const hourTs = isNum(m.point.ts) ? m.point.ts : ctx.now;
  const when = isReplay ? `${fmt.date(hourTs)} · ${fmt.time(hourTs)}` : `${fmt.weekdayShort(hourTs)}, ${fmt.dateShort(hourTs)} · ${fmt.time(hourTs)}`;
  const art = m.driver === 'air' ? 'air' : m.level === 0 ? 'shield-check' : 'thermometer-sun';
  return html`<section class="card card--hero today-hero risk-${m.level}" data-key="hero" data-level="${m.level}" aria-labelledby="today-title">
    <span class="today-hero__art" aria-hidden="true">${icon(art, { size: 220 })}</span>
    <div class="today-hero__main">
      <div class="today-hero__top">
        ${riskBadge(m.level, { size: 'lg', driver: m.driver })}
        <p class="today-hero__context">
          ${icon(isReplay ? 'history' : 'map-pin', { size: 14 })}${isReplay ? html`<span class="visually-hidden">Replay: </span>` : ''}
          <span>${where ? html`<span class="today-hero__where">${where} · </span>` : ''}<time datetime="${isNum(hourTs) ? new Date(hourTs).toISOString() : ''}">${when}</time></span>
        </p>
      </div>
      <h1 class="today-hero__headline" id="today-title" tabindex="-1"><span class="visually-hidden">Today: </span>${m.advice.headline}</h1>
      ${m.advice.summary ? html`<p class="today-hero__summary">${m.advice.summary}</p>` : ''}
      ${laterMarkup(m)}
      ${profileChipMarkup(ctx)}
    </div>
    <div class="today-hero__aside">
      ${readoutMarkup(m)}
      ${scaleMarkup(m.level, m.driver)}
    </div>
    <div class="today-hero__foot">${whyMarkup(m)}</div>
  </section>`;
}

/* ================================================================================================
 * Markup — heatwave banner
 * ============================================================================================== */

function heatwaveMarkup(m) {
  const hw = m.risk.heatwave;
  if (!hw) return '';
  const { fmt, ctx, risk } = m;
  const first = isNum(hw.startDayIndex) && hw.startDayIndex >= 0 ? hw.startDayIndex : null;
  const last = isNum(hw.endDayIndex) && hw.endDayIndex >= 0 ? hw.endDayIndex : null;
  const days = first != null && last != null ? risk.days.slice(first, last + 1) : [];
  const personal = days.reduce((top, d) => Math.max(top, d.level ?? 0), hw.level ?? 2);
  const todayIndex = m.hourRisk.dayIndex;
  const dayNumber = hw.ongoing && first != null ? todayIndex - first + 1 : null;
  const startLabel = fmt.dayLabel(hw.startTs, ctx.now);
  const endTs = hw.endTs - 1; // endTs is the start of the first day after the heatwave
  const title = hw.ongoing
    ? (dayNumber && dayNumber > 0 ? `Heatwave: day ${dayNumber} of ${hw.days}` : 'Heatwave under way')
    : `Heatwave from ${startLabel === 'Tomorrow' ? 'tomorrow' : startLabel}`;
  const peakDay = fmt.dayLabel(hw.peakTs, ctx.now);
  const peakWhen = peakDay === 'Today' || peakDay === 'Tomorrow' ? peakDay.toLowerCase() : `on ${fmt.weekdayLong(hw.peakTs)}`;
  const peak = isNum(hw.peakFeels) ? `feels like up to ${fmt.temp(hw.peakFeels)} ${peakWhen}` : '';
  const prepare = (m.advice.prepare ?? []).length > 0;
  return html`<section class="card today-heatwave risk-${clamp(personal, 2, 4)}" data-key="heatwave" aria-labelledby="today-heatwave-title">
    <div class="today-heatwave__head">
      <span class="icon-circle icon-circle--solid">${icon('flame', { size: 22 })}</span>
      <div class="today-heatwave__text">
        <h2 class="today-heatwave__title" id="today-heatwave-title">${title}</h2>
        <p class="today-heatwave__meta">${fmt.weekdayShort(hw.startTs)}, ${fmt.dateShort(hw.startTs)} – ${fmt.weekdayShort(endTs)}, ${fmt.dateShort(endTs)} · ${hw.days} days${peak ? ` · ${peak}` : ''}</p>
      </div>
    </div>
    ${days.length ? html`<ol class="today-heatwave__days" role="list" aria-label="Your risk on each heatwave day" style="--days: ${days.length}">
      ${days.map((d, i) => {
        const isToday = first + i === todayIndex;
        return html`<li class="today-heatwave__day risk-${d.level ?? 0}${isToday ? ' is-today' : ''}${first + i < todayIndex ? ' is-past' : ''}">
          <span class="today-heatwave__dow">${isToday ? 'Today' : fmt.weekdayShort(d.ts)}</span>
          <span class="today-heatwave__icon">${icon(levelIcon(d.level ?? 0), { size: 15 })}</span>
          <span class="today-heatwave__level">${levelLabel(d.level ?? 0)}</span>
        </li>`;
      })}
    </ol>` : ''}
    <div class="today-heatwave__actions">
      <a class="btn btn--sm btn--primary" href="#/people">${icon('users', { size: 16 })}<span>${prepare ? 'Get ready: set up check-ins' : 'Set up check-ins'}</span></a>
      <a class="btn btn--sm btn--secondary" href="#/plan">${icon('snowflake', { size: 16 })}<span>Plan cool places</span></a>
    </div>
  </section>`;
}

/* ================================================================================================
 * Markup — "Do this now" checklist
 * ============================================================================================== */

function checkItemMarkup(item, ctx, extra = false) {
  const id = `today-check-${item.id}`;
  const checked = safeIsChecked(ctx, item.id);
  const linkText = { '#/plan': 'Open Plan', '#/people': 'Open People', '#/learn/symptoms': 'Signs of heat illness' }[item.link]
    ?? (item.link ? 'Learn more' : '');
  return html`<li class="checklist__item today-action today-action--p${item.priority}${extra ? ' today-action--extra' : ''}" data-key="act-${item.id}">
    <input type="checkbox" id="${id}" data-action="check" data-item="${item.id}"${checked ? ' checked' : ''}>
    <div class="today-action__body">
      <label class="checklist__label" for="${id}">
        <span class="checklist__title">${item.title}</span>
        <span class="checklist__detail">${item.detail}</span>
      </label>
      ${item.priority === 1 || item.link ? html`<div class="checklist__meta">
        ${item.priority === 1 ? html`<span class="tag today-action__tag">Top priority</span>` : ''}
        ${item.link ? html`<a class="today-action__link" href="${item.link}">${linkText}${icon('chevron-right', { size: 14 })}</a>` : ''}
      </div>` : ''}
    </div>
    <span class="today-action__icon" aria-hidden="true">${icon(item.icon || 'check', { size: 18 })}</span>
  </li>`;
}

function safeIsChecked(ctx, id) {
  try {
    return Boolean(ctx.actions.isChecked(id));
  } catch {
    return false;
  }
}

function actionsMarkup(m) {
  const { advice, ctx } = m;
  const groups = [
    { key: 'now', title: null, items: advice.actions ?? [] },
    { key: 'tonight', title: 'Tonight', icon: 'moon', items: advice.tonight ? [advice.tonight] : [] },
    { key: 'prepare', title: 'Get ready', icon: 'calendar', items: advice.prepare ?? [] },
  ].filter((g) => g.items.length);
  const all = groups.flatMap((g) => g.items);
  const done = all.filter((item) => safeIsChecked(ctx, item.id)).length;
  const calm = (advice.context?.heatMax ?? 0) === 0 && (advice.context?.airMax ?? 0) === 0;
  const title = calm ? 'Good to know today' : 'Do this now';
  const hiddenCount = Math.max(0, (groups[0]?.key === 'now' ? groups[0].items.length : 0) - ACTIONS_SHOWN);
  return html`<section class="card today-actions${prefs.allActions ? ' is-expanded' : ''}" data-key="actions" aria-labelledby="today-actions-title">
    <div class="card__header">
      <h2 class="card__title" id="today-actions-title">${icon(calm ? 'check-circle' : 'list', { size: 20 })}${title}</h2>
      ${all.length ? html`<span class="card__actions today-actions__count${done === all.length ? ' is-done' : ''}">${done} of ${all.length} done</span>` : ''}
    </div>
    ${all.length ? html`<div class="today-actions__progress" aria-hidden="true"><span style="--done: ${Math.round((done / all.length) * 100)}%"></span></div>` : ''}
    ${groups.map((g) => html`<div class="today-actions__group" data-key="group-${g.key}">
      ${g.title ? html`<h3 class="today-actions__subtitle">${icon(g.icon, { size: 16 })}${g.title}</h3>` : ''}
      <ul class="checklist" role="list" id="today-list-${g.key}">${g.items.map((item, i) => checkItemMarkup(item, ctx, g.key === 'now' && i >= ACTIONS_SHOWN))}</ul>
      ${g.key === 'now' && hiddenCount > 0 ? html`<button type="button" class="btn btn--ghost btn--sm today-actions__more" id="today-actions-more"
        data-action="more-actions" aria-expanded="${prefs.allActions ? 'true' : 'false'}" aria-controls="today-list-now">
        ${icon(prefs.allActions ? 'chevron-up' : 'chevron-down', { size: 16 })}<span>${prefs.allActions ? 'Show fewer' : `Show ${hiddenCount} more`}</span></button>` : ''}
    </div>`)}
    ${all.length === 0 ? html`<p class="muted">Nothing to do right now. HeatWise will flag any risky hours ahead.</p>` : ''}
    ${all.length > 0 && done === all.length ? html`<p class="today-actions__done" data-key="done">${icon('check-circle', { size: 18 })}<span>All done for now. Nice work — check back later today.</span></p>` : ''}
    <p class="today-actions__note">Ticks reset each day.</p>
  </section>`;
}

/* ================================================================================================
 * Markup — next hours timeline
 * ============================================================================================== */

const METRIC_OPTIONS = [
  { id: 'heat', label: 'Heat', icon: 'thermometer' },
  { id: 'air', label: 'Air', icon: 'air' },
  { id: 'uv', label: 'UV', icon: 'uv' },
];

function wantedHours() {
  return typeof matchMedia === 'function' && matchMedia(WIDE_QUERY).matches ? 36 : 24;
}

/** Hours shown and the timeline options for the current model. */
function timelineOptions(m) {
  const count = Math.max(1, Math.min(wantedHours(), m.total - m.nowIndex));
  const end = m.nowIndex + count - 1;
  const highlights = [];
  if (prefs.metric === 'heat') {
    const best = m.walk.window;
    const worst = Math.max(...m.risk.hours.slice(m.nowIndex, end + 1).map((h) => h.level ?? 0));
    // Only worth pointing at when it is meaningfully safer than the riskiest hours on screen.
    if (best && worst >= 2 && best.level < worst && best.startIndex <= end) {
      highlights.push({ startIndex: best.startIndex, endIndex: best.endIndex, label: 'Best time out' });
    }
  }
  return {
    bundle: m.bundle, risk: m.risk, fmt: m.fmt, startIndex: m.nowIndex, count, nowIndex: m.nowIndex,
    metric: prefs.metric, highlights, height: count > 24 ? 200 : 190,
  };
}

function timelineMarkup(m, options) {
  return html`<section class="card today-timeline" data-key="timeline" aria-labelledby="today-timeline-title">
    <div class="card__header today-timeline__header">
      <h2 class="card__title" id="today-timeline-title">${icon('clock', { size: 20 })}Next ${options.count === 1 ? 'hour' : `${options.count} hours`}</h2>
      <div class="segmented today-metric" role="radiogroup" aria-label="Show on the timeline">
        ${METRIC_OPTIONS.map((opt) => {
          const on = prefs.metric === opt.id;
          return html`<button type="button" role="radio" id="today-metric-${opt.id}" data-action="metric" data-id="${opt.id}"
            aria-checked="${on ? 'true' : 'false'}" tabindex="${on ? '0' : '-1'}">${icon(opt.icon, { size: 16 })}<span>${opt.label}</span></button>`;
        })}
      </div>
    </div>
    <div class="today-timeline__chart" id="today-timeline" data-morph-skip></div>
  </section>`;
}

/* ================================================================================================
 * Markup — stat tiles
 * ============================================================================================== */

function tile({ key, iconName, label, value, unit = '', status = null, tone = null, sub = '', extra = '', tag = '', valueTone = false }) {
  return html`<article class="today-tile" data-key="tile-${key}">
    <h3 class="today-tile__label">${icon(iconName, { size: 16 })}<span>${label}</span></h3>
    <p class="today-tile__value${valueTone && tone != null ? ` today-tile__value--tone risk-${tone}` : ''}"><span class="today-tile__num">${value}</span>${unit ? html`<span class="today-tile__unit">${unit}</span>` : ''}</p>
    ${status ? html`<p class="today-tile__status"><span class="today-pill${tone == null ? '' : ` risk-${tone}`}">${status}</span>${tag ? html`<span class="tag today-tile__tag">${tag}</span>` : ''}</p>` : ''}
    ${sub ? html`<p class="today-tile__sub">${sub}</p>` : ''}
    ${extra}
  </article>`;
}

function airTile(m) {
  const { fmt, point, risk, nowIndex } = m;
  const aqi = isNum(point.aqi) ? Math.round(point.aqi) : null;
  if (aqi == null) {
    return tile({ key: 'air', iconName: 'air', label: 'Air quality', value: '–', status: 'No data',
      sub: 'No air-quality forecast for this hour.' });
  }
  const cat = aqiCategory(aqi);
  const pollutant = POLLUTANT_LABELS[point.aqiPollutant];
  // Worse later today?
  const [, end] = todayRange(risk, nowIndex);
  let worst = null;
  for (let i = nowIndex + 1; i <= end; i++) {
    const v = m.bundle.hours[i]?.aqi;
    if (isNum(v) && (!worst || v > worst.aqi)) worst = { aqi: v, ts: m.bundle.hours[i].ts };
  }
  const worse = worst && aqiCategory(worst.aqi).index > cat.index;
  const sub = worse
    ? `Up to ${fmt.number(Math.round(worst.aqi))} around ${fmt.time(worst.ts)}.`
    : pollutant ? `Mostly ${pollutant}.` : 'US Air Quality Index.';
  return tile({ key: 'air', iconName: 'air', label: 'Air quality', value: fmt.number(aqi), unit: 'AQI',
    status: cat.label, tone: aqiTone(aqi), sub });
}

function uvTile(m) {
  const { fmt, point, risk, nowIndex, bundle } = m;
  const [, end] = todayRange(risk, nowIndex);
  const dayStart = isNum(m.day?.startIndex) ? m.day.startIndex : nowIndex;
  let max = null;
  let spanStart = null;
  let spanEnd = null;
  for (let i = dayStart; i <= end; i++) {
    const uv = bundle.hours[i]?.uv;
    if (!isNum(uv)) continue;
    max = Math.max(max ?? 0, uv);
    if (uv >= 3 && i >= nowIndex) {
      if (spanStart == null) spanStart = bundle.hours[i].ts;
      spanEnd = bundle.hours[i].ts + HOUR_MS;
    }
  }
  if (!isNum(point.uv) && max == null) {
    return tile({ key: 'uv', iconName: 'uv', label: 'UV index', value: '–', status: 'No data', sub: 'No UV forecast for today.' });
  }
  const cat = uvCategory(isNum(point.uv) ? point.uv : 0);
  let sub;
  if (spanStart != null) {
    const nowTs = point.ts ?? m.ctx.now;
    sub = spanStart <= nowTs ? `Protect your skin until ${fmt.time(spanEnd)}.` : `Protect your skin ${fmt.timeRange(spanStart, spanEnd)}.`;
  } else {
    sub = 'No sun protection needed for the rest of today.';
  }
  if (max != null) sub = `Today's max ${uvText(max, fmt)}. ${sub}`;
  return tile({ key: 'uv', iconName: 'uv', label: 'UV index', value: uvText(point.uv, fmt), status: cat.label,
    tone: cat.index, sub });
}

function tonightTile(m) {
  const { fmt, advice, ctx } = m;
  const low = advice.context?.tonightMin;
  if (!isNum(low)) {
    return tile({ key: 'tonight', iconName: 'moon', label: 'Tonight', value: '–', status: 'No data',
      sub: 'No forecast for tonight yet.' });
  }
  const noAc = ctx.profile?.homeCooling !== 'ac';
  let relief;
  if (low < 20) relief = { status: 'Good relief', tone: 0, sub: 'Cool enough for your body to recover overnight.' };
  else if (low < 24) relief = { status: 'Some relief', tone: 1, sub: 'A mild night. Open windows once it is cooler outside.' };
  else relief = { status: 'Little relief', tone: noAc ? 3 : 2,
    sub: noAc ? 'A warm night. Without A/C, your body gets little rest from the heat.' : 'A warm night. Use your A/C to sleep cool.' };
  const num = fmt.tempNumber(low);
  return tile({ key: 'tonight', iconName: 'moon', label: 'Tonight’s low', value: fmt.number(num), unit: fmt.tempUnit,
    status: relief.status, tone: relief.tone, sub: relief.sub });
}

function heatStressTile(m) {
  const { fmt, hourRisk, risk, point } = m;
  const wbgt = hourRisk.wbgt;
  if (!isNum(wbgt)) {
    return tile({ key: 'wbgt', iconName: 'activity', label: 'Heat stress', value: '–', status: 'No data', tag: 'Estimate',
      sub: 'Not enough weather data for this hour.' });
  }
  const shift = (risk.profileSummary?.shift ?? 0) / 2;
  const lvl = wbgtLevel(wbgt, 'moderate', shift);
  const where = point.isDay === false ? 'in the shade' : 'in the sun';
  const num = fmt.tempNumber(wbgt);
  return tile({ key: 'wbgt', iconName: 'activity', label: 'Heat stress', tag: 'Estimate', value: fmt.number(num), unit: `${fmt.tempUnit} WBGT`,
    status: levelLabel(lvl), tone: lvl, sub: `${levelLabel(lvl)} risk for moderate exercise ${where}.` });
}

/** Local climate: how today's high compares with this place's normal highs for the date. */
function climateTile(m) {
  const { fmt, day, bundle } = m;
  const normals = bundle.normals;
  if (!normals || !day || !isNum(day.percentile) || !isNum(day.tempMax)) return '';
  const pct = day.percentile;
  const years = Array.isArray(normals.baseline) ? `${normals.baseline[0]}–${normals.baseline[1]}` : 'recent years';
  // Beating every day of the comparison years (±15 days of the date) is not an all-time record.
  const span = Array.isArray(normals.baseline) ? `in ${normals.baseline[1] - normals.baseline[0] + 1} years` : 'in years';
  const season = seasonPhrase(fmt, day.ts ?? m.point.ts);
  const record = pct >= 100;
  // Warm colours and "hotter" only when the day is actually hot; a mild winter day is just "warmer".
  const hot = (day.heatLevel ?? 0) >= 1;
  const tone = hot ? ({ typical: 0, warm: 1, 'hot for here': 2, unusual: 3, 'very unusual': 3, record: 4 }[day.anomaly] ?? 0) : null;
  const words = (hot
    ? { typical: 'Typical', warm: 'Warm', 'hot for here': 'Hot for here', unusual: 'Unusual heat',
      'very unusual': 'Very unusual heat', record: `Hottest ${span}` }
    : { typical: 'Typical', warm: 'Mild for the season', 'hot for here': 'Warm for the season', unusual: 'Unusually warm',
      'very unusual': 'Unusually warm', record: `Warmest ${span}` })[day.anomaly] ?? 'Typical';
  const comparative = hot ? 'hotter' : 'warmer';
  const sentence = record
    ? `Today's high of ${fmt.temp(day.tempMax)} is ${comparative} than any ${season} day here in ${years}.`
    : `Today's high of ${fmt.temp(day.tempMax)} is ${comparative} than ~${Math.min(99, Math.round(pct))}% of ${season} days here (${years}).`;
  const markClass = tone == null ? 'is-neutral' : `risk-${tone}`;

  // Mini range chart: typical range (p25–p75) and the usual spread (p10–max) with today's high marked.
  const normalsDay = normals.tmax?.[dayOfYear(day.date)] ?? null;
  let chart = '';
  if (normalsDay && ['p10', 'p25', 'p75', 'max'].every((k) => isNum(normalsDay[k]))) {
    const lo = Math.min(normalsDay.p10, day.tempMax) - 1.5;
    const hi = Math.max(normalsDay.max, day.tempMax) + 1.5;
    const pos = (v) => `${(((v - lo) / (hi - lo)) * 100).toFixed(1)}%`;
    chart = html`<div class="today-climate" aria-hidden="true">
      <div class="today-climate__track" style="--a: ${pos(normalsDay.p10)}; --b: ${pos(normalsDay.max)}; --c: ${pos(normalsDay.p25)}; --d: ${pos(normalsDay.p75)}">
        <span class="today-climate__spread"></span><span class="today-climate__typical"></span>
        <span class="today-climate__mark ${markClass}" style="--x: ${pos(day.tempMax)}"></span>
      </div>
      <div class="today-climate__legend"><span><i class="today-climate__key"></i>Typical ${fmt.temp(normalsDay.p25, { unit: false })}–${fmt.temp(normalsDay.p75)}</span><span><i class="today-climate__key today-climate__key--today ${markClass}"></i>Today ${fmt.temp(day.tempMax)}</span></div>
    </div>`;
  }
  return tile({ key: 'climate', iconName: 'chart-bar', label: 'For this place and season', value: words,
    sub: sentence, extra: chart, tone, valueTone: true });
}

/** 0–364 day-of-year index, matching climate.js (Feb 29 counts as Feb 28). */
function dayOfYear(dateKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey ?? ''));
  if (!match) return -1;
  const starts = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const month = Number(match[2]);
  const dayNum = Number(match[3]);
  if (month === 2 && dayNum === 29) return 58;
  return starts[month - 1] + dayNum - 1;
}

function tilesMarkup(m) {
  return html`<section class="today-tiles" data-key="tiles" aria-labelledby="today-tiles-title">
    <h2 class="today-section-title" id="today-tiles-title">At a glance</h2>
    <div class="today-tiles__grid">
      ${airTile(m)}${uvTile(m)}${tonightTile(m)}${heatStressTile(m)}${climateTile(m)}
    </div>
  </section>`;
}

/* ================================================================================================
 * Markup — quick plan, check-ins, replay promo, footer
 * ============================================================================================== */

/** True when every waking hour left today (5 am–10 pm) is Low for heat and air. */
function calmRestOfDay(m) {
  const [, end] = todayRange(m.risk, m.nowIndex);
  for (let i = m.nowIndex; i <= end; i++) {
    const hour = m.fmt.parts(m.bundle.hours[i]?.ts)?.hour;
    if (hour == null || hour < 5 || hour >= 22) continue;
    const r = m.risk.hours[i];
    if ((r?.heatLevel ?? 0) > 0 || (r?.airLevel ?? 0) > 0) return false;
  }
  return true;
}

function planMarkup(m) {
  const { fmt, ctx, walk } = m;
  const w = walk.window;
  let body;
  if (w && calmRestOfDay(m)) {
    body = html`<p class="today-plan__when"><span class="today-plan__day">${riskBadge(0, { size: 'sm' })}</span><span class="today-plan__range">Any time today</span></p>
      <p class="today-plan__meta"><span>Low risk for the rest of the day.</span></p>`;
  } else if (w) {
    const dayWord = fmt.dayLabel(w.startTs, ctx.now);
    body = html`<p class="today-plan__when"><span class="today-plan__day">${dayWord}</span><span class="today-plan__range">${fmt.timeRange(w.startTs, w.endTs)}</span></p>
      <p class="today-plan__meta">${riskBadge(w.level, { size: 'sm' })}<span>Feels like up to ${fmt.temp(w.maxFeels)}</span></p>
      ${walk.noSafeWindow ? html`<p class="today-plan__warn">${icon('alert-triangle', { size: 16 })}<span>Even the best hour is risky. Choose an indoor option if you can.</span></p>` : ''}`;
  } else {
    body = html`<p class="today-plan__empty">No forecast hours left to plan with.</p>`;
  }
  return html`<section class="card today-plan" data-key="plan" aria-labelledby="today-plan-title">
    <h2 class="card__title" id="today-plan-title">${icon('walk', { size: 20 })}Best time for a walk</h2>
    ${body}
    <a class="btn btn--secondary btn--sm today-card-link" href="#/plan"><span>Plan other activities</span>${icon('chevron-right', { size: 16 })}</a>
  </section>`;
}

function peopleMarkup(m) {
  const { ctx, fmt, bundle, hourRisk } = m;
  const people = Array.isArray(ctx.people) ? ctx.people.filter((p) => p && typeof p === 'object' && p.id) : [];
  if (!people.length) {
    return html`<section class="card today-people today-people--empty" data-key="people" aria-labelledby="today-people-title">
      <h2 class="card__title" id="today-people-title">${icon('users', { size: 20 })}Check on others</h2>
      <p class="today-people__lead">In British Columbia's 2021 heat dome, 98% of the people who died were indoors and 56% lived alone.</p>
      <p class="muted text-s">Add an older neighbour or relative and HeatWise will tell you when to check on them.</p>
      <a class="btn btn--secondary btn--sm today-card-link" href="#/people">${icon('plus', { size: 16 })}<span>Add someone to check on</span></a>
    </section>`;
  }
  const dayIndex = hourRisk.dayIndex;
  const rows = people.map((person) => {
    const risk = personRisk(bundle, person, ctx);
    const level = normalizeLevel(risk?.days?.[dayIndex]?.level) ?? 0;
    const checkins = checkinsFor(ctx, person); // in a replay: practice check-ins, shared with People
    const last = checkins.length ? Math.max(...checkins) : null;
    return { person, level, last };
  }).sort((a, b) => b.level - a.level);
  const shown = rows.slice(0, 3);
  const relation = { neighbour: 'Neighbour', family: 'Family', friend: 'Friend', client: 'Client' };
  return html`<section class="card today-people" data-key="people" aria-labelledby="today-people-title">
    <div class="card__header">
      <h2 class="card__title" id="today-people-title">${icon('users', { size: 20 })}Check-ins today</h2>
      <a class="card__actions today-people__all" href="#/people">All people${icon('chevron-right', { size: 14 })}</a>
    </div>
    <ul class="today-people__list" role="list">
      ${shown.map(({ person, level, last }) => {
        // The same schedule as People: their usual times from High, plus one extra check from Very high.
        const times = listSentence(usualTimes(person).map((t) => clockLabel(t, fmt.hour12)));
        const extra = level >= 3 ? extraCheckTime(person.checkTimes) : null;
        const advice = level >= 2
          ? `Check ${times ? `at ${times}` : 'twice today'}${extra ? `, plus an extra check at ${clockLabel(extra, fmt.hour12)}` : ''}`
          : 'No extra check-ins needed';
        const firstName = String(person.name ?? '').trim().split(/\s+/)[0] || 'Someone';
        return html`<li class="today-person" data-key="person-${person.id}">
          <span class="today-person__avatar risk-${level}" aria-hidden="true">${firstName.charAt(0).toUpperCase()}</span>
          <div class="today-person__body">
            <p class="today-person__name">${person.name}<span class="today-person__relation">${relation[person.relation] ?? ''}</span></p>
            <p class="today-person__meta">${riskBadge(level, { size: 'sm', text: `${levelLabel(level)} for them` })}</p>
            <p class="today-person__advice">${advice}. <span class="today-person__last">${last ? `Last check-in ${fmt.relative(last, m.isReplay ? ctx.now : Date.now())}.` : 'No check-ins yet.'}</span></p>
          </div>
          <button type="button" class="btn btn--sm btn--secondary today-person__btn" data-action="checkin" data-id="${person.id}"
            aria-label="Mark checked in: ${person.name}">${icon('check', { size: 16 })}<span>Mark checked in</span></button>
        </li>`;
      })}
    </ul>
    ${rows.length > shown.length ? html`<p class="today-people__more"><a href="#/people">and ${rows.length - shown.length} more</a></p>` : ''}
  </section>`;
}

function promoMarkup(m) {
  if (m.isReplay) return '';
  const preset = (Array.isArray(REPLAY_PRESETS) ? REPLAY_PRESETS : []).find((p) => p.id === DEMO_REPLAY);
  return html`<section class="card today-promo" data-key="promo" aria-labelledby="today-promo-title">
    <span class="today-promo__art" aria-hidden="true">${icon('history', { size: 120 })}</span>
    <div class="today-promo__text">
      <p class="today-promo__eyebrow">${icon('history', { size: 14 })}Heatwave replay</p>
      <h2 class="today-promo__title" id="today-promo-title">See HeatWise in a real heatwave</h2>
      <p class="today-promo__body">Replay ${preset ? `the ${preset.title} (${preset.dateLabel})` : 'a real heatwave'} hour by hour, with your profile.</p>
    </div>
    <div class="today-promo__actions">
      <button type="button" class="btn btn--primary today-promo__play" data-action="start-replay" data-id="${DEMO_REPLAY}">${icon('play', { size: 18 })}<span>Play the replay</span></button>
      <a class="btn btn--ghost today-promo__all" href="#/replay"><span>All replays</span>${icon('chevron-right', { size: 16 })}</a>
    </div>
  </section>`;
}

function footerMarkup(m) {
  const { ctx, bundle, fmt } = m;
  if (m.isReplay) {
    const preset = (Array.isArray(REPLAY_PRESETS) ? REPLAY_PRESETS : []).find((p) => p.id === ctx.session?.replay?.presetId);
    return html`<p class="today-foot" data-key="foot">${icon('history', { size: 16 })}
      <span>Historical data for ${preset?.dateLabel ?? 'this event'} (ERA5 reanalysis and CAMS air quality, via Open-Meteo), run through the same engine as the live forecast.</span>
      <button type="button" class="link-button" data-action="exit-replay">Exit replay</button></p>`;
  }
  const loading = ctx.session?.status === 'loading';
  const fetched = bundle.fetchedAt;
  return html`<p class="today-foot" data-key="foot">${icon('clock', { size: 16 })}
    <span>${loading ? 'Updating the forecast…' : html`Updated <span data-relative-ts="${fetched ?? ''}">${isNum(fetched) ? fmt.relative(fetched, Date.now()) : 'recently'}</span>`}</span>
    <span aria-hidden="true">·</span>
    <button type="button" class="link-button" id="today-refresh" data-action="refresh" aria-disabled="${loading ? 'true' : 'false'}">Refresh</button>
    <span aria-hidden="true">·</span>
    <span>Forecast: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a></span></p>`;
}

/* ================================================================================================
 * Whole view
 * ============================================================================================== */

/** True when every hour on the timeline is Low and no heatwave is coming: nothing on screen needs attention. */
function calmOnScreen(m, tlOptions) {
  if (m.risk.heatwave) return false;
  return m.risk.hours.slice(tlOptions.startIndex, tlOptions.startIndex + tlOptions.count).every((h) => h?.level === 0);
}

function readyMarkup(m, tlOptions) {
  // On a calm day the replay promo comes first in the lower part, not below a screen of green charts.
  // (The markup itself moves, so the reading and keyboard order match what is on screen.)
  const promoFirst = calmOnScreen(m, tlOptions);
  return html`<div class="today-layout" data-key="layout">
      <div class="today-lead" data-key="lead">${heroMarkup(m)}${heatwaveMarkup(m)}</div>
      <div class="today-side" data-key="side">${actionsMarkup(m)}</div>
      <div class="today-rest" data-key="rest">
        ${promoFirst ? promoMarkup(m) : ''}
        ${timelineMarkup(m, tlOptions)}
        ${tilesMarkup(m)}
        <div class="today-duo" data-key="duo">${planMarkup(m)}${peopleMarkup(m)}</div>
        ${promoFirst ? '' : promoMarkup(m)}
      </div>
    </div>
    ${footerMarkup(m)}`;
}

/** Build (or morph) the view for ctx. Returns the model when the view is ready, else null. */
function paint(root, ctx) {
  const status = dataStatus(ctx);
  let model = null;
  let markup;
  let tlOptions = null;
  if (status === 'ready') {
    model = buildModel(ctx);
    tlOptions = timelineOptions(model);
    markup = readyMarkup(model, tlOptions);
  } else {
    markup = statusMarkup(status, ctx, {
      title: 'Today',
      intro: 'Your heat and air-quality risk right now, and what to do about it.',
      titleId: 'today-title',
    });
  }

  const mine = view.el && view.el.isConnected && view.el.parentNode === root;
  if (mine) {
    morphInto(view.el, markup);
  } else {
    teardown();
    setHTML(root, html`<div class="view view--today">${markup}</div>`);
    view.el = root.querySelector('.view--today');
  }
  view.el.dataset.state = status;
  view.el.dataset.mode = ctx.mode;
  if (status === 'loading') view.el.setAttribute('aria-busy', 'true');
  else view.el.removeAttribute('aria-busy');
  syncTimeline(tlOptions);
  if (model) announceLevelChange(model);
  return model;
}

/** Mount, update or remove the timeline chart to match the markup. */
function syncTimeline(options) {
  const host = view.el?.querySelector('#today-timeline') ?? null;
  if (view.timeline && (!host || view.timeline.host !== host || !view.timeline.host.isConnected)) {
    view.timeline.handle.destroy();
    view.timeline = null;
  }
  if (!host || !options) return;
  if (view.timeline) {
    view.timeline.handle.update(options);
  } else {
    view.timeline = { host, handle: mountTimeline(host, options) };
  }
}

/** In live mode, tell screen-reader users when the level changes while they are on the page. */
function announceLevelChange(m) {
  const key = `${m.level}|${m.driver}`;
  const previous = view.lastLevel;
  view.lastLevel = key;
  if (previous == null || previous === key) return;
  // Screen readers: the replay bar already announces replay level changes, so only do it live.
  if (!m.isReplay) announce(`Risk now ${levelLabel(m.level)}. ${m.advice.headline}.`);
  // Everyone else: the badge gives a short "pop" so a change catches the eye (no motion if reduced).
  const badge = view.el?.querySelector('.today-hero__top .risk-badge');
  if (badge) {
    badge.classList.remove('js-pop');
    void badge.offsetWidth; // restart the animation if it is still running
    badge.classList.add('js-pop');
    badge.addEventListener('animationend', () => badge.classList.remove('js-pop'), { once: true });
  }
}

function teardown() {
  view.timeline?.handle.destroy();
  view.timeline = null;
  view.el = null;
  view.wiredEl = null;
  view.lastLevel = null;
}

/* ================================================================================================
 * Events
 * ============================================================================================== */

function onClick(event) {
  const el = event.target instanceof Element ? event.target.closest('[data-action]') : null;
  const ctx = view.ctx;
  if (!el || !ctx || !view.el?.contains(el)) return;
  const action = el.dataset.action;
  if (el.getAttribute('aria-disabled') === 'true') return;
  if (handleCommonAction(action, el, ctx)) return;
  if (action === 'metric') {
    setMetric(el.dataset.id);
  } else if (action === 'more-actions') {
    prefs.allActions = !prefs.allActions;
    paint(view.el.parentNode, ctx);
  } else if (action === 'checkin') {
    const id = el.dataset.id;
    const person = (ctx.people ?? []).find((p) => p.id === id);
    if (ctx.mode === 'replay') {
      // As on People: in a replay a check-in is practice, kept in memory and never saved.
      const undo = addPracticeCheckin(id, ctx.now);
      paint(view.el.parentNode, ctx);
      const name = String(person?.name ?? '').trim().split(/\s+/)[0] || 'them';
      toast(`Practice check-in for ${name} recorded (replay only, not saved).`, {
        type: 'success',
        action: {
          label: 'Undo',
          onClick: () => {
            undo();
            if (view.el?.isConnected && view.ctx) paint(view.el.parentNode, view.ctx);
          },
        },
      });
      return;
    }
    ctx.actions.markCheckin(id);
    announce(`Check-in recorded${person ? ` for ${person.name}` : ''}.`);
  }
}

function onChange(event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || input.dataset.action !== 'check' || !view.ctx) return;
  view.ctx.actions.toggleChecklist(input.dataset.item, input.checked);
}

/** Radio-group keyboard pattern for the Heat / Air / UV switch. */
function onKeydown(event) {
  const radio = event.target instanceof Element ? event.target.closest('[data-action="metric"]') : null;
  if (!radio) return;
  const ids = METRIC_OPTIONS.map((o) => o.id);
  const at = ids.indexOf(radio.dataset.id);
  let next = null;
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = ids[(at + 1) % ids.length];
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = ids[(at - 1 + ids.length) % ids.length];
  else if (event.key === 'Home') next = ids[0];
  else if (event.key === 'End') next = ids[ids.length - 1];
  if (!next) return;
  event.preventDefault();
  setMetric(next);
  view.el?.querySelector(`#today-metric-${next}`)?.focus();
}

function onToggle(event) {
  if (event.target instanceof HTMLDetailsElement && event.target.id === 'today-why') prefs.whyOpen = event.target.open;
}

function setMetric(id) {
  if (!METRIC_OPTIONS.some((o) => o.id === id) || prefs.metric === id) return;
  prefs.metric = id;
  if (view.ctx && view.el) paint(view.el.parentNode, view.ctx);
}

/** Attach listeners once per render signal (the shell aborts the signal on every re-render). */
function wire(ctx) {
  const signal = ctx.signal;
  if (!view.el || (view.wiredSignal === signal && view.wiredEl === view.el)) return;
  view.wiredSignal = signal;
  view.wiredEl = view.el;
  const opts = signal ? { signal } : undefined;
  view.el.addEventListener('click', onClick, opts);
  view.el.addEventListener('change', onChange, opts);
  view.el.addEventListener('keydown', onKeydown, opts);
  view.el.addEventListener('toggle', onToggle, { capture: true, ...(opts ?? {}) });

  // 24 or 36 hours of timeline, following the window size.
  if (typeof matchMedia === 'function') {
    matchMedia(WIDE_QUERY).addEventListener?.('change', () => {
      if (view.ctx && view.el) paint(view.el.parentNode, view.ctx);
    }, opts);
  }

  // Keep "Updated 5 min ago" honest between hourly re-renders.
  const timer = setInterval(() => {
    const fmt = view.ctx?.fmt;
    view.el?.querySelectorAll('[data-relative-ts]').forEach((el) => {
      const ts = Number(el.getAttribute('data-relative-ts'));
      if (fmt && ts) el.textContent = fmt.relative(ts, Date.now());
    });
  }, 30 * 1000);
  signal?.addEventListener('abort', () => clearInterval(timer), { once: true });

  // If this render's signal aborts and no new render of this view follows, the view was unmounted.
  signal?.addEventListener('abort', () => {
    queueMicrotask(() => {
      if (view.signal === signal) teardown();
    });
  }, { once: true });
}

/* ================================================================================================
 * View interface (called by app.js)
 * ============================================================================================== */

/**
 * Render (or re-render in place) the Today view.
 * @param {HTMLElement} root the <main> element
 * @param {object} ctx view context from app.js
 */
export function render(root, ctx) {
  view.ctx = ctx;
  view.signal = ctx.signal;
  paint(root, ctx);
  wire(ctx);
}

/**
 * Fast path for replay ticks and the hourly tick: refresh hero, checklist, tiles and the timeline
 * in place (no rebuild, no flicker, focus kept).
 * @param {HTMLElement} root
 * @param {object} ctx
 */
export function update(root, ctx) {
  if (!view.el || !view.el.isConnected || view.el.parentNode !== root) {
    render(root, ctx);
    return;
  }
  view.ctx = ctx;
  view.signal = ctx.signal;
  paint(root, ctx);
  wire(ctx);
}
