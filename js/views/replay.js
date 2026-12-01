/**
 * HeatWise · views/replay.js — Heatwave replay.
 *
 * Two parts live here:
 *
 * 1. The #/replay page (render/update): a gallery of real historical events (REPLAY_PRESETS from
 *    js/replay.js). Each card loads its event in the background and draws a small hour-by-hour chart
 *    scored with the user's own profile, so "Peak for you" is personal before the replay even starts.
 *    Below the gallery: how replay works and notes about the data.
 *
 * 2. mountReplayBar(container, ctx): the compact player that app.js pins under the header while a
 *    replay runs (see syncReplayBar in app.js). The bar is built once and then patched on every
 *    update(ctx) (the shell calls it on every tick and render), so focus, hover and a drag in progress
 *    are never lost. It holds:
 *      play/pause · a big local clock · the level badge · a scrubber painted with the hour-by-hour risk
 *      colours, with a peak marker and day labels · jump to start, −1 h, +1 h, jump to peak ·
 *      speed 1×/2×/4× · Exit.
 *    Keyboard, anywhere in the bar: Space plays or pauses, ← and → step one hour.
 *    Screen readers hear level changes (at most one every few seconds while playing), never every tick.
 */
import {
  html, raw, setHTML, icon, riskBadge, levelLabel, normalizeLevel, announce, delegate, spinner,
} from '../ui.js';
import { REPLAY_PRESETS, getReplayPreset, loadReplay, formatReplayFact } from '../replay.js';
import { computeRisk, vulnerability, DEFAULT_PROFILE } from '../risk.js';
import { makeFormatter, resolveUnits, localParts } from '../format.js';
import { aqiCategory } from '../science.js';
import { placeLabel } from '../geo.js';
import { ATTRIBUTION } from '../api.js';

export const meta = { title: 'Heatwave replay' };

/* ================================================================================================
 * Shared constants & helpers
 * ============================================================================================== */

/** Playback speeds (app.js accepts exactly these). */
const SPEEDS = [1, 2, 4];

/** Fallback for session.replay.stepMs (app.js advances one replay hour every 900 ms at 1× speed). */
const STEP_MS = 900;

/** While playing, screen readers hear at most one level change every 3 seconds. */
const ANNOUNCE_GAP_MS = 3000;

/** The .risk-N scope classes (the bar wears the current one, so its glow and playhead match). */
const LEVEL_CLASSES = ['risk-0', 'risk-1', 'risk-2', 'risk-3', 'risk-4'];

/** Wording and icons for each kind of event. `metric` is what the gallery chart plots. */
const HAZARDS = {
  heat: { label: 'Heatwave', icon: 'thermometer', peakIcon: 'flame', metric: 'feels' },
  smoke: { label: 'Smoke', icon: 'air', peakIcon: 'air', metric: 'aqi' },
};

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const hazardInfo = (hazard) => HAZARDS[hazard] ?? HAZARDS.heat;
const presetList = () => (Array.isArray(REPLAY_PRESETS) ? REPLAY_PRESETS : []);

/** Round and clamp an hour index to 0 … n − 1. */
const clampIndex = (i, n) => Math.min(Math.max(0, Math.round(Number(i) || 0)), Math.max(0, n - 1));

/**
 * Run fn and return its result, or `fallback` if it throws or returns null/undefined.
 * Formatting problems must never break the page or the replay controls.
 */
function attempt(fn, fallback) {
  try {
    return fn() ?? fallback;
  } catch {
    return fallback;
  }
}

/** Set text only when it changed (avoids needless DOM work on every replay tick). */
function setText(el, text) {
  const value = String(text ?? '');
  if (el && el.textContent !== value) el.textContent = value;
}

/** Set (or remove, for null/false) an attribute only when it changed. */
function setAttr(el, name, value) {
  if (!el) return;
  if (value === null || value === undefined || value === false) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
    return;
  }
  const text = String(value);
  if (el.getAttribute(name) !== text) el.setAttribute(name, text);
}

/** The user's profile with every field present (state may predate a field). */
const fullProfile = (profile) => ({ ...DEFAULT_PROFILE, ...(profile ?? {}) });

/**
 * One line describing who the replays are scored for, e.g. { who: 'You', detail: 'Age 75+, Fan only' }.
 * @param {object} profile
 */
function profileSummary(profile) {
  const vul = attempt(() => vulnerability(profile), { factors: [] });
  const who = typeof profile?.name === 'string' && profile.name.trim() ? profile.name.trim() : 'You';
  const labels = (vul.factors ?? []).map((factor) => factor.label).filter(Boolean);
  return { who, detail: labels.length ? labels.join(', ') : 'no extra heat risk factors' };
}

/**
 * Local calendar days of a bundle as hour-index ranges, in the place's time zone.
 * @param {object[]} hours bundle.hours
 * @param {string} timeZone IANA zone, e.g. bundle.timezone
 * @returns {{ start: number, end: number, ts: number }[]}
 */
function daySegments(hours, timeZone) {
  const days = [];
  let key = null;
  (hours ?? []).forEach((hour, i) => {
    const dayKey = attempt(() => localParts(hour.ts, timeZone)?.dateKey, null);
    if (!days.length || dayKey !== key) {
      days.push({ start: i, end: i, ts: hour.ts });
      key = dayKey;
    } else {
      days[days.length - 1].end = i;
    }
  });
  return days;
}

/**
 * CSS gradient with one colour band per run of equal risk levels. Band edges sit halfway between
 * hours, so hour i is centred exactly where the scrubber puts value i.
 * @param {(number|null)[]} levels one entry per hour
 * @returns {string}
 */
