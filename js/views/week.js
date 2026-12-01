/**
 * HeatWise · 7-day view — the days ahead at a glance.
 *
 * One row per local day: your risk level, the day's feels-like range (lowest → highest) on a scale
 * shared by all days, the night's low, the worst air quality, the highest UV and how unusual the heat
 * is for the place, with a bracket across heatwave days. Each row is an accordion button (aria-expanded) that opens a compact 24-hour
 * timeline with the day's riskiest hours, night, air, sun times and the reasons for its level.
 *
 * Like Today, the view is rendered as one escaped HTML string and morphed into the page (see
 * `morphInto` in today.js), so replay ticks and re-renders keep open rows, focus and charts in place.
 */
import { html, setHTML, icon, riskBadge, levelLabel, normalizeLevel, emptyState } from '../ui.js';
import { aqiCategory, uvCategory } from '../science.js';
import { mountTimeline } from '../components/timeline.js';
import { morphInto, dataStatus, statusMarkup, handleCommonAction, uvText, aqiTone } from './today.js';

export const meta = { title: '7 days' };

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** Open rows (by local date) — kept for the session so coming back to the page keeps them open. */
const expanded = new Set();

/** Live DOM bookkeeping. */
const view = {
  el: null,
  signal: null,
  wiredSignal: null,
  wiredEl: null,
  ctx: null,
  timelines: new Map(), // date → { host, handle }
};

const REASON_ICONS = {
  feels: 'thermometer', threshold: 'sliders', profile: 'user', typical: 'chart-bar', unusual: 'chart-bar',
  streak: 'calendar', warmNight: 'moon', work: 'hardhat', air: 'air', 'air-sensitive': 'lungs', 'air-none': 'air',
  'no-data': 'info',
};

/* ================================================================================================
 * Model
 * ============================================================================================== */

/** Everything the rows need, worked out once per render / tick. */
function buildWeek(ctx) {
  const { bundle, risk } = ctx;
  const total = Math.min(bundle.hours.length, risk.hours.length);
  const nowIndex = clamp(Math.round(isNum(ctx.nowIndex) ? ctx.nowIndex : risk.nowIndex ?? 0), 0, total - 1);
  const nowDay = risk.hours[nowIndex]?.dayIndex ?? -1;
  const hw = risk.heatwave ?? null;

  const days = (risk.days ?? []).map((d, i) => {
    const worst = isNum(d.peakIndex) ? risk.hours[d.peakIndex] : null;
    const hasHours = isNum(d.startIndex) && isNum(d.endIndex);
    // The bar is the day's feels-like range (always low → high, even when wind chill makes the
    // afternoon feel colder than the night's air temperature). The night low gets its own chip.
    let feelsMin = null;
    if (hasHours) {
      for (let k = d.startIndex; k <= d.endIndex; k++) {
        const f = risk.hours[k]?.feelsLike;
        if (isNum(f)) feelsMin = feelsMin == null ? f : Math.min(feelsMin, f);
      }
    }
    const high = isNum(d.feelsMax) ? d.feelsMax : isNum(d.tempMax) ? d.tempMax : null;
    const low = isNum(feelsMin) ? feelsMin : isNum(d.tempMin) ? Math.min(d.tempMin, high ?? d.tempMin) : null;
    const level = normalizeLevel(d.level) ?? 0;
    return {
      i,
      d,
      point: bundle.days?.[i] ?? {},
      key: d.date || `day-${i}`,
      level,
      driver: level === 0 ? 'none' : worst?.driver ?? 'heat',
      low,
      high,
      hasHours,
      isToday: i === nowDay,
      isPast: nowDay >= 0 && i < nowDay,
      inHeatwave: Boolean(hw) && i >= hw.startDayIndex && i <= hw.endDayIndex && hw.startDayIndex >= 0,
    };
  }).filter((day) => day.hasHours || isNum(day.high));

  // One temperature scale for every bar, so days compare at a glance.
  const values = days.flatMap((day) => [day.low, day.high]).filter(isNum);
  const lo = values.length ? Math.min(...values) - 1 : 0;
  const hi = values.length ? Math.max(...values) + 1 : 1;
  return { ctx, fmt: ctx.fmt, bundle, risk, nowIndex, nowDay, hw, days, lo, hi: hi > lo ? hi : lo + 1 };
}