function levelGradient(levels) {
  const n = levels.length;
  const colour = (level) => (level === null ? 'var(--rb-none)' : `var(--risk-${level})`);
  if (n === 0) return 'none';
  if (n === 1) return colour(levels[0]);
  const step = 100 / (n - 1);
  const stops = [];
  let runStart = 0;
  for (let i = 1; i <= n; i += 1) {
    if (i < n && levels[i] === levels[runStart]) continue;
    const from = Math.max(0, (runStart - 0.5) * step);
    const to = Math.min(100, (i - 0.5) * step);
    stops.push(`${colour(levels[runStart])} ${from.toFixed(3)}% ${to.toFixed(3)}%`);
    runStart = i;
  }
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}

/** The event's peak hour: the one the replay file names, else the worst (then hottest) hour. */
function findPeakIndex(bundle, risk) {
  const n = bundle?.hours?.length ?? 0;
  const given = Number(bundle?.replay?.peakIndex);
  if (Number.isInteger(given) && given >= 0 && given < n) return given;
  let best = -1;
  let bestScore = -Infinity;
  for (let i = 0; i < n; i += 1) {
    const hour = risk?.hours?.[i];
    const score = (hour?.level ?? 0) * 1000 + (isNum(hour?.feelsLike) ? hour.feelsLike : 0);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

/* ================================================================================================
 * Gallery page (#/replay)
 * ============================================================================================== */

const eventFormatters = new Map();

/**
 * Formatter for an event card: the event's own time zone, and the units the replay itself will
 * show (the user's setting; 'auto' follows the event's country, exactly like the replay screens).
 */
function eventFormatter(ctx, place) {
  const units = attempt(() => resolveUnits(ctx.settings?.units ?? 'auto', place?.countryCode ?? null), 'metric');
  const hour12 = Boolean(ctx.fmt?.hour12);
  const timeZone = place?.timezone || 'UTC';
  const key = `${units}|${hour12}|${timeZone}`;
  if (!eventFormatters.has(key)) {
    eventFormatters.set(key, attempt(() => makeFormatter({ units, hour12, timeZone }), makeFormatter()));
  }
  return eventFormatters.get(key);
}

/* ------------------------------------------------------------------------------------------------
 * Background previews: load each event and score it with the user's profile
 * ---------------------------------------------------------------------------------------------- */

const previewJobs = new Map(); // key → Promise<Preview>
const previewResults = new Map(); // key → Preview (ready to render synchronously on the next render)

const previewKey = (presetId, profile) => `${presetId}|${JSON.stringify(profile)}`;

/**
 * Score an event for one profile: the per-hour levels and values the card chart needs.
 * @returns {{ n, levels, values, metric, peakIndex, peakLevel, peakLevelIndex, highHours, dayStarts }}
 */
function scoreEvent(bundle, preset, profile) {
  const hours = bundle.hours;
  const n = hours.length;
  const start = clampIndex(bundle.replay?.startIndex ?? 0, n);
  const risk = computeRisk(bundle, profile, { now: hours[start].ts });
  const metric = hazardInfo(preset.hazard).metric;
  const levels = hours.map((_, i) => normalizeLevel(risk.hours?.[i]?.level));
  const values = hours.map((hour, i) => (metric === 'aqi' ? hour.aqi : risk.hours?.[i]?.feelsLike));
  let peakLevel = null;
  let peakLevelIndex = -1;
  let highHours = 0;
  levels.forEach((level, i) => {
    if (level === null) return;
    if (peakLevel === null || level > peakLevel) {
      peakLevel = level;
      peakLevelIndex = i;
    }
    if (level >= 2) highHours += 1;
  });
  const dayStarts = daySegments(hours, bundle.timezone || preset.place?.timezone).slice(1).map((day) => day.start);
  const peakIndex = findPeakIndex(bundle, risk);
  return {
    n, levels, values, metric, peakIndex, peakTs: hours[peakIndex]?.ts ?? null, peakLevel, peakLevelIndex, highHours, dayStarts,
  };
}

/** After a failed load (offline, damaged file), wait this long before trying again. */
const PREVIEW_RETRY_MS = 20 * 1000;

/** Load + score an event once per profile (shared by every render of the gallery). */
function getPreview(preset, profile) {
  const key = previewKey(preset.id, profile);
  if (!previewJobs.has(key)) {
    const job = loadReplay(preset.id).then((bundle) => {
      const preview = scoreEvent(bundle, preset, profile);
      previewResults.set(key, preview);
      return preview;
    });
    job.catch((err) => {
      console.warn(`HeatWise: replay preview for ${preset.id} is unavailable`, err);
      setTimeout(() => previewJobs.delete(key), PREVIEW_RETRY_MS);
    });
    previewJobs.set(key, job);
  }
  return previewJobs.get(key);
}

/* ------------------------------------------------------------------------------------------------
 * Card pieces
 * ---------------------------------------------------------------------------------------------- */

/**
 * The small hour-by-hour chart: one bar per hour, height = feels-like (or AQI for smoke), colour =
 * the user's risk level that hour. Built from numbers only, so raw() is safe here.
 */
function miniChartSvg(preview) {
  const { n, values, levels, dayStarts } = preview;
  const finite = values.filter(isNum);
  if (!n || !finite.length) return '';
  const height = 48;
  const top = Math.max(...finite);
  const bottom = preview.metric === 'aqi' ? 0 : Math.min(...finite);
  const span = Math.max(1, top - bottom);
  const bars = values.map((value, i) => {
    const x = (i + 0.14).toFixed(2);
    if (!isNum(value)) return `<rect class="rm-bar rm-bar--none" x="${x}" y="${height - 2}" width="0.72" height="2"/>`;
    const h = 3 + ((value - bottom) / span) * (height - 5);
    return `<rect class="rm-bar rm-bar--${levels[i] ?? 'none'}" x="${x}" y="${(height - h).toFixed(2)}" width="0.72" height="${h.toFixed(2)}"/>`;
  });
  const days = dayStarts.map((i) => `<line class="rm-day" x1="${i}" x2="${i}" y1="0" y2="${height}" vector-effect="non-scaling-stroke"/>`);
  return raw(`<svg class="replay-mini__svg" viewBox="0 0 ${n} ${height}" preserveAspectRatio="none" aria-hidden="true" focusable="false">${days.join('')}${bars.join('')}</svg>`);
}

/**
 * The tinted top of a card: hazard chip, "Peak for you" badge and the chart (or a placeholder).
 * @param {object} preset
 * @param {object|undefined|null} preview undefined = still loading, null = unavailable
 * @param {object} f the event's formatter
 */
function visualMarkup(preset, preview, f) {
  const hazard = hazardInfo(preset.hazard);
  const chip = html`<span class="replay-card__hazard">${icon(hazard.icon, { size: 16 })}${hazard.label}</span>`;

  if (preview === undefined) {
    return html`<div class="replay-card__visual-top">${chip}</div>
      <div class="replay-mini replay-mini--loading" aria-hidden="true"></div>
      <p class="replay-mini__caption" aria-hidden="true">&nbsp;</p>`;
  }
  if (preview === null) {
    return html`<div class="replay-card__visual-top">${chip}</div>
      <div class="replay-mini replay-mini--empty" aria-hidden="true">${icon(hazard.icon, { size: 36 })}</div>
      <p class="replay-mini__caption">Preview unavailable right now. The replay itself may still work.</p>`;
  }

  const peakLabel = levelLabel(preview.peakLevel);
  const peakTime = preview.peakTs ? attempt(() => f.dateTime(preview.peakTs), '') : '';
  const highText = preview.highHours > 0
    ? `${preview.highHours} h at High or above`
    : 'no hours at High or above';
  const left = preview.peakIndex >= 0 ? Math.min(94, Math.max(6, ((preview.peakIndex + 0.5) / preview.n) * 100)) : null;
  const chartLabel = `Hour-by-hour risk for your profile: up to ${peakLabel}, with ${preview.highHours} hours at High or above.${peakTime ? ` The event peaked ${peakTime}.` : ''}`;
  return html`<div class="replay-card__visual-top">
      ${chip}
      <span class="replay-card__peak"><span class="replay-card__peak-label">Peak for you</span>${riskBadge(preview.peakLevel, { size: 'sm' })}</span>
    </div>
    <div class="replay-mini" role="img" aria-label="${chartLabel}">
      ${miniChartSvg(preview)}
      ${left === null ? '' : html`<span class="replay-mini__peak" style="left: ${left.toFixed(2)}%" aria-hidden="true">${icon(hazard.peakIcon, { size: 12 })}Peak</span>`}
    </div>
    <p class="replay-mini__caption">${icon('user', { size: 13 })}<span>Your profile: ${highText}</span></p>`;
}

/** Peak stats in the units the replay will use. Smoke events lead with air quality. */
function statsFor(preset, f) {
  const stats = preset.stats ?? {};
  const aqi = isNum(stats.peakAqi) ? Math.round(stats.peakAqi) : null;
  const air = {
    label: 'Worst air',
    value: aqi === null ? '–' : String(aqi),
    unit: aqi === null ? '' : 'AQI',
    sub: aqi === null ? 'No data' : attempt(() => aqiCategory(aqi)?.label, ''),
  };
  const hottest = { label: 'Hottest', value: attempt(() => f.temp(stats.peakTemp), '–'), unit: '', sub: 'Air temperature' };
  const feels = { label: 'Feels like', value: attempt(() => f.temp(stats.peakFeels), '–'), unit: '', sub: 'Heat and humidity' };
  return preset.hazard === 'smoke' ? [air, hottest, feels] : [hottest, feels, air];
}

/** One event card. */
function cardMarkup(preset, ctx, { active, featured, previewState }) {
  const f = eventFormatter(ctx, preset.place);
  const titleId = `replay-card-${preset.id}-title`;
  const where = attempt(() => placeLabel(preset.place, { short: true }), preset.place?.name ?? '');
  const facts = Array.isArray(preset.facts) ? preset.facts : [];
  const sources = Array.isArray(preset.sources) ? preset.sources : [];

  const tag = active
    ? html`<span class="tag tag--replay replay-card__tag">${icon('history', { size: 12 })}Now playing</span>`
    : featured ? html`<span class="tag tag--brand replay-card__tag">Start here</span>` : '';

  const action = active
    ? html`<a class="btn btn--primary replay-card__start" href="#/today">${icon('play', { size: 18 })}<span>Back to the replay<span class="visually-hidden">: ${preset.title}</span></span></a>
      <span class="replay-card__now">Now at <span class="num" data-replay-now>${attempt(() => ctx.fmt.dateTime(ctx.now), '')}</span></span>`
    : html`<button type="button" class="btn btn--primary replay-card__start" data-replay-start="${preset.id}">${icon('play', { size: 18 })}<span>Replay this event<span class="visually-hidden">: ${preset.title}</span></span></button>`;

  return html`<li class="replay-gallery__item">
    <article class="card replay-card replay-card--${preset.hazard === 'smoke' ? 'smoke' : 'heat'}${active ? ' is-active' : ''}" aria-labelledby="${titleId}">
      <div class="replay-card__visual" data-preview="${preset.id}">${visualMarkup(preset, previewState, f)}</div>
      <div class="replay-card__body">
        <p class="replay-card__meta">${tag}<span class="replay-card__where">${icon('map-pin', { size: 14 })}${where}</span><span class="replay-card__dates">${icon('calendar', { size: 14 })}${preset.dateLabel}</span></p>
        <h3 class="replay-card__title" id="${titleId}">${preset.title}</h3>
        <p class="replay-card__blurb">${preset.blurb}</p>
        <dl class="replay-card__stats">${statsFor(preset, f).map((stat) => html`<div class="replay-stat">
          <dt class="replay-stat__label">${stat.label}</dt>
          <dd class="replay-stat__value">${stat.value}${stat.unit ? html`<span class="replay-stat__unit">${stat.unit}</span>` : ''}</dd>
          <dd class="replay-stat__sub">${stat.sub}</dd>
        </div>`)}</dl>
        ${facts.length || sources.length ? html`<details class="details details--plain replay-card__facts" id="replay-facts-${preset.id}">
          <summary>Facts and sources${facts.length ? html` <span class="replay-card__count">${facts.length}</span>` : ''}</summary>
          <div class="replay-card__facts-body">
            ${facts.length ? html`<ul class="replay-facts">${facts.map((fact) => html`<li>${formatReplayFact(fact, f)}</li>`)}</ul>` : ''}
            ${sources.length ? html`<p class="replay-sources__title">Sources</p>
              <ul class="replay-sources" role="list">${sources.map((source) => html`<li><a href="${source.url}" target="_blank" rel="noopener noreferrer">${source.label}${icon('external-link', { size: 13 })}<span class="visually-hidden"> (opens in a new tab)</span></a></li>`)}</ul>` : ''}
          </div>
        </details>` : ''}
        <div class="replay-card__actions">${action}</div>
      </div>
    </article>
  </li>`;
}

/** "How replay works": three steps, whose profile is used, and the keyboard shortcuts. */
function howItWorksMarkup(ctx) {
  const profile = fullProfile(ctx.profile);
  const summary = profileSummary(profile);
  const onboarded = Boolean(ctx.state?.onboarded);
  const steps = [
    { icon: 'history', title: 'Real events, real data', text: 'Each replay is the real hour-by-hour weather, UV and air quality for that place and week, from Open-Meteo’s historical archives.' },
    { icon: 'shield', title: 'The same engine, using your profile', text: 'HeatWise runs the same engine on real historical data, hour by hour, using your profile, so you see the levels and advice you would have had.' },
    { icon: 'play', title: 'You control time', text: 'Play at 1×, 2× or 4×, step one hour at a time, or jump to the peak. Today, Plan, 7 days and People all follow the replay clock.' },
  ];
  return html`<section class="card replay-how" aria-labelledby="replay-how-title">
    <h2 class="replay-how__title" id="replay-how-title">How replay works</h2>
    <ol class="replay-steps" role="list">${steps.map((step, i) => html`<li class="replay-step">
      <span class="replay-step__icon" aria-hidden="true">${icon(step.icon, { size: 20 })}<span class="replay-step__num">${i + 1}</span></span>
      <div class="replay-step__text"><h3 class="replay-step__title">${step.title}</h3><p>${step.text}</p></div>
    </li>`)}</ol>
    <div class="replay-how__footer">
      <p class="replay-how__profile">${icon('user', { size: 18 })}<span>Replays are scored for <strong>${summary.who}</strong> · ${summary.detail}.</span>
        <a href="${onboarded ? '#/settings' : '#/welcome'}">${onboarded ? 'Edit profile' : 'Set up your profile'}</a></p>
      <p class="replay-how__keys">${icon('sliders', { size: 18 })}<span>Keyboard: in the replay bar, <kbd class="kbd">Space</kbd> plays or pauses and
        <kbd class="kbd"><span aria-hidden="true">←</span><span class="visually-hidden">Left arrow</span></kbd>
        <kbd class="kbd"><span aria-hidden="true">→</span><span class="visually-hidden">Right arrow</span></kbd> step one hour.</span></p>
    </div>
  </section>`;
}

/** Honest notes about the historical data. */
function dataNotesMarkup() {
  return html`<section class="card card--soft replay-notes" aria-labelledby="replay-notes-title">
    <h2 class="replay-notes__title" id="replay-notes-title">${icon('info', { size: 20 })}About the data</h2>
    <ul class="replay-notes__list">
      <li><strong>Weather</strong> is ERA5 reanalysis from Open-Meteo’s Historical Weather API: a model’s best reconstruction of every hour. <strong>UV</strong> comes from archived forecasts and <strong>air quality</strong> from the CAMS atmosphere model (Copernicus).</li>
      <li>Reanalysis and model data average over a wide area, so they are smoother than single weather stations or air monitors. Peaks can be lower than the records reported at the time. Where official records exist, each event’s facts give them.</li>
      <li>Comparisons with the local climate (like “hotter than most days here”) use the 10 years before each event.</li>
      <li>Open-Meteo has no air-quality model history for North America before August 2022, so the Pacific Northwest replay shows heat only.</li>
    </ul>
    <p class="replay-notes__attribution">${ATTRIBUTION}</p>
  </section>`;
}

/**
 * Render the gallery.
 * @param {HTMLElement} root the <main> element
 * @param {object} ctx view context from app.js
 */
export function render(root, ctx) {
  const presets = presetList();
  const profile = fullProfile(ctx.profile);
  const activeId = ctx.mode === 'replay' ? ctx.session?.replay?.presetId ?? null : null;

  const cards = presets.map((preset, i) => {
    const key = previewKey(preset.id, profile);
    return cardMarkup(preset, ctx, {
      active: preset.id === activeId,
      featured: !activeId && i === 0,
      previewState: previewResults.get(key), // undefined until loaded
    });
  });

  setHTML(root, html`<div class="view view--replay">
    <header class="page-header replay-header">
      <p class="page-header__eyebrow">${icon('history', { size: 14 })}Demo · no setup needed</p>
      <h1 tabindex="-1">Heatwave replay</h1>
      <p class="page-header__intro">Relive real heat and smoke events. HeatWise runs the same engine on real historical data, hour by hour, using your profile, so you can see when it would have warned you and what it would have told you to do.</p>
    </header>
    <section class="replay-gallery" aria-labelledby="replay-gallery-title">
      <h2 class="section-title" id="replay-gallery-title">Choose an event</h2>
      ${presets.length
        ? html`<ul class="replay-gallery__list" role="list">${cards}</ul>`
        : html`<div class="card"><p class="muted">No replays are available right now.</p></div>`}
    </section>
    ${howItWorksMarkup(ctx)}
    ${dataNotesMarkup()}
  </div>`);

  // Start an event. The shell navigates to Today when it is ready, which unmounts this page.
  delegate(root, 'click', '[data-replay-start]', async (event, button) => {
    if (button.getAttribute('aria-disabled') === 'true') return;
    const id = button.dataset.replayStart;
    const label = button.querySelector('span');
    const original = label ? label.innerHTML : '';
    button.setAttribute('aria-disabled', 'true');
    button.setAttribute('aria-busy', 'true');
    if (label) setHTML(label, html`${spinner()}Loading…<span class="visually-hidden"> ${getReplayPreset(id)?.title ?? ''}</span>`);
    const started = await attempt(() => ctx.actions.startReplay(id), Promise.resolve(false));
    if (!started && button.isConnected) {
      button.removeAttribute('aria-disabled');
      button.removeAttribute('aria-busy');
      if (label) label.innerHTML = original;
    }
  }, { signal: ctx.signal });

  hydratePreviews(root, ctx, presets, profile);
}

/** Fill in each card's chart once its event has been loaded and scored. */
function hydratePreviews(root, ctx, presets, profile) {
  presets.forEach((preset) => {
    if (previewResults.has(previewKey(preset.id, profile))) return;
    const paint = (preview) => {
      if (ctx.signal?.aborted) return;
      const slot = root.querySelector(`[data-preview="${CSS.escape(preset.id)}"]`);
      if (slot) setHTML(slot, visualMarkup(preset, preview, eventFormatter(ctx, preset.place)));
    };
    getPreview(preset, profile).then(paint, () => paint(null)); // getPreview logs the failure once
  });
}

/**
 * Fast path while a replay plays in the background: only the "Now at …" time changes.
 * @param {HTMLElement} root
 * @param {object} ctx
 */
export function update(root, ctx) {
  const now = root.querySelector('[data-replay-now]');
  if (now) setText(now, attempt(() => ctx.fmt.dateTime(ctx.now), ''));
}

/* ================================================================================================
 * Replay bar
 * ============================================================================================== */

/**
 * Mount the replay controls in `container` (the shell's slot in #app-banners).
 * @param {HTMLElement} container
 * @param {object} ctx view context; ctx.signal lasts until the bar is destroyed
 * @returns {{ update: (ctx: object) => void, destroy: () => void }}
 */
export function mountReplayBar(container, ctx) {
  if (!(container instanceof HTMLElement)) return { update() {}, destroy() {} };
  return createReplayBar(container, ctx);
}

/** Static skeleton of the bar. Everything that changes is filled in by update(). */
function barMarkup() {
  const speedOption = (speed) => html`<label class="rb-speed"><input type="radio" name="replay-bar-speed" value="${speed}"><span>${speed}×</span></label>`;
  return html`<section class="replay-bar risk-0" aria-label="Replay controls" tabindex="-1">
    <span class="replay-bar__glow" aria-hidden="true"></span>
    <div class="replay-bar__grid">
      <button type="button" class="replay-bar__play" id="replay-bar-play" data-rb="toggle">
        <span class="replay-bar__play-icon" data-rb-part="play-icon" aria-hidden="true"></span>
        <span class="replay-bar__play-text" data-rb-part="play-text">Play</span>
      </button>
      <div class="replay-bar__now">
        <p class="replay-bar__event">
          <span class="replay-bar__tag">${icon('history', { size: 14 })}Replay</span>
          <span class="replay-bar__title" data-rb-part="title"></span>
          <span class="replay-bar__where" data-rb-part="where"></span>
        </p>
        <div class="replay-bar__line">
          <p class="replay-bar__clock">
            <span class="replay-bar__date">${icon('history', { size: 13, className: 'replay-bar__date-icon' })}<span data-rb-part="date"></span></span>
            <span class="replay-bar__time" data-rb-part="time"></span>
          </p>
          <p class="replay-bar__status">
            <span class="replay-bar__badge" data-rb-part="badge"></span>
            <span class="replay-bar__reading" data-rb-part="reading"></span>
          </p>
        </div>
      </div>
      <div class="replay-bar__deck">
        <div class="replay-bar__scrubber rb-scrub">
          <input type="range" class="rb-scrub__input" id="replay-bar-scrubber" min="0" max="0" step="1" value="0"
            aria-label="Replay time" aria-describedby="replay-bar-scrub-hint">
          <div class="rb-scrub__rail" aria-hidden="true">
            <span class="rb-scrub__strip" data-rb-part="strip"></span>
            <span class="rb-scrub__ticks" data-rb-part="ticks"></span>
            <span class="rb-scrub__future"></span>
            <span class="rb-scrub__peak" data-rb-part="peak"></span>
            <span class="rb-scrub__head"></span>
          </div>
          <div class="rb-scrub__days" data-rb-part="days" aria-hidden="true"></div>
          <span class="visually-hidden" id="replay-bar-scrub-hint" data-rb-part="hint"></span>
        </div>
        <div class="replay-bar__transport" role="group" aria-label="Move through time">
          <button type="button" class="rb-btn rb-btn--icon-s" id="replay-bar-start" data-rb="start" title="Jump to the start">${icon('skip-back', { size: 18 })}<span class="rb-btn__text"><span class="visually-hidden">Jump to </span>Start</span></button>
          <button type="button" class="rb-btn" id="replay-bar-back" data-rb="back" title="Back one hour">−1 h</button>
          <button type="button" class="rb-btn" id="replay-bar-forward" data-rb="forward" title="Forward one hour">+1 h</button>
          <button type="button" class="rb-btn rb-btn--icon-s" id="replay-bar-peak" data-rb="peak" title="Jump to the peak"><span data-rb-part="peak-icon">${icon('flame', { size: 18 })}</span><span class="rb-btn__text"><span class="visually-hidden">Jump to </span>Peak</span></button>
        </div>
        <div class="replay-bar__speed" role="radiogroup" aria-label="Playback speed">${SPEEDS.map(speedOption)}</div>
        <button type="button" class="rb-btn replay-bar__speed-cycle" id="replay-bar-speed-cycle" data-rb="cycle-speed" title="Change playback speed"><span class="visually-hidden">Playback speed </span><span data-rb-part="speed">1×</span></button>
      </div>
      <button type="button" class="rb-btn replay-bar__exit" id="replay-bar-exit" data-rb="exit">${icon('x', { size: 18 })}<span class="replay-bar__exit-text">Exit</span><span class="visually-hidden"> replay</span></button>
    </div>
  </section>`;
}

/**
 * Build the bar and return its handle. All state lives in this closure.
 * @param {HTMLElement} container
 * @param {object} firstCtx
 */
function createReplayBar(container, firstCtx) {
  const signal = firstCtx.signal ?? undefined;
  const reduceMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

  let ctx = firstCtx;
  let bundle = null; // the bundle the static parts were built for
  let n = 0; // number of hours
  let startIndex = 0;
  let peakIndex = -1;
  let stripKey = '';
  let shownIndex = -1; // index shown by the previous update (for the playhead glide)
  let shown = {}; // last rendered values, to skip identical DOM writes
  let lastLevel; // level at the previous update (undefined until the first update)
  let spokenLevel; // level screen readers last heard
  let spokenAt = -Infinity; // performance.now() of the last announcement
  let announceTimer = null;
  let sliderMoved = false; // the slider speaks its own value, so skip the next level announcement
  let scrubbing = false;
  let resumeAfterScrub = false;

  setHTML(container, barMarkup());
  const root = container.querySelector('.replay-bar');
  const part = (name) => root.querySelector(`[data-rb-part="${name}"]`);
  const el = {
    title: part('title'),
    where: part('where'),
    playButton: root.querySelector('[data-rb="toggle"]'),
    playIcon: part('play-icon'),
    playText: part('play-text'),
    date: part('date'),
    time: part('time'),
    badge: part('badge'),
    reading: part('reading'),
    scrub: root.querySelector('.rb-scrub'),
    input: root.querySelector('.rb-scrub__input'),
    strip: part('strip'),
    ticks: part('ticks'),
    peak: part('peak'),
    days: part('days'),
    hint: part('hint'),
    start: root.querySelector('[data-rb="start"]'),
    back: root.querySelector('[data-rb="back"]'),
    forward: root.querySelector('[data-rb="forward"]'),
    peakButton: root.querySelector('[data-rb="peak"]'),
    peakIcon: part('peak-icon'),
    speedGroup: root.querySelector('.replay-bar__speed'),
    speedCycle: part('speed'),
  };

  /* ---------- reading the current state ---------- */

  const isPlaying = () => Boolean(ctx.session?.replay?.playing);
  const currentSpeed = () => (SPEEDS.includes(Number(ctx.session?.replay?.speed)) ? Number(ctx.session.replay.speed) : 1);
  const stepMs = () => (Number(ctx.session?.replay?.stepMs) > 0 ? Number(ctx.session.replay.stepMs) : STEP_MS);
  const currentIndex = () => clampIndex(ctx.nowIndex ?? 0, n);
  const hourRisk = (i) => ctx.risk?.hours?.[i] ?? null;
  const levelAt = (i) => normalizeLevel(hourRisk(i)?.level);
  const fmt = () => ctx.fmt;

  /** 'Mon, Jun 28' */
  const dateText = (ts) => attempt(() => `${fmt().weekdayShort(ts)}, ${fmt().dateShort(ts)}`, '');
  /** '3 pm' or '15:00' */
  const timeText = (ts) => attempt(() => fmt().time(ts), '');
  /** 'Monday, Jun 28, 3 pm' for screen readers */
  const spokenTime = (ts) => attempt(() => `${fmt().weekdayLong(ts)}, ${fmt().dateShort(ts)}, ${fmt().time(ts)}`, '');

  /** 'High risk' / 'High risk (air quality)' */
  function riskWords(i) {
    const level = levelAt(i);
    if (level === null) return 'No risk data';
    return `${levelLabel(level)} risk${hourRisk(i)?.driver === 'air' ? ' (air quality)' : ''}`;
  }

  /** Short reading next to the badge: feels-like for heat events, AQI first for smoke. */
  function readingText(i) {
    const hour = bundle.hours[i] ?? {};
    const feels = attempt(() => fmt().temp(hourRisk(i)?.feelsLike ?? hour.temp), '–');
    const aqi = isNum(hour.aqi) ? `AQI ${Math.round(hour.aqi)}` : null;
    if (bundle.replay?.hazard === 'smoke') return [aqi ?? 'AQI –', `Feels like ${feels}`].join(' · ');
    return [`Feels like ${feels}`, hourRisk(i)?.driver === 'air' ? aqi : null].filter(Boolean).join(' · ');
  }

  /* ---------- static parts (once per bundle) ---------- */

  function buildStatic() {
    bundle = ctx.bundle;
    n = bundle?.hours?.length ?? 0;
    const preset = attempt(() => getReplayPreset(bundle?.replay?.id ?? ctx.session?.replay?.presetId), null);
    const hazard = hazardInfo(bundle?.replay?.hazard ?? preset?.hazard);
    startIndex = clampIndex(bundle?.replay?.startIndex ?? 0, n);
    peakIndex = findPeakIndex(bundle, ctx.risk);
    stripKey = '';
    shownIndex = -1;
    shown = {};

    // The header already shows the replay's place, so the event line carries the dates instead
    // (or the place, for an event without a preset).
    const title = bundle?.replay?.title ?? preset?.title ?? 'Heatwave replay';
    const place = attempt(() => placeLabel(bundle.place, { short: true }), bundle?.place?.name ?? '');
    setText(el.title, title);
    setText(el.where, preset?.dateLabel || place ? ` · ${preset?.dateLabel || place}` : '');
    setAttr(root, 'aria-label', `Replay controls: ${title}${place ? `, ${place}` : ''}`);

    el.input.max = String(Math.max(0, n - 1));
    el.input.disabled = n < 2;
    const span = Math.max(1, n - 1);

    // Peak marker on the scrubber + the matching icon on the "Peak" button.
    if (peakIndex >= 0) {
      el.scrub.style.setProperty('--peak', (peakIndex / span).toFixed(5));
      setHTML(el.peak, html`${icon(hazard.peakIcon, { size: 12 })}<span class="rb-scrub__peak-text">Peak</span>`);
      el.peak.hidden = false;
      setHTML(el.peakIcon, icon(hazard.peakIcon, { size: 18 }));
      setAttr(el.peakButton, 'title', `Jump to the peak (${attempt(() => fmt().dateTime(bundle.hours[peakIndex].ts), '')})`);
    } else {
      el.peak.hidden = true;
    }
    setAttr(el.start, 'title', `Jump to the start (${attempt(() => fmt().dateTime(bundle.hours[startIndex].ts), '')})`);

    // Day gaps on the strip and day names under it.
    const days = n ? daySegments(bundle.hours, bundle.timezone || bundle.place?.timezone || fmt()?.timeZone) : [];
    setHTML(el.ticks, html`${days.slice(1).map((day) => html`<span class="rb-scrub__tick" style="left: ${(((day.start - 0.5) / span) * 100).toFixed(3)}%"></span>`)}`);
    setHTML(el.days, html`${days.filter((day) => day.end - day.start >= 5).map((day) => {
      const left = Math.max(0, ((day.start - 0.5) / span) * 100);
      return html`<span class="rb-scrub__day" style="left: ${left.toFixed(3)}%"><span class="rb-scrub__day-long">${dateText(day.ts)}</span><span class="rb-scrub__day-short">${attempt(() => fmt().weekdayShort(day.ts), '')}</span></span>`;
    })}`);

    const peakWords = peakIndex >= 0 ? `The peak is ${spokenTime(bundle.hours[peakIndex].ts)}. ` : '';
    setText(el.hint, `${peakWords}Left and right arrow keys move one hour. Space plays or pauses.`);
  }

  /* ---------- dynamic parts (every update) ---------- */

  function renderDynamic() {
    const index = currentIndex();
    const hour = bundle.hours[index];
    const level = levelAt(index);
    const driver = hourRisk(index)?.driver ?? null;
    const playing = isPlaying();
    const speed = currentSpeed();
    const atEnd = index >= n - 1;

    // Risk colours along the scrubber (they only change if the profile changes).
    const levels = Array.from({ length: n }, (_, i) => levelAt(i));
    const key = levels.join(',');
    if (key !== stripKey) {
      stripKey = key;
      el.strip.style.background = levelGradient(levels);
    }

    // Playhead: glide one step while playing, jump otherwise.
    const glide = playing && !scrubbing && index === shownIndex + 1 && !reduceMotion?.matches
      ? Math.round(stepMs() / speed) : 0;
    el.scrub.style.setProperty('--glide', `${glide}ms`);
    el.scrub.style.setProperty('--pos', (n > 1 ? index / (n - 1) : 0).toFixed(5));
    // Near the peak, the "Peak" label lifts so the playhead never covers it.
    el.scrub.classList.toggle('is-near-peak', peakIndex >= 0 && n > 1 && Math.abs(index - peakIndex) / (n - 1) < 0.04);
    if (el.input.value !== String(index)) el.input.value = String(index);
    setAttr(el.input, 'aria-valuetext', `${spokenTime(hour.ts)}. ${riskWords(index)}`);
    shownIndex = index;

    // Clock and level.
    setText(el.date, dateText(hour.ts));
    setText(el.time, timeText(hour.ts));
    if (shown.level !== level || shown.driver !== driver) {
      setHTML(el.badge, riskBadge(level, { size: 'sm', driver }));
      root.classList.remove(...LEVEL_CLASSES, 'replay-bar--no-level');
      root.classList.add(level === null ? 'replay-bar--no-level' : `risk-${level}`);
      shown.level = level;
      shown.driver = driver;
    }
    setText(el.reading, readingText(index));

    // Play button: Play / Pause / Restart (at the end, app.js plays again from the event start).
    const mode = playing ? 'pause' : atEnd ? 'restart' : 'play';
    if (shown.mode !== mode) {
      setHTML(el.playIcon, icon(mode === 'pause' ? 'pause' : mode === 'restart' ? 'refresh' : 'play', { size: 22 }));
      setText(el.playText, mode === 'pause' ? 'Pause' : mode === 'restart' ? 'Restart' : 'Play');
      root.dataset.playing = String(playing);
      shown.mode = mode;
    }

    // Buttons that would do nothing are marked (not disabled, so keyboard focus is never lost).
    setAttr(el.start, 'aria-disabled', index === startIndex ? 'true' : null);
    setAttr(el.back, 'aria-disabled', index <= 0 ? 'true' : null);
    setAttr(el.forward, 'aria-disabled', atEnd ? 'true' : null);
    setAttr(el.peakButton, 'aria-disabled', peakIndex < 0 || index === peakIndex ? 'true' : null);

    // Speed (radio group on wide bars, a cycling button on narrow ones).
    const radio = el.speedGroup.querySelector(`input[value="${speed}"]`);
    if (radio && !radio.checked) radio.checked = true;
    setText(el.speedCycle, `${speed}×`);

    if (playing) root.classList.remove('replay-bar--invite');
    trackLevel(level);
    sliderMoved = false;
  }

  /* ---------- announcements (polite, rate-limited, never every tick) ---------- */

  function speak(text, level) {
    clearTimeout(announceTimer);
    announceTimer = null;
    announce(text);
    spokenLevel = level;
    spokenAt = performance.now();
  }

  /** Announce a level change while playing or scrubbing, at most once every ANNOUNCE_GAP_MS. */
  function trackLevel(level) {
    if (lastLevel === undefined) { // first update: the shell has just announced the replay itself
      lastLevel = level;
      spokenLevel = level;
      return;
    }
    if (level === lastLevel) return;
    lastLevel = level;
    if (sliderMoved) { // the focused slider already reads its new value (including the level)
      sliderMoved = false;
      spokenLevel = level;
      return;
    }
    const say = () => {
      announceTimer = null;
      const now = currentIndex();
      const current = levelAt(now);
      if (current === spokenLevel || current === null) return;
      const direction = spokenLevel === null || current > spokenLevel ? 'rose' : 'fell';
      const air = hourRisk(now)?.driver === 'air' ? ' (air quality)' : '';
      speak(`Risk ${direction} to ${levelLabel(current)}${air}, ${timeText(bundle.hours[now].ts)} ${attempt(() => fmt().weekdayLong(bundle.hours[now].ts), '')}.`, current);
    };
    const wait = ANNOUNCE_GAP_MS - (performance.now() - spokenAt);
    if (wait <= 0) say();
    else if (!announceTimer) announceTimer = setTimeout(say, wait);
  }

  /* ---------- actions ---------- */

  function togglePlay() {
    if (isPlaying()) ctx.actions.pauseReplay();
    else ctx.actions.playReplay();
  }

  /** Move to an hour on request (buttons, keys) and tell screen-reader users where they are. */
  function jumpTo(index) {
    if (!n) return;
    const target = clampIndex(index, n);
    ctx.actions.setReplayIndex(target);
    speak(`${spokenTime(bundle.hours[target].ts)}. ${riskWords(target)}.`, levelAt(target));
  }

  const step = (delta) => jumpTo(currentIndex() + delta);

  function cycleSpeed() {
    const next = SPEEDS[(SPEEDS.indexOf(currentSpeed()) + 1) % SPEEDS.length];
    ctx.actions.setReplaySpeed(next);
    announce(`Playback speed ${next}×`);
  }

  function onClick(event) {
    const button = event.target instanceof Element ? event.target.closest('[data-rb]') : null;
    if (!button || !root.contains(button) || button.getAttribute('aria-disabled') === 'true') return;
    switch (button.dataset.rb) {
      case 'toggle': togglePlay(); break;
      case 'start': jumpTo(startIndex); break;
      case 'back': step(-1); break;
      case 'forward': step(1); break;
      case 'peak': if (peakIndex >= 0) jumpTo(peakIndex); break;
      case 'cycle-speed': cycleSpeed(); break;
      case 'exit': ctx.actions.exitReplay(); break;
      default: break;
    }
  }

  /**
   * Bar-wide keys. Space plays/pauses unless a button or radio has focus (Space activates those);
   * ← → step one hour, except on the slider (it steps natively) and the speed radios (they switch speed).
   */
  function onKeydown(event) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target instanceof Element ? event.target : null;
    const onButton = Boolean(target?.closest('button, a[href]'));
    const onRadio = target?.matches('input[type="radio"]') ?? false;
    const onSlider = target === el.input;
    if (event.key === ' ' || event.key === 'Spacebar') {
      if (onButton || onRadio) return;
      event.preventDefault();
      if (!event.repeat) togglePlay(); // holding Space must not flicker between play and pause
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      if (onSlider || onRadio) return;
      event.preventDefault();
      step(event.key === 'ArrowLeft' ? -1 : 1);
    }
  }

  function onScrubInput() {
    const index = clampIndex(el.input.value, n);
    sliderMoved = true;
    setAttr(el.input, 'aria-valuetext', `${spokenTime(bundle.hours[index].ts)}. ${riskWords(index)}`);
    ctx.actions.setReplayIndex(index);
  }

  /** Dragging the scrubber pauses playback and resumes it on release. */
  function onScrubStart() {
    if (scrubbing) return;
    scrubbing = true;
    resumeAfterScrub = isPlaying();
    if (resumeAfterScrub) ctx.actions.pauseReplay();
    const end = () => {
      if (!scrubbing) return;
      scrubbing = false;
      const resume = resumeAfterScrub && currentIndex() < n - 1;
      resumeAfterScrub = false;
      if (resume) ctx.actions.playReplay();
    };
    window.addEventListener('pointerup', end, { once: true, signal });
    window.addEventListener('pointercancel', end, { once: true, signal });
  }

  function onSpeedChange(event) {
    const value = Number(event.target?.value);
    if (SPEEDS.includes(value)) ctx.actions.setReplaySpeed(value);
  }

  root.addEventListener('click', onClick, { signal });
  root.addEventListener('keydown', onKeydown, { signal });
  el.input.addEventListener('input', onScrubInput, { signal });
  el.input.addEventListener('pointerdown', onScrubStart, { signal });
  el.speedGroup.addEventListener('change', onSpeedChange, { signal });

  /* ---------- handle ---------- */

  function update(next) {
    if (next) ctx = next;
    if (!ctx?.bundle?.hours?.length) return;
    try {
      if (ctx.bundle !== bundle) buildStatic();
      renderDynamic();
    } catch (err) {
      console.warn('HeatWise: replay controls could not update', err);
    }
  }

  function destroy() {
    clearTimeout(announceTimer);
    announceTimer = null;
    container.replaceChildren();
  }

  // A gentle pulse invites the first press of Play (CSS skips it with reduced motion).
  if (!isPlaying()) root.classList.add('replay-bar--invite');
  update(firstCtx);

  return { update, destroy };
}