/** A friendly one- or two-sentence overview of the days shown. */
function weekSummary(w) {
  const { fmt, ctx, days, hw } = w;
  const ahead = days.filter((day) => !day.isPast);
  if (!ahead.length) return 'This is the last day of the forecast.';
  const worst = ahead.reduce((a, b) => (b.level > a.level || (b.level === a.level && (b.high ?? -99) > (a.high ?? -99)) ? b : a));
  const name = (day) => {
    const label = fmt.dayLabel(day.d.ts, ctx.now);
    return label === 'Today' || label === 'Tomorrow' ? label.toLowerCase() : label;
  };
  const sentences = [];
  if (worst.level === 0) {
    sentences.push(`No risky days ahead for you. The warmest is ${name(worst)}, feeling like up to ${fmt.temp(worst.high)}.`);
  } else {
    const what = worst.driver === 'air' ? 'air quality' : `feels like up to ${fmt.temp(worst.high)}`;
    sentences.push(`Your riskiest day is ${name(worst)}: ${levelLabel(worst.level)} (${what}).`);
  }
  if (hw) {
    const when = (ts) => {
      const label = fmt.dayLabel(ts, ctx.now);
      return label === 'Today' || label === 'Tomorrow' ? label.toLowerCase() : label;
    };
    sentences.push(hw.ongoing
      ? `A heatwave is under way until ${when(hw.endTs - 1)}.`
      : `A ${hw.days}-day heatwave starts ${when(hw.startTs)}.`);
  }
  return sentences.join(' ');
}

/* ================================================================================================
 * Markup
 * ============================================================================================== */

const pct = (w, value) => `${(((value - w.lo) / (w.hi - w.lo)) * 100).toFixed(1)}%`;

/** The day's feels-like range (lowest → highest), on the shared scale, coloured by heat level only. */
function rangeMarkup(w, day) {
  const { fmt } = w;
  if (!isNum(day.low) || !isNum(day.high)) {
    return html`<span class="week-range week-range--none"><span class="week-range__none">No temperature data</span></span>`;
  }
  const from = Math.min(day.low, day.high);
  const to = Math.max(day.low, day.high);
  let now = '';
  if (day.isToday) {
    const feels = w.risk.hours[w.nowIndex]?.feelsLike;
    if (isNum(feels)) now = html`<span class="week-range__now" style="--at: ${pct(w, clamp(feels, w.lo, w.hi))}"></span>`;
  }
  return html`<span class="week-range">
    <span class="week-range__low"><span class="visually-hidden">Feels like from </span>${fmt.temp(day.low, { unit: false })}</span>
    <span class="week-range__track" aria-hidden="true">
      <span class="week-range__fill risk-${normalizeLevel(day.d.heatLevel) ?? 0}" style="--from: ${pct(w, from)}; --to: ${pct(w, to)}"></span>${now}
    </span>
    <span class="week-range__high"><span class="visually-hidden"> to </span>${fmt.temp(day.high, { unit: false })}<span class="visually-hidden">${fmt.tempUnit.slice(1)}</span></span>
  </span>`;
}

/**
 * "Hotter than 97% of days at this time of year" or "Hottest at this time of year in 10 years" (warm
 * tones only when the day is actually hot). The comparison is with ±15 days of the date over the
 * normals' years (as on Today's climate tile), so it is neither this exact date nor an all-time record.
 */
function anomalyChip(w, day) {
  const p = day.d.percentile;
  if (!isNum(p) || p < 75) return '';
  const baseline = w.bundle.normals?.baseline;
  const span = Array.isArray(baseline) ? `in ${baseline[1] - baseline[0] + 1} years` : 'in recent years';
  const hot = (day.d.heatLevel ?? 0) >= 1;
  const word = hot ? 'Hotter' : 'Warmer';
  const tone = p >= 100 ? 4 : p >= 95 ? 3 : p >= 90 ? 2 : 1;
  const text = p >= 100
    ? `${hot ? 'Hottest' : 'Warmest'} at this time of year ${span}`
    : `${word} than ${Math.min(99, Math.round(p))}% of days at this time of year`;
  return html`<span class="week-chip week-chip--wide ${hot ? `risk-${tone}` : 'week-chip--brand'}">${icon('chart-bar', { size: 13 })}<span>${text}</span></span>`;
}

/** The night's lowest air temperature, coloured by how much relief it gives. */
function nightChip(w, day) {
  const low = day.d.nightMin;
  if (!isNum(low)) return '';
  const relief = low < 20 ? 'good relief' : low < 24 ? 'some relief' : 'little relief';
  const tone = low < 20 ? 'week-chip--muted' : low < 24 ? 'risk-1' : 'risk-2';
  return html`<span class="week-chip ${tone}">${icon('moon', { size: 13 })}<span class="week-chip__k">Night</span>${w.fmt.temp(low, { unit: false })}<span class="visually-hidden"> low (${relief})</span></span>`;
}

function chipsMarkup(w, day) {
  const { fmt } = w;
  const aqi = day.d.aqiMax;
  const uv = day.d.uvMax;
  const aqiCat = aqiCategory(aqi);
  const uvCat = uvCategory(uv);
  return html`<span class="week-day__chips">
    ${nightChip(w, day)}
    ${isNum(aqi)
      ? html`<span class="week-chip risk-${aqiTone(aqi)}"><span class="week-chip__k">AQI</span>${fmt.number(Math.round(aqi))}<span class="visually-hidden"> (${aqiCat.label})</span></span>`
      : html`<span class="week-chip week-chip--muted"><span class="week-chip__k">AQI</span>–<span class="visually-hidden"> (no forecast yet)</span></span>`}
    ${isNum(uv) ? html`<span class="week-chip risk-${uvCat.index}"><span class="week-chip__k">UV</span>${uvText(uv, fmt)}<span class="visually-hidden"> (${uvCat.label})</span></span>` : ''}
    ${anomalyChip(w, day)}
    ${day.inHeatwave ? html`<span class="visually-hidden">Part of the heatwave.</span>` : ''}
  </span>`;
}

/** Reasons of the day's worst hour plus any day adjustments not already listed. */
function dayReasons(day) {
  const reasons = Array.isArray(day.d.reasons) ? day.d.reasons : [];
  const seen = new Set(reasons.map((r) => r.code));
  const extra = (day.d.adjustments ?? []).filter((a) => a.text && !seen.has(a.code));
  return [...reasons, ...extra].filter((r) => r.code !== 'air-none' && r.text);
}

function panelMarkup(w, day) {
  const { fmt, bundle, risk } = w;
  const d = day.d;
  const facts = [];
  if (d.peakWindow) {
    facts.push(['Riskiest hours', `${fmt.timeRange(d.peakWindow.startTs, d.peakWindow.endTs)} · feels like up to ${fmt.temp(d.feelsMax)}`]);
  } else if (isNum(d.feelsMax)) {
    facts.push(['Hottest', `Feels like ${fmt.temp(d.feelsMax)} around ${fmt.time(d.feelsMaxTs)}`]);
  }
  if (isNum(d.nightMin)) {
    const relief = d.nightMin < 20 ? 'good relief' : d.nightMin < 24 ? 'some relief' : 'little relief';
    facts.push(['Night before', `Low of ${fmt.temp(d.nightMin)} (${relief})`]);
  }
  if (isNum(d.aqiMax)) facts.push(['Air quality', `Worst AQI ${fmt.number(Math.round(d.aqiMax))} (${aqiCategory(d.aqiMax).label}) around ${fmt.time(d.aqiMaxTs)}`]);
  else facts.push(['Air quality', 'No forecast for this day yet']);
  if (isNum(d.uvMax)) facts.push(['UV index', `Up to ${uvText(d.uvMax, fmt)} (${uvCategory(d.uvMax).label})`]);
  if (isNum(day.point.sunrise) && isNum(day.point.sunset)) {
    facts.push(['Sun', `Rises ${fmt.time(day.point.sunrise)} · sets ${fmt.time(day.point.sunset)}`]);
  }
  const reasons = dayReasons(day);
  const hasChart = day.hasHours && bundle.hours.length > 0 && risk.hours.length > 0;
  return html`<div class="week-day__panel-inner">
    ${hasChart ? html`<div class="week-day__chart" id="week-tl-${day.key}" data-morph-skip></div>` : ''}
    <div class="week-day__info">
      <dl class="week-facts">
        ${facts.map(([label, value]) => html`<div class="week-facts__row"><dt>${label}</dt><dd>${value}</dd></div>`)}
      </dl>
      <a class="week-day__plan" href="#/plan">${icon('clock', { size: 16 })}<span>Find the safest times in Plan</span>${icon('chevron-right', { size: 14 })}</a>
    </div>
    ${reasons.length ? html`<div class="week-why">
        <h3 class="week-why__title">Why ${levelLabel(day.level).toLowerCase()}</h3>
        <ul class="week-why__list" role="list">
          ${reasons.map((r) => html`<li class="week-why__item${r.effect > 0 ? ' is-up' : r.effect < 0 ? ' is-down' : ''}">
            <span class="week-why__icon">${icon(REASON_ICONS[r.code] ?? 'info', { size: 14 })}</span><span>${r.text}${r.effect > 0 ? html`<span class="visually-hidden"> (raises the level)</span>` : r.effect < 0 ? html`<span class="visually-hidden"> (lowers the level)</span>` : ''}</span>
          </li>`)}
        </ul>
      </div>` : ''}
  </div>`;
}

function dayMarkup(w, day) {
  const { fmt, ctx } = w;
  const open = expanded.has(day.key) && day.hasHours;
  const label = fmt.dayLabel(day.d.ts, ctx.now);
  const isWeekday = !['Today', 'Tomorrow', 'Yesterday'].includes(label) && !/\d/.test(label);
  const sub = isWeekday ? fmt.dateShort(day.d.ts) : `${fmt.weekdayShort(day.d.ts)}, ${fmt.dateShort(day.d.ts)}`;
  const name = /\d/.test(label) ? fmt.weekdayLong(day.d.ts) : label;
  const classes = [
    'week-day', `risk-${day.level}`,
    day.isToday ? 'is-today' : '', day.isPast ? 'is-past' : '', open ? 'is-open' : '',
    day.inHeatwave ? 'is-heatwave' : '',
  ].filter(Boolean).join(' ');
  return html`<li class="${classes}" data-key="day-${day.key}">
    <h2 class="week-day__heading">
      <button type="button" class="week-day__toggle" id="week-btn-${day.key}" data-action="toggle-day" data-id="${day.key}"
        aria-expanded="${open ? 'true' : 'false'}" aria-controls="week-panel-${day.key}"${day.hasHours ? '' : ' disabled'}>
        <span class="week-day__when">
          <span class="week-day__name">${name}${day.isPast ? html`<span class="week-day__past">Past</span>` : ''}</span>
          <span class="week-day__date">${sub}</span>
        </span>
        <span class="week-day__risk">${riskBadge(day.level, { size: 'md', driver: day.driver })}</span>
        ${rangeMarkup(w, day)}
        ${chipsMarkup(w, day)}
        <span class="week-day__chevron" aria-hidden="true">${icon('chevron-down', { size: 20 })}</span>
      </button>
    </h2>
    <div class="week-day__panel" id="week-panel-${day.key}"${open ? '' : ' hidden'}>
      ${open ? panelMarkup(w, day) : ''}
    </div>
  </li>`;
}

function readyMarkup(w) {
  const { ctx, fmt, days, hw } = w;
  const replay = ctx.mode === 'replay';
  const place = w.bundle.place?.name ?? ctx.place?.name ?? '';
  if (!days.length) {
    return html`<header class="page-header week-header" data-key="header">
        <h1 id="week-title" tabindex="-1">7 days</h1>
        <p class="page-header__intro">The week ahead, day by day.</p>
      </header>
      <section class="card state-card" data-key="days-empty">${emptyState({ icon: 'calendar', title: 'No daily forecast yet',
        body: 'The forecast for this place has no full days yet. Try refreshing in a moment.',
        action: html`<button type="button" class="btn btn--secondary" data-action="refresh">${icon('refresh', { size: 18 })}<span>Refresh</span></button>` })}</section>`;
  }
  const hwRows = hw && hw.startDayIndex >= 0
    ? days.reduce((acc, day, row) => (day.inHeatwave ? { start: acc.start ?? row + 1, end: row + 2 } : acc), { start: null, end: null })
    : { start: null, end: null };
  const hwLabel = hw ? `Heatwave · ${hw.days} days` : '';
  const hwLevel = days.filter((day) => day.inHeatwave).reduce((top, day) => Math.max(top, day.level), 2);
  return html`<header class="page-header week-header" data-key="header">
      <p class="page-header__eyebrow">${icon(replay ? 'history' : 'map-pin', { size: 14 })}${place}${replay ? ` · ${w.bundle.replay?.title ?? 'Replay'}` : ''}</p>
      <h1 id="week-title" tabindex="-1">${replay ? 'Day by day' : `Next ${days.length} days`}</h1>
      <p class="page-header__intro">${weekSummary(w)}</p>
    </header>
    <section class="card week-card" data-key="days" aria-label="Day-by-day risk">
      <div class="week-legend" aria-hidden="true">
        <span class="week-legend__day">Day</span>
        <span class="week-legend__risk">Your risk</span>
        <span class="week-legend__range">Feels like: lowest<span class="week-legend__line"></span>highest (${fmt.tempUnit})</span>
        <span class="week-legend__chips">Night low · air · UV · local climate</span>
      </div>
      <ol class="week-list${hwRows.start ? ' has-heatwave' : ''}" role="list" data-heatwave="${hwLabel}"
        ${hwRows.start ? html`style="--hw-start: ${hwRows.start}; --hw-end: ${hwRows.end}; --hw-color: var(--risk-${hwLevel}); --hw-ink: var(--risk-${hwLevel}-ink)"` : ''}>
        ${days.map((day) => dayMarkup(w, day))}
      </ol>
    </section>
    <p class="week-foot" data-key="foot">${icon('info', { size: 16 })}<span>Levels are personal to your profile. Bars show each day's feels-like range on one scale, so days compare at a glance. Open a day for its hour-by-hour chart.</span></p>`;
}

/* ================================================================================================
 * Rendering
 * ============================================================================================== */

function paint(root, ctx) {
  const status = dataStatus(ctx);
  let w = null;
  let markup;
  if (status === 'ready') {
    w = buildWeek(ctx);
    markup = readyMarkup(w);
  } else {
    markup = statusMarkup(status, ctx, {
      title: '7 days',
      intro: 'The week ahead, day by day: your risk, the hottest hours and the nights.',
      titleId: 'week-title',
    });
  }
  const mine = view.el && view.el.isConnected && view.el.parentNode === root;
  if (mine) {
    morphInto(view.el, markup);
  } else {
    teardown();
    setHTML(root, html`<div class="view view--week">${markup}</div>`);
    view.el = root.querySelector('.view--week');
  }
  view.el.dataset.state = status;
  view.el.dataset.mode = ctx.mode;
  if (status === 'loading') view.el.setAttribute('aria-busy', 'true');
  else view.el.removeAttribute('aria-busy');
  syncTimelines(w);
}

/** Mount, update or remove one compact timeline per open day. */
function syncTimelines(w) {
  const wanted = new Map();
  if (w) {
    for (const day of w.days) {
      const host = expanded.has(day.key) ? view.el.querySelector(`#week-tl-${CSS.escape(day.key)}`) : null;
      if (host) wanted.set(day.key, { host, day });
    }
  }
  for (const [key, entry] of view.timelines) {
    const next = wanted.get(key);
    if (!next || next.host !== entry.host || !entry.host.isConnected) {
      entry.handle.destroy();
      view.timelines.delete(key);
    }
  }
  for (const [key, { host, day }] of wanted) {
    const d = day.d;
    const options = {
      bundle: w.bundle, risk: w.risk, fmt: w.fmt,
      startIndex: d.startIndex, count: d.endIndex - d.startIndex + 1, nowIndex: w.nowIndex,
      metric: 'heat', compact: true, height: 150,
      highlights: d.peakWindow && isNum(d.peakWindow.startIndex)
        ? [{ startIndex: d.peakWindow.startIndex, endIndex: d.peakWindow.endIndex, label: 'Riskiest hours' }]
        : [],
    };
    const entry = view.timelines.get(key);
    if (entry) entry.handle.update(options);
    else view.timelines.set(key, { host, handle: mountTimeline(host, options) });
  }
}

function teardown() {
  for (const entry of view.timelines.values()) entry.handle.destroy();
  view.timelines.clear();
  view.el = null;
  view.wiredEl = null;
}

function onClick(event) {
  const el = event.target instanceof Element ? event.target.closest('[data-action]') : null;
  const ctx = view.ctx;
  if (!el || !ctx || !view.el?.contains(el)) return;
  const action = el.dataset.action;
  if (handleCommonAction(action, el, ctx)) return;
  if (action === 'toggle-day') {
    const key = el.dataset.id;
    if (expanded.has(key)) expanded.delete(key);
    else expanded.add(key);
    paint(view.el.parentNode, ctx);
    // Keep the opened day's chart in view on small screens.
    if (expanded.has(key)) {
      const panel = view.el.querySelector(`#week-panel-${CSS.escape(key)}`);
      const rect = panel?.getBoundingClientRect();
      if (rect && rect.bottom > window.innerHeight) {
        const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
        panel.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
      }
    }
  }
}

function wire(ctx) {
  const signal = ctx.signal;
  if (!view.el || (view.wiredSignal === signal && view.wiredEl === view.el)) return;
  view.wiredSignal = signal;
  view.wiredEl = view.el;
  view.el.addEventListener('click', onClick, signal ? { signal } : undefined);
  signal?.addEventListener('abort', () => {
    queueMicrotask(() => {
      if (view.signal === signal) teardown();
    });
  }, { once: true });
}

/**
 * Render (or re-render in place) the 7-day view.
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
 * Fast path when only "now" moved (replay tick / new hour): refresh rows and open charts in place.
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
