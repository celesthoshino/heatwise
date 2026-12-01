/**
 * HeatWise · Plan view (#/plan) — "When is it safest to…?"
 *
 *  1. Planner: pick an activity, how long it takes and when (today or the next 3 days). planner.js
 *     checks every hour against your personal thresholds (harder effort also uses the WBGT heat-stress
 *     estimate, and polluted air counts for more) and returns the safest time windows.
 *  2. Results: the best window (time, risk badge, feels-like, heat stress, air quality, UV, tips and
 *     "Add to calendar" → .ics), other good times, and a timeline across the range with the windows
 *     highlighted. When nothing is safe: indoor alternatives instead.
 *  3. Your cool places: saved air-conditioned places (add / edit / delete) and a map search for
 *     libraries nearby.
 *
 * Planner choices live in module scope, so they survive re-renders and visits to other pages.
 * Deep links work too: #/plan?activity=run&duration=120&range=3days&night=1
 */
import {
  html, raw, setHTML, icon, riskBadge, levelLabel, toast, openModal, confirmDialog, announce, delegate,
  emptyState, skeleton,
} from '../ui.js';
import { ACTIVITIES, findWindows, activityLevel } from '../planner.js';
import { vulnerability, DEFAULT_PROFILE } from '../risk.js';
import { aqiCategory, uvCategory } from '../science.js';
import { placeLabel } from '../geo.js';
import { mountTimeline } from '../components/timeline.js';
import { downloadICS } from '../ics.js';
import { clockLabel } from '../print-plan.js';

export const meta = { title: 'Plan' };

const HOUR_MS = 3600 * 1000;
const EARLIEST_HOUR = 5; // planner defaults (see js/planner.js): 5 am …
const LATEST_HOUR = 22; // … to 10 pm unless "include early morning & night" is on

/** label: the button; text: "for 2 hours"; stretch: "a 2-hour stretch". */
const DURATIONS = [
  { minutes: 30, label: '30 min', text: '30 minutes', stretch: 'a 30-minute' },
  { minutes: 60, label: '1 h', text: '1 hour', stretch: 'a 1-hour' },
  { minutes: 120, label: '2 h', text: '2 hours', stretch: 'a 2-hour' },
  { minutes: 240, label: '4 h', text: '4 hours', stretch: 'a 4-hour' },
  { minutes: 480, label: '8 h', text: '8 hours', stretch: 'an 8-hour' },
];

const RANGES = [
  { id: 'today', label: 'Today', days: 1, text: 'today' },
  { id: '3days', label: 'Next 3 days', days: 3, text: 'in the next 3 days' },
];

/** How each activity reads inside a sentence ("Best time for a bike ride"). */
const ACTIVITY_PHRASES = {
  walk: 'a walk or errands',
  kids: 'kids to play outside',
  garden: 'gardening',
  cycle: 'a bike ride',
  run: 'a run or sports',
  work: 'outdoor work',
};

const EFFORT_LABELS = { light: 'Easy', moderate: 'Moderate', heavy: 'Hard' };

const EFFORT_NOTES = {
  light: 'Easy effort: judged by the feels-like temperature and air quality, using your personal thresholds.',
  moderate: 'Moderate effort: also judged by heat stress (WBGT estimate), and polluted air counts for more when you breathe harder.',
  heavy: 'Hard effort: heat stress (WBGT estimate) matters most, and polluted air counts for more when you breathe hard.',
};

/** Indoor ideas when no time is safe: gym, indoor pool, mall walking, reschedule. */
const ALTERNATIVES = {
  default: [
    { icon: 'run', title: 'Gym or indoor class', detail: 'Exercise somewhere air-conditioned.' },
    { icon: 'droplet', title: 'Indoor pool', detail: 'Swimming keeps your body cool while you move.' },
    { icon: 'walk', title: 'Mall walking', detail: 'Walk laps in an air-conditioned shopping centre.' },
    { icon: 'calendar', title: 'Reschedule', detail: 'Move it to a cooler day or the early morning.' },
  ],
  kids: [
    { icon: 'book', title: 'Library or indoor play centre', detail: 'Cool, free or cheap, and fun.' },
    { icon: 'droplet', title: 'Indoor pool', detail: 'Water play keeps little bodies cool.' },
    { icon: 'home', title: 'Games, crafts or a film at home', detail: 'Keep the curtains closed and drinks handy.' },
    { icon: 'calendar', title: 'Reschedule', detail: 'Plan outdoor play for a cooler day or early morning.' },
  ],
  work: [
    { icon: 'clock', title: 'Start earlier or split the shift', detail: 'Do the hardest jobs in the coolest hours.' },
    { icon: 'umbrella', title: 'Rest in the shade or A/C', detail: 'Take a cool-down break at least once an hour, and more often as it gets hotter.' },
    { icon: 'users', title: 'Work with a buddy', detail: 'Watch each other for signs of heat illness.' },
    { icon: 'shield', title: 'Ask about the heat plan', detail: 'Employers should adjust work when heat stress is this high.' },
  ],
};

/** The same when polluted air, not heat, is the problem: indoors with the windows shut, or a cleaner day. */
const AIR_ALTERNATIVES = {
  default: [
    { icon: 'run', title: 'Gym or indoor class', detail: 'Exercise indoors, with the windows and doors closed.' },
    { icon: 'walk', title: 'Mall walking', detail: 'Walk laps inside a shopping centre instead.' },
    { icon: 'home', title: 'Something gentle at home', detail: 'Stretching or an exercise video, with the windows closed.' },
    { icon: 'calendar', title: 'Reschedule', detail: 'Move it to a day with cleaner air.' },
  ],
  kids: [
    { icon: 'book', title: 'Library or indoor play centre', detail: 'Free or cheap, and away from the polluted air.' },
    { icon: 'home', title: 'Games, crafts or a film at home', detail: 'Keep the windows and doors closed.' },
    { icon: 'calendar', title: 'Reschedule', detail: 'Plan outdoor play for a day with cleaner air.' },
  ],
  work: [
    { icon: 'clock', title: 'Move the hardest jobs', detail: 'Do them when the air is cleanest, or on another day.' },
    { icon: 'home', title: 'Take breaks indoors', detail: 'Rest somewhere with the windows closed or filtered air.' },
    { icon: 'lungs', title: 'Watch for breathing problems', detail: 'Ease off and go inside if you cough, wheeze or feel short of breath.' },
    { icon: 'shield', title: 'Ask about the air-quality plan', detail: 'Employers should cut outdoor work, or move it indoors, when the air is this bad.' },
  ],
};

/** Is it the air, more than the heat, that makes this window risky? (Then heat advice would mislead.) */
const airDriven = (win) => (win?.airLevel ?? 0) > (win?.heatLevel ?? 0);

/** Quick picks when adding a cool place. */
const COOL_SUGGESTIONS = ['Library', 'Shopping centre', 'Community centre', 'Cinema', 'Indoor pool'];

/* ------------------------------------------------------------------------------------------------
 * Module state. The form choices last for the whole visit to the app; the chart and the markup
 * cache are dropped when you leave the Plan page.
 * ---------------------------------------------------------------------------------------------- */

/** The planner form. */
const choice = { activityId: 'walk', durationMinutes: 60, range: 'today', includeNight: false };

/** The last location.hash whose ?query was applied (so a deep link applies once, not on every re-render). */
let handledHash = null;

/** The latest render: { root, ctx, model }. Event handlers read from here. */
let current = null;

/** One timeline for the page, kept across re-renders so it does not redraw its intro animation. */
let chart = null; // { handle, el }

/** Last results markup, so replay ticks only touch the DOM when something changed. */
let lastResultsMarkup = '';

/** The signal our delegated listeners on <main> are tied to (so a re-render never wires them twice). */
let wiredSignal = null;

/* ------------------------------------------------------------------------------------------------
 * Small helpers
 * ---------------------------------------------------------------------------------------------- */

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const activityById = (id) => ACTIVITIES.find((a) => a.id === id) ?? ACTIVITIES[0];
const durationInfo = (minutes) => DURATIONS.find((d) => d.minutes === minutes) ?? DURATIONS[1];
const rangeInfo = (id) => RANGES.find((r) => r.id === id) ?? RANGES[0];

/** Apply ?activity=&duration=&range=&night= from a deep link. Unknown values are ignored. */
function applyQuery(query = {}) {
  if (ACTIVITIES.some((a) => a.id === query.activity)) choice.activityId = query.activity;
  const minutes = Number(query.duration);
  if (DURATIONS.some((d) => d.minutes === minutes)) choice.durationMinutes = minutes;
  if (RANGES.some((r) => r.id === query.range)) choice.range = query.range;
  if (query.night === '1' || query.night === 'true') choice.includeNight = true;
  if (query.night === '0' || query.night === 'false') choice.includeNight = false;
}

/** "You · 65–74, fan only" — who the plan is for, as a short chip label. */
function profileSummary(profile) {
  const short = {
    ageGroup: { baby: 'under 5', child: '5–12', older: '65–74', senior: '75+' }[profile.ageGroup],
    pregnant: 'pregnant',
    conditions: 'health condition',
    medications: 'medicines that affect heat tolerance',
    homeCooling: profile.homeCooling === 'none' ? 'no A/C' : 'fan only',
    acclimatized: 'not used to heat',
    livesAlone: 'lives alone',
  };
  const factors = vulnerability(profile).factors.map((f) => short[f.key]).filter(Boolean);
  const name = String(profile.name ?? '').trim() || 'You';
  if (!factors.length) return name;
  const shown = factors.slice(0, 2).join(', ');
  return `${name} · ${shown}${factors.length > 2 ? ` +${factors.length - 2}` : ''}`;
}

/** Air-quality value and category for a stat, e.g. { value: '48', sub: 'Good' }. */
function aqiStat(aqi) {
  if (!isNum(aqi)) return { value: '–', sub: 'No data' };
  const value = Math.round(aqi);
  return { value: String(value), sub: aqiCategory(value)?.label ?? '' };
}

/** UV value and category, e.g. { value: '7', sub: 'High' }. */
function uvStat(uv) {
  if (!isNum(uv)) return { value: '–', sub: 'No data' };
  const value = Math.round(uv);
  return { value: String(value), sub: uvCategory(value)?.label ?? '' };
}

/** The time someone will actually be out: start + chosen duration (a 30-min walk inside a 1-hour window). */
const activityEnd = (win) => win.startTs + choice.durationMinutes * 60 * 1000;

/** Index of the local day that contains hour `index`. */
function dayIndexAt(ctx, index) {
  const fromRisk = ctx.risk?.hours?.[index]?.dayIndex;
  if (isNum(fromRisk) && fromRisk >= 0) return fromRisk;
  const key = ctx.fmt.dateKey(ctx.bundle.hours[index]?.ts);
  return (ctx.risk?.days ?? []).findIndex((d) => d.date === key);
}

/** Last hour index of a risk day (falls back to scanning the hours by date). */
function dayEndIndex(ctx, dayIndex) {
  const day = ctx.risk?.days?.[dayIndex];
  if (isNum(day?.endIndex)) return day.endIndex;
  const hours = ctx.bundle.hours;
  let last = -1;
  hours.forEach((h, i) => { if (ctx.fmt.dateKey(h.ts) === day?.date) last = i; });
  return last >= 0 ? last : hours.length - 1;
}

/* ------------------------------------------------------------------------------------------------
 * The plan model: everything the results need, computed once per render or tick
 * ---------------------------------------------------------------------------------------------- */

/**
 * Run the planner for the current choices.
 * @param {object} ctx
 * @returns {object} model
 */
function buildModel(ctx) {
  const { bundle, risk, fmt } = ctx;
  const hours = bundle.hours;
  const last = hours.length - 1;
  const nowIndex = clamp(Math.round(Number(ctx.nowIndex) || 0), 0, last);
  const activity = activityById(choice.activityId);
  const range = rangeInfo(choice.range);
  const profile = { ...DEFAULT_PROFILE, ...(ctx.profile ?? {}) };

  // Start at the next hour once more than half of this one has passed.
  const fromIndex = ctx.now - hours[nowIndex].ts >= HOUR_MS / 2 && nowIndex < last ? nowIndex + 1 : nowIndex;

  // The range covers whole local days: today, or today plus the next two.
  const today = dayIndexAt(ctx, nowIndex);
  const dayCount = ctx.risk?.days?.length ?? 0;
  let endIndex;
  let truncated = false;
  let moreDays = false; // does the forecast go beyond today at all?
  if (today >= 0) {
    const lastDay = today + range.days - 1;
    truncated = lastDay > dayCount - 1;
    moreDays = today < dayCount - 1;
    endIndex = dayEndIndex(ctx, Math.min(lastDay, dayCount - 1));
  } else {
    endIndex = Math.min(last, nowIndex + range.days * 24 - 1);
    moreDays = endIndex < last;
  }
  const horizonHours = Math.max(0, endIndex - fromIndex + 1);

  // Ask for extra windows: back-to-back ones are folded into one option below.
  const result = horizonHours > 0
    ? findWindows(bundle, risk, profile, {
      activityId: activity.id,
      durationMinutes: choice.durationMinutes,
      fromIndex,
      horizonHours,
      includeNight: choice.includeNight,
      earliestHour: EARLIEST_HOUR,
      latestHour: LATEST_HOUR,
      maxResults: 8,
      fmt,
      now: ctx.now,
    })
    : { activity, windows: [], bestLevel: null, noSafeWindow: false, consideredHours: 0 };

  const model = {
    activity,
    range,
    profile,
    nowIndex,
    fromIndex,
    endIndex,
    horizonHours,
    truncated,
    moreDays,
    lastTs: hours[endIndex]?.ts + HOUR_MS,
    result,
    options: [],
    soonest: -1,
    phrase: ACTIVITY_PHRASES[activity.id] ?? activity.label.toLowerCase(),
  };
  model.options = groupWindows(ctx, model);

  // Flag the option people can start soonest, when it is not already the best one.
  if (model.options.length > 1) {
    const earliest = model.options.reduce((a, b) => (b.stretch.startIndex < a.stretch.startIndex ? b : a));
    const index = model.options.indexOf(earliest);
    model.soonest = index > 0 ? index : -1;
  }
  return model;
}

/** Is hour `i` inside the time-of-day filter (5 am–10 pm unless night is included)? */
function allowedHour(ctx, i) {
  if (choice.includeNight) return true;
  const hour = ctx.fmt.parts(ctx.bundle.hours[i]?.ts)?.hour;
  return hour != null && hour >= EARLIEST_HOUR && hour < LATEST_HOUR;
}

/**
 * The planner's windows are whole hours and often sit back to back (7–8, 8–9 and 9–10 pm). Show each
 * stretch once instead: every option keeps its best window, plus the run of neighbouring hours that
 * are no riskier ("Low risk any time 7–10 pm"). Up to three options, best first.
 * Other options are never riskier than the best one (or Caution): a Very high hour is not a suggestion.
 * When nothing is safe, the least risky times are all listed instead.
 * @returns {Array<{ win: object, stretch: { startIndex, endIndex, startTs, endTs }, extended: boolean }>}
 */
function groupWindows(ctx, model) {
  const { bundle, risk } = ctx;
  const levels = new Map();
  const levelAt = (i) => {
    if (!levels.has(i)) {
      const hourRisk = risk.hours[i];
      levels.set(i, isNum(hourRisk?.feelsLike)
        ? activityLevel(hourRisk, bundle.hours[i], model.profile, model.activity.exertion)
        : null);
    }
    return levels.get(i);
  };
  const fits = (i, level) => i >= model.fromIndex && i <= model.endIndex && allowedHour(ctx, i)
    && levelAt(i) !== null && levelAt(i) <= level;

  const options = [];
  let maxLevel = Infinity;
  for (const win of model.result.windows) {
    if (options.length >= 3) break;
    if (win.level > maxLevel) continue;
    const inside = options.some(({ stretch }) => win.startIndex >= stretch.startIndex && win.endIndex <= stretch.endIndex);
    if (inside) continue;
    if (!options.length && !model.result.noSafeWindow) maxLevel = Math.max(win.level, 1);
    let start = win.startIndex;
    let end = win.endIndex;
    while (fits(start - 1, win.level)) start -= 1;
    while (fits(end + 1, win.level)) end += 1;
    options.push({
      win,
      stretch: { startIndex: start, endIndex: end, startTs: bundle.hours[start].ts, endTs: bundle.hours[end].ts + HOUR_MS },
      extended: start < win.startIndex || end > win.endIndex,
    });
  }
  return options;
}

/**
 * "Low risk any time 7–10 pm" for an option whose stretch is longer than its window. Only for Low and
 * Caution: for riskier windows a longer stretch is nothing to recommend.
 */
function stretchText(option, ctx) {
  const { stretch, win } = option;
  if (!option.extended || win.level > 1) return '';
  const sameDay = ctx.fmt.dateKey(stretch.startTs) === ctx.fmt.dateKey(win.startTs);
  const range = ctx.fmt.timeRange(stretch.startTs, stretch.endTs);
  const when = sameDay ? range : `${ctx.fmt.dayLabel(stretch.startTs, ctx.now)} ${range}`;
  return win.level === 0 ? `Low risk any time ${when}` : `Caution or lower any time ${when}`;
}

/** One sentence describing the result, for screen readers after a change. */
function summarySentence(model, ctx) {
  const { result, phrase, range } = model;
  const option = model.options[0];
  if (!option) return `No time found for ${phrase} ${range.text}.`;
  const best = option.win;
  const when = `${ctx.fmt.dayLabel(best.startTs, ctx.now)} ${ctx.fmt.timeRange(best.startTs, activityEnd(best))}`;
  if (result.noSafeWindow) return `No safe time for ${phrase} ${range.text}. The least risky time is ${when}, ${levelLabel(best.level)} risk.`;
  const stretch = stretchText(option, ctx);
  return `Best time for ${phrase}: ${when}, ${levelLabel(best.level)} risk.${stretch ? ` ${stretch}.` : ''}`;
}

/* ------------------------------------------------------------------------------------------------
 * Markup
 * ---------------------------------------------------------------------------------------------- */

function headerMarkup(ctx) {
  const where = ctx.place ? placeLabel(ctx.place, { short: true }) : '';
  return html`<header class="page-header">
    <p class="page-header__eyebrow">${icon('clock', { size: 14 })}Plan</p>
    <h1 tabindex="-1">When is it safest to go out?</h1>
    <p class="page-header__intro">Pick an activity. HeatWise checks every hour against your personal heat and air-quality thresholds and finds the safest times${where ? ` in ${where}` : ''}.</p>
  </header>`;
}

function formMarkup(ctx, model) {
  const hour12 = Boolean(ctx.fmt.hour12);
  const radio = (name, value, checked) => html`<input type="radio" name="${name}" value="${value}" ${checked ? 'checked' : ''}>`;
  return html`<section class="card plan-form" aria-labelledby="plan-form-title">
    <div class="card__header plan-form__header">
      <h2 class="card__title" id="plan-form-title">${icon('sliders')}Plan an activity</h2>
      <a class="chip chip--sm chip--brand plan-form__for" id="plan-for" href="#/settings/profile" title="Change who you are planning for">
        ${icon('user', { size: 14 })}<span><span class="visually-hidden">Planning for: </span>${profileSummary(model.profile)}</span>
      </a>
    </div>

    <fieldset class="plan-fieldset">
      <legend class="label">What are you planning?</legend>
      <div class="plan-activities">
        ${ACTIVITIES.map((a) => html`<label class="plan-activity">
          ${radio('plan-activity', a.id, a.id === model.activity.id)}
          <span class="plan-activity__icon">${icon(a.icon, { size: 22 })}</span>
          <span class="plan-activity__label">${a.label}</span>
          <span class="plan-activity__effort">${EFFORT_LABELS[a.exertion] ?? ''}<span class="visually-hidden"> effort</span></span>
        </label>`)}
      </div>
    </fieldset>

    <div class="plan-form__row">
      <fieldset class="plan-fieldset">
        <legend class="label">How long?</legend>
        <div class="segmented plan-form__segmented">
          ${DURATIONS.map((d) => html`<label class="segmented__option">${radio('plan-duration', d.minutes, d.minutes === choice.durationMinutes)}<span>${d.label}<span class="visually-hidden"> (${d.text})</span></span></label>`)}
        </div>
      </fieldset>
      <fieldset class="plan-fieldset">
        <legend class="label">When?</legend>
        <div class="segmented plan-form__segmented">
          ${RANGES.map((r) => html`<label class="segmented__option">${radio('plan-range', r.id, r.id === model.range.id)}<span>${r.label}</span></label>`)}
        </div>
      </fieldset>
    </div>

    <label class="switch plan-form__night">
      <span class="switch__text">
        <span class="switch__title">Include early morning &amp; night</span>
        <span class="switch__hint">When off, HeatWise only looks between ${clockLabel('05:00', hour12)} and ${clockLabel('22:00', hour12)}.</span>
      </span>
      <input type="checkbox" role="switch" name="plan-night" ${choice.includeNight ? 'checked' : ''}>
    </label>

    <p class="plan-form__how" id="plan-how">${icon('info', { size: 16 })}<span>${EFFORT_NOTES[model.activity.exertion]}</span></p>
  </section>`;
}

/** Feels-like, heat stress, air and UV for one window. */
function statsMarkup(win, fmt, { compact = false } = {}) {
  const aqi = aqiStat(win.maxAqi);
  const uv = uvStat(win.maxUv);
  if (compact) {
    return html`<p class="plan-option__meta">Feels like ${fmt.temp(win.maxFeels)} · AQI ${aqi.value} · UV ${uv.value}</p>`;
  }
  return html`<dl class="plan-stats">
    <div class="plan-stat"><dt>${icon('thermometer', { size: 15 })}Feels like</dt><dd><span class="plan-stat__value">${fmt.temp(win.maxFeels)}</span><span class="plan-stat__sub">at most</span></dd></div>
    <div class="plan-stat"><dt>${icon('gauge', { size: 15 })}Heat stress</dt><dd><span class="plan-stat__value">${fmt.temp(win.maxWbgt)}</span><span class="plan-stat__sub">WBGT estimate</span></dd></div>
    <div class="plan-stat"><dt>${icon('air', { size: 15 })}Air quality</dt><dd><span class="plan-stat__value">${aqi.value === '–' ? '–' : `AQI ${aqi.value}`}</span><span class="plan-stat__sub">${aqi.sub}</span></dd></div>
    <div class="plan-stat"><dt>${icon('uv', { size: 15 })}UV index</dt><dd><span class="plan-stat__value">${uv.value}</span><span class="plan-stat__sub">${uv.sub}</span></dd></div>
  </dl>`;
}

/** What the best window means, in one line. */
function bestSummary(model, win, fmt) {
  const duration = durationInfo(choice.durationMinutes).text;
  if (airDriven(win)) {
    const air = {
      1: 'Some risk (Caution) from the air — take it easy.',
      2: 'High risk from polluted air even at the best time — keep it short and easy.',
    }[win.level] ?? 'Risky air even at the best time.';
    return isNum(win.maxAqi) ? `${air} Air quality up to AQI ${Math.round(win.maxAqi)}.` : air;
  }
  const lead = {
    0: `Low risk for you for ${duration}.`,
    1: `Some risk (Caution) — take water and go easy.`,
    2: `High risk even at the best time — keep it short and rest in the shade.`,
  }[win.level] ?? `Risky even at the best time.`;
  return `${lead} Feels like up to ${fmt.temp(win.maxFeels)}.`;
}

function calendarButton(index, label, { iconOnly = false } = {}) {
  if (iconOnly) {
    return html`<button type="button" class="btn btn--icon btn--ghost plan-option__cal" data-action="add-calendar" data-id="${index}" aria-label="${`Add ${label} to your calendar`}" title="Add to calendar">${icon('calendar-plus')}</button>`;
  }
  return html`<button type="button" class="btn btn--primary" data-action="add-calendar" data-id="${index}">${icon('calendar-plus', { size: 18 })}<span>Add to calendar</span></button>`;
}

function optionsListMarkup(model, ctx, startAt = 1) {
  const { fmt } = ctx;
  const items = model.options.slice(startAt).map((option, k) => {
    const { win } = option;
    const index = startAt + k;
    const day = fmt.dayLabel(win.startTs, ctx.now);
    const range = fmt.timeRange(win.startTs, activityEnd(win));
    const stretch = stretchText(option, ctx);
    return html`<li class="plan-option risk-${win.level}">
      <span class="plan-option__rank" aria-hidden="true">${index + 1}</span>
      <div class="plan-option__body">
        <p class="plan-option__time"><span class="visually-hidden">Option ${index + 1}: </span><strong>${day}</strong> ${range}</p>
        <div class="plan-option__tags">
          ${riskBadge(win.level, { size: 'sm' })}
          ${index === model.soonest ? html`<span class="tag tag--brand">Soonest</span>` : ''}
        </div>
        ${statsMarkup(win, fmt, { compact: true })}
        ${stretch ? html`<p class="plan-option__stretch">${stretch}</p>` : ''}
      </div>
      ${calendarButton(index, `${day} ${range}`, { iconOnly: true })}
    </li>`;
  });
  return html`<ol class="plan-options" start="${startAt + 1}">${items}</ol>`;
}

function tipsMarkup(tips) {
  if (!tips?.length) return '';
  return html`<ul class="plan-tips">${tips.map((tip) => html`<li>${icon('check', { size: 16 })}<span>${tip}</span></li>`)}</ul>`;
}

/** Buttons that widen the search when nothing fits. */
function widenButtons(model) {
  const buttons = [];
  if (model.range.id === 'today' && model.moreDays) {
    buttons.push(html`<button type="button" class="btn btn--secondary" data-plan-set="range:3days" data-focus-key="plan-set-range">${icon('calendar', { size: 18 })}<span>Check the next 3 days</span></button>`);
  }
  if (choice.durationMinutes > 60) {
    buttons.push(html`<button type="button" class="btn btn--secondary" data-plan-set="duration:60" data-focus-key="plan-set-duration">${icon('clock', { size: 18 })}<span>Try 1 hour instead</span></button>`);
  }
  if (!choice.includeNight) {
    buttons.push(html`<button type="button" class="btn btn--ghost" data-plan-set="night:1" data-focus-key="plan-set-night">${icon('moon', { size: 18 })}<span>Include early morning &amp; night</span></button>`);
  }
  return buttons.length ? html`<div class="cluster plan-widen">${buttons}</div>` : '';
}

/** Nothing fits in the range (no hours left today, or no stretch long enough). */
function noneMarkup(model, ctx) {
  const hour12 = Boolean(ctx.fmt.hour12);
  const hoursText = choice.includeNight ? '' : ` between ${clockLabel('05:00', hour12)} and ${clockLabel('22:00', hour12)}`;
  const stretch = durationInfo(choice.durationMinutes).stretch;
  const title = model.result.consideredHours === 0
    ? `No time left ${model.range.text}${hoursText}`
    : `There isn’t ${stretch} stretch left ${model.range.text}${hoursText}`;
  return html`<section class="card plan-none" aria-labelledby="plan-results-title">
    <div class="plan-none__head">
      <span class="icon-circle icon-circle--lg">${icon('clock', { size: 26 })}</span>
      <div class="stack stack--s">
        <h2 id="plan-results-title" tabindex="-1">${title}</h2>
        <p class="muted">Try a longer range, a shorter activity, or include early morning and night.</p>
        ${forecastEndNote(model, ctx)}
      </div>
    </div>
    ${widenButtons(model)}
  </section>`;
}

/** "The forecast only goes up to …" when the chosen range runs past the end of the data. */
function forecastEndNote(model, ctx) {
  const endsEarly = (model.truncated || !model.moreDays) && model.range.id !== 'today';
  return endsEarly && isNum(model.lastTs)
    ? html`<p class="muted">The forecast only goes up to ${ctx.fmt.dateTime(model.lastTs)}.</p>`
    : '';
}

/** Even the best time is Very high or worse: suggest indoor alternatives. */
function noSafeMarkup(model, ctx) {
  const best = model.options[0].win;
  const air = airDriven(best);
  const ideas = air ? AIR_ALTERNATIVES : ALTERNATIVES;
  const alts = ideas[model.activity.id] ?? ideas.default;
  return html`<section class="card plan-nosafe risk-${best.level}" aria-labelledby="plan-results-title">
    <div class="plan-nosafe__head">
      <span class="icon-circle icon-circle--lg icon-circle--solid">${icon('alert-octagon', { size: 26 })}</span>
      <div class="stack stack--s">
        <h2 id="plan-results-title" tabindex="-1">No safe time for ${model.phrase} ${model.range.text}</h2>
        <p>${air
          ? html`Even the best time is <strong>${levelLabel(best.level)}</strong> risk for you, because of the polluted air. Choose an indoor option or move it to a day with cleaner air.`
          : html`Even the best time is <strong>${levelLabel(best.level)}</strong> risk for you. Choose an indoor option or move it to a cooler day.`}</p>
        ${forecastEndNote(model, ctx)}
      </div>
    </div>
    <h3 class="plan-nosafe__subtitle">Try this instead</h3>
    <ul class="plan-alts" role="list">
      ${alts.map((alt) => html`<li class="plan-alt">
        <span class="icon-circle icon-circle--sm">${icon(alt.icon, { size: 18 })}</span>
        <span class="plan-alt__text"><strong>${alt.title}</strong><span>${alt.detail}</span></span>
      </li>`)}
    </ul>
    ${widenButtons(model)}
    <details class="details plan-nosafe__least" id="plan-least">
      <summary>If you must go: the least risky times</summary>
      <div class="stack stack--m">
        ${tipsMarkup(best.tips)}
        ${optionsListMarkup(model, ctx, 0)}
      </div>
    </details>
  </section>`;
}

/** Normal case: the best window as a hero, plus other good times. */
function windowsMarkup(model, ctx) {
  const { fmt } = ctx;
  const best = model.options[0].win;
  const day = fmt.dayLabel(best.startTs, ctx.now);
  const range = fmt.timeRange(best.startTs, activityEnd(best));
  const others = model.options.length > 1;
  const stretch = stretchText(model.options[0], ctx);
  const allLow = model.options.slice(1).every((o) => o.win.level <= 1);
  return html`<div class="plan-results__grid${others ? '' : ' plan-results__grid--single'}">
    <section class="card card--hero plan-best risk-${best.level}" aria-labelledby="plan-results-title">
      <div class="plan-best__main">
        <div class="plan-best__top">
          <span class="plan-best__icon">${icon(model.activity.icon, { size: 22 })}</span>
          ${riskBadge(best.level, { size: 'md', suffix: ' risk' })}
        </div>
        <h2 class="plan-best__title" id="plan-results-title" tabindex="-1">
          <span class="plan-best__eyebrow">Best time for ${model.phrase}</span>
          <span class="plan-best__when"><span class="plan-best__day">${day}</span> <span class="plan-best__range">${range}</span></span>
        </h2>
        <p class="plan-best__summary">${bestSummary(model, best, fmt)}</p>
        ${stretch ? html`<p class="plan-best__stretch">${icon('clock', { size: 16 })}<span>${stretch}</span></p>` : ''}
      </div>
      <div class="plan-best__details">
        ${statsMarkup(best, fmt)}
        ${tipsMarkup(best.tips)}
      </div>
      <div class="plan-best__actions">
        ${calendarButton(0, `${day} ${range}`)}
      </div>
    </section>
    ${others ? html`<section class="card plan-others" aria-labelledby="plan-others-title">
      <h2 class="card__title" id="plan-others-title">${icon('list')}${allLow ? 'Other good times' : 'Other options'}</h2>
      ${optionsListMarkup(model, ctx, 1)}
      <p class="plan-others__note">${icon('info', { size: 14 })}Ranked by risk, heat stress, UV and air quality, then by how soon they start.</p>
    </section>` : ''}
  </div>`;
}

function resultsMarkup(model, ctx) {
  if (!model.options.length) return noneMarkup(model, ctx);
  if (model.result.noSafeWindow) return noSafeMarkup(model, ctx);
  return windowsMarkup(model, ctx);
}

function chartCardMarkup(model) {
  return html`<section class="card plan-chart" aria-labelledby="plan-chart-title">
    <div class="card__header">
      <h2 class="card__title" id="plan-chart-title">${icon('chart-bar')}Hour by hour</h2>
      <span class="card__actions plan-chart__range" id="plan-chart-range">${model.range.label}</span>
    </div>
    <div class="plan-chart__timeline" id="plan-timeline"></div>
    <p class="plan-chart__note" id="plan-chart-note">${chartNote(model)}</p>
  </section>`;
}

function chartNote(model) {
  const count = model.options.length;
  if (!count) return 'Bars show your overall heat and air risk for each hour.';
  return `Bars show your overall heat and air risk for each hour. Outlined: the ${count === 1 ? 'best time' : 'best times'} for ${model.phrase}.`;
}

/** Map search link (OpenStreetMap) — no API call, opens in a new tab. */
const mapSearchUrl = (query) => `https://www.openstreetmap.org/search?query=${encodeURIComponent(query)}`;

/** Address search that adds the town when the address doesn't already name it. */
function addressQuery(address, place) {
  const town = place?.name ?? '';
  return town && !address.toLowerCase().includes(town.toLowerCase()) ? `${address}, ${town}` : address;
}

function coolPlacesMarkup(ctx) {
  const places = Array.isArray(ctx.state?.coolPlaces) ? ctx.state.coolPlaces : [];
  const where = ctx.place ? placeLabel(ctx.place, { short: true }) : '';
  const list = places.length
    ? html`<ul class="list plan-cool__list" role="list">${places.map((p) => html`<li class="list__item plan-cool__item">
        <span class="icon-circle icon-circle--sm">${icon('snowflake', { size: 18 })}</span>
        <div class="list__body">
          <p class="list__title">${p.name}</p>
          ${p.address ? html`<p class="list__meta plan-cool__meta">${icon('map-pin', { size: 14 })}<span>${p.address}</span></p>` : ''}
          ${p.hours ? html`<p class="list__meta plan-cool__meta">${icon('clock', { size: 14 })}<span>${p.hours}</span></p>` : ''}
          ${p.notes ? html`<p class="plan-cool__notes">${p.notes}</p>` : ''}
        </div>
        <div class="list__actions">
          ${p.address ? html`<a class="btn btn--icon btn--ghost" href="${mapSearchUrl(addressQuery(p.address, ctx.place))}" target="_blank" rel="noopener noreferrer" aria-label="${`Show ${p.name} on a map (opens in a new tab)`}" title="Show on a map">${icon('map')}</a>` : ''}
          <button type="button" class="btn btn--icon btn--ghost" data-action="edit-cool" data-id="${p.id}" aria-label="${`Edit ${p.name}`}" title="Edit">${icon('edit')}</button>
          <button type="button" class="btn btn--icon btn--ghost" data-action="delete-cool" data-id="${p.id}" aria-label="${`Delete ${p.name}`}" title="Delete">${icon('trash')}</button>
        </div>
      </li>`)}</ul>`
    : html`<div class="plan-cool__empty">
        <p>No cool places saved yet. Libraries, shopping centres and community centres usually have air-conditioning and are free to visit.</p>
        <div class="cluster" role="group" aria-label="Quick add">
          ${COOL_SUGGESTIONS.map((name) => html`<button type="button" class="chip chip--sm" data-action="add-cool" data-name="${name}" data-focus-key="${`cool-suggest-${name}`}">${icon('plus', { size: 14 })}${name}</button>`)}
        </div>
      </div>`;

  return html`<section class="card plan-cool" aria-labelledby="plan-cool-title">
    <div class="card__header plan-cool__header">
      <span class="icon-circle">${icon('snowflake')}</span>
      <div class="plan-cool__heading">
        <h2 class="card__title" id="plan-cool-title" tabindex="-1">Your cool places</h2>
        <p class="card__subtitle">Air-conditioned places to spend the hottest hours.</p>
      </div>
      <div class="card__actions">
        <button type="button" class="btn btn--secondary btn--sm" id="cool-add" data-action="add-cool">${icon('plus', { size: 16 })}<span>Add<span class="visually-hidden"> a cool place</span></span></button>
      </div>
    </div>
    ${list}
    <div class="plan-cool__find">
      ${where ? html`<a class="btn btn--secondary plan-cool__search" href="${mapSearchUrl(`library near ${where}`)}" target="_blank" rel="noopener noreferrer">
        ${icon('map', { size: 18 })}<span>Find cooling centres near you</span>${icon('external-link', { size: 16 })}<span class="visually-hidden"> (opens OpenStreetMap in a new tab)</span>
      </a>` : ''}
      <p class="note">${icon('info', { size: 18 })}<span>Many councils open free cooling centres during heatwaves. Check your local government’s website, or call them, for the official list and opening hours.</span></p>
    </div>
  </section>`;
}

/** No place / loading / error: what to show instead of the planner. */
function statusMarkup(kind, ctx) {
  if (kind === 'loading') {
    return html`<section class="card plan-loading" aria-busy="true" aria-label="Loading the forecast">${skeleton(6)}</section>`;
  }
  if (kind === 'no-place') {
    return html`<section class="card">${emptyState({
      icon: 'map-pin',
      title: 'Choose a location to plan your day',
      body: 'HeatWise needs a forecast to find the safest times. Pick your town or city — or explore a real heatwave replay with no setup.',
      action: html`<button type="button" class="btn btn--primary" id="plan-choose" data-action="choose-place">${icon('map-pin', { size: 18 })}<span>Choose a location</span></button>
        <a class="btn btn--secondary" id="plan-replay" href="#/replay">${icon('history', { size: 18 })}<span>Try a heatwave replay</span></a>`,
    })}</section>`;
  }
  const message = kind === 'no-risk'
    ? 'HeatWise couldn’t work out the risk for this forecast.'
    : (ctx.session?.error || 'Couldn’t load the forecast. Check your connection and try again.');
  return html`<section class="card">${emptyState({
    icon: 'wifi-off',
    title: 'The planner can’t run right now',
    body: message,
    action: html`<button type="button" class="btn btn--primary" id="plan-retry" data-action="retry">${icon('refresh', { size: 18 })}<span>Try again</span></button>`,
  })}</section>`;
}

/** Which version of the page to show. */
function viewKind(ctx) {
  if (ctx.bundle?.hours?.length && ctx.risk?.hours?.length) return 'ready';
  if (ctx.mode === 'live' && !ctx.place) return 'no-place';
  if (ctx.bundle?.hours?.length) return 'no-risk';
  if (ctx.session?.status === 'loading' || ctx.session?.status === 'idle') return 'loading';
  return 'error';
}

/* ------------------------------------------------------------------------------------------------
 * Timeline
 * ---------------------------------------------------------------------------------------------- */

function chartOptions(ctx, model) {
  const count = Math.max(24, model.endIndex - model.nowIndex + 1);
  const noSafe = model.result.noSafeWindow;
  return {
    bundle: ctx.bundle,
    risk: ctx.risk,
    fmt: ctx.fmt,
    startIndex: model.nowIndex,
    count,
    nowIndex: model.nowIndex,
    metric: 'heat',
    height: 190,
    highlights: model.options.map(({ win }, n) => ({
      startIndex: win.startIndex,
      endIndex: win.endIndex,
      label: n === 0 ? (noSafe ? 'Least risky' : 'Best') : `Option ${n + 1}`,
    })),
  };
}

/** Mount the timeline, or move the existing one into the new page and update it. */
function placeChart(root, ctx, model) {
  const slot = root.querySelector('#plan-timeline');
  if (!slot) return;
  const options = chartOptions(ctx, model);
  if (chart?.el) {
    slot.replaceChildren(chart.el);
    chart.handle.update(options);
    return;
  }
  const handle = mountTimeline(slot, options);
  chart = { handle, el: slot.firstElementChild };
}

function destroyChart() {
  try {
    chart?.handle?.destroy();
  } catch (err) {
    console.warn('HeatWise: timeline cleanup failed', err);
  }
  chart = null;
}

/** Leaving the Plan page (not just re-rendering it): forget page-level state. */
function onAbort() {
  if (String(location.hash).startsWith('#/plan')) return;
  destroyChart();
  handledHash = null;
  current = null;
  lastResultsMarkup = '';
}

/* ------------------------------------------------------------------------------------------------
 * Updating the results in place (form changes and replay ticks)
 * ---------------------------------------------------------------------------------------------- */

/** CSS selector that finds "the same" control after its container is redrawn. */
function focusSelector(el) {
  if (!(el instanceof HTMLElement)) return null;
  if (el.dataset.focusKey) return `[data-focus-key="${CSS.escape(el.dataset.focusKey)}"]`;
  if (el.dataset.action && el.dataset.id) return `[data-action="${CSS.escape(el.dataset.action)}"][data-id="${CSS.escape(el.dataset.id)}"]`;
  if (el.id) return `#${CSS.escape(el.id)}`;
  return null;
}

/** Redraw part of the page while keeping keyboard focus on the same control (or its section). */
function redrawKeepingFocus(container, markup) {
  const active = document.activeElement;
  const inside = active instanceof HTMLElement && container.contains(active);
  const selector = inside ? focusSelector(active) : null;
  setHTML(container, markup);
  if (!inside) return;
  const target = (selector && container.querySelector(selector)) || container.querySelector('#plan-results-title');
  target?.focus({ preventScroll: true });
}

/**
 * Recompute the plan and refresh the results, the timeline and the explanation.
 * @param {object} ctx
 * @param {{ say?: boolean, focusResults?: boolean }} [options] say: announce the new best time
 */
function refreshResults(ctx, { say = false, focusResults = false } = {}) {
  if (!current?.root) return;
  const root = current.root;
  const model = buildModel(ctx);
  current.model = model;

  const container = root.querySelector('#plan-results');
  const markup = String(resultsMarkup(model, ctx));
  if (container && markup !== lastResultsMarkup) {
    redrawKeepingFocus(container, raw(markup));
    lastResultsMarkup = markup;
  }
  if (chart) chart.handle.update(chartOptions(ctx, model));

  const note = root.querySelector('#plan-chart-note');
  if (note) note.textContent = chartNote(model);
  const rangeLabel = root.querySelector('#plan-chart-range');
  if (rangeLabel) rangeLabel.textContent = model.range.label;
  const how = root.querySelector('#plan-how span');
  if (how) how.textContent = EFFORT_NOTES[model.activity.exertion];

  if (focusResults) root.querySelector('#plan-results-title')?.focus({ preventScroll: false });
  if (say) announce(summarySentence(model, ctx));
}

/** Tick the form control that matches the current choice (after a "widen" button changed it). */
function syncForm(root) {
  const set = (name, value) => {
    const input = root.querySelector(`input[name="${name}"][value="${CSS.escape(String(value))}"]`);
    if (input) input.checked = true;
  };
  set('plan-activity', choice.activityId);
  set('plan-duration', choice.durationMinutes);
  set('plan-range', choice.range);
  const night = root.querySelector('input[name="plan-night"]');
  if (night) night.checked = choice.includeNight;
}

/* ------------------------------------------------------------------------------------------------
 * Calendar export
 * ---------------------------------------------------------------------------------------------- */

const DEVICE_ZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
})();

/** The app's own address (for the event's link back), or '' on file:// and other odd origins. */
function appLink(hash) {
  const base = String(location.href).split('#')[0];
  return /^https?:/i.test(base) ? `${base}${hash}` : '';
}

function addToCalendar(index) {
  const ctx = current?.ctx;
  const model = current?.model;
  const option = model?.options?.[Number(index)];
  const win = option?.win;
  if (!ctx || !win) return;
  if (ctx.mode === 'replay') {
    toast('This replay happened in the past, so there is nothing to add to your calendar. Exit the replay to plan with your live forecast.');
    return;
  }
  const { fmt } = ctx;
  const endTs = activityEnd(win);
  const where = ctx.place ? placeLabel(ctx.place, { short: true }) : '';
  const zoneNote = where && DEVICE_ZONE && DEVICE_ZONE !== fmt.timeZone ? ` (${ctx.place.name} time)` : '';
  const aqi = aqiStat(win.maxAqi);
  const uv = uvStat(win.maxUv);
  const lines = [
    `Safest time for ${model.phrase}${where ? ` in ${where}` : ''}: ${fmt.weekdayLong(win.startTs)}, ${fmt.dateShort(win.startTs)}, ${fmt.timeRange(win.startTs, endTs)}${zoneNote}.`,
    `Risk for you: ${levelLabel(win.level)}.${stretchText(option, ctx) ? ` ${stretchText(option, ctx)}.` : ''}`,
    `Feels like up to ${fmt.temp(win.maxFeels)} · Heat stress (WBGT estimate) up to ${fmt.temp(win.maxWbgt)} · Air quality: ${aqi.value === '–' ? 'no data' : `AQI ${aqi.value} (${aqi.sub})`} · UV up to ${uv.value}.`,
  ];
  if (win.tips?.length) lines.push('', 'Tips:', ...win.tips.map((tip) => `• ${tip}`));
  lines.push('', 'Forecasts change: check HeatWise again before you go.');

  const ok = downloadICS(`heatwise-${model.activity.id}-${fmt.dateKey(win.startTs)}-${fmt.time(win.startTs)}`, [{
    uid: `plan-${model.activity.id}-${win.startTs}-${choice.durationMinutes}`,
    title: `${model.activity.label} — safest time`,
    description: lines.join('\n'),
    startTs: win.startTs,
    endTs,
    location: where,
    alarmMinutes: 30,
    url: appLink('#/plan'),
  }]);
  if (ok) {
    toast('Calendar file downloaded. Open it to add the event (with a 30-minute reminder) to your calendar.', { type: 'success', timeout: 6000 });
  } else {
    toast('Sorry, the calendar file couldn’t be created on this device.', { type: 'error' });
  }
}

/* ------------------------------------------------------------------------------------------------
 * Cool places: add / edit / delete
 * ---------------------------------------------------------------------------------------------- */

function coolFormMarkup(place, { suggest = false } = {}) {
  const v = (key) => place?.[key] ?? '';
  return html`<form class="cool-form" id="cool-form" novalidate>
    <div class="field">
      <label class="label" for="cool-name">Name</label>
      <input class="input" id="cool-name" name="name" type="text" maxlength="120" autocomplete="off" required
        aria-describedby="cool-name-error" value="${v('name')}" placeholder="e.g. City library">
      <p class="field__error" id="cool-name-error" hidden>Please enter a name.</p>
    </div>
    ${suggest ? html`<div class="cluster cool-form__suggest" role="group" aria-label="Suggestions">
      ${COOL_SUGGESTIONS.map((name) => html`<button type="button" class="chip chip--sm" data-suggest="${name}">${name}</button>`)}
    </div>` : ''}
    <div class="field">
      <label class="label" for="cool-address">Address <span class="label__optional">(optional)</span></label>
      <input class="input" id="cool-address" name="address" type="text" maxlength="240" autocomplete="off" value="${v('address')}" placeholder="Street and town">
    </div>
    <div class="field">
      <label class="label" for="cool-hours">Opening hours <span class="label__optional">(optional)</span></label>
      <input class="input" id="cool-hours" name="hours" type="text" maxlength="120" autocomplete="off" value="${v('hours')}" placeholder="e.g. Mon–Sat 9 am–6 pm">
    </div>
    <div class="field">
      <label class="label" for="cool-notes">Notes <span class="label__optional">(optional)</span></label>
      <textarea class="textarea" id="cool-notes" name="notes" maxlength="1000" rows="3" placeholder="e.g. Free entry, water fountain, seats near the door">${v('notes')}</textarea>
    </div>
  </form>`;
}

/**
 * Open the add/edit form.
 * @param {object|null} existing cool place to edit, or null to add
 * @param {string} [presetName] name to start with (from a quick-add chip)
 */
function openCoolPlaceForm(existing, presetName = '') {
  const ctx = current?.ctx;
  if (!ctx) return;
  const editing = Boolean(existing);
  const modal = openModal({
    title: editing ? `Edit ${existing.name}` : 'Add a cool place',
    body: coolFormMarkup(existing ?? { name: presetName }, { suggest: !editing && !presetName }),
    className: 'modal--cool-place',
    initialFocus: '#cool-name',
    actions: [
      { id: 'cancel', label: 'Cancel', variant: 'ghost' },
      { id: 'save', label: editing ? 'Save changes' : 'Save place', variant: 'primary', onClick: () => {} },
    ],
  });
  const form = modal.el.querySelector('#cool-form');
  const save = modal.el.querySelector('[data-modal-action="save"]');
  // The footer button submits the form, so Enter in a text field saves too.
  save.setAttribute('type', 'submit');
  save.setAttribute('form', 'cool-form');

  const nameInput = form.querySelector('#cool-name');
  const nameError = form.querySelector('#cool-name-error');
  const showError = (show) => {
    nameError.hidden = !show;
    nameInput.setAttribute('aria-invalid', show ? 'true' : 'false');
  };
  nameInput.addEventListener('input', () => { if (nameInput.value.trim()) showError(false); });
  form.addEventListener('click', (event) => {
    const chip = event.target instanceof Element ? event.target.closest('[data-suggest]') : null;
    if (!chip) return;
    nameInput.value = chip.dataset.suggest;
    showError(false);
    nameInput.focus();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const name = String(data.get('name') ?? '').trim();
    if (!name) {
      showError(true);
      nameInput.focus();
      return;
    }
    ctx.actions.upsertCoolPlace({
      ...(existing ? { id: existing.id } : {}),
      name,
      address: String(data.get('address') ?? '').trim(),
      hours: String(data.get('hours') ?? '').trim(),
      notes: String(data.get('notes') ?? '').trim(),
    });
    modal.close('saved');
    toast(editing ? `Saved changes to ${name}.` : `${name} was added to your cool places.`, { type: 'success' });
  });
}

async function deleteCoolPlace(id) {
  const ctx = current?.ctx;
  const place = ctx?.state?.coolPlaces?.find((p) => p.id === id);
  if (!place) return;
  const confirmed = await confirmDialog({
    title: `Delete ${place.name}?`,
    message: 'It will be removed from your cool places and your printed heat plan.',
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!confirmed) return;
  (current?.ctx ?? ctx).actions.removeCoolPlace(id);
  toast(`${place.name} was deleted.`);
  // The list re-renders; put keyboard focus somewhere sensible.
  requestAnimationFrame(() => document.getElementById('cool-add')?.focus({ preventScroll: true }));
}

/* ------------------------------------------------------------------------------------------------
 * Events
 * ---------------------------------------------------------------------------------------------- */

function wire(root, ctx) {
  const { signal } = ctx;
  if (signal && signal === wiredSignal) return; // already listening for this render's lifetime
  wiredSignal = signal ?? null;

  delegate(root, 'change', 'input[name^="plan-"]', (event, input) => {
    if (input.name === 'plan-activity') choice.activityId = input.value;
    else if (input.name === 'plan-duration') choice.durationMinutes = Number(input.value);
    else if (input.name === 'plan-range') choice.range = input.value;
    else if (input.name === 'plan-night') choice.includeNight = input.checked;
    if (current?.ctx) refreshResults(current.ctx, { say: true });
  }, { signal });

  delegate(root, 'click', '[data-plan-set]', (event, button) => {
    const [key, value] = String(button.dataset.planSet).split(':');
    if (key === 'range') choice.range = value;
    else if (key === 'duration') choice.durationMinutes = Number(value);
    else if (key === 'night') choice.includeNight = value === '1';
    syncForm(root);
    if (current?.ctx) refreshResults(current.ctx, { say: true, focusResults: true });
  }, { signal });

  delegate(root, 'click', '[data-action]', (event, el) => {
    const action = el.dataset.action;
    const c = current?.ctx ?? ctx;
    if (action === 'add-calendar') addToCalendar(el.dataset.id);
    else if (action === 'add-cool') openCoolPlaceForm(null, el.dataset.name ?? '');
    else if (action === 'edit-cool') {
      const place = c.state?.coolPlaces?.find((p) => p.id === el.dataset.id);
      if (place) openCoolPlaceForm(place);
    } else if (action === 'delete-cool') deleteCoolPlace(el.dataset.id);
    else if (action === 'choose-place') c.actions.openPlacePicker();
    else if (action === 'retry') c.actions.refresh({ force: true });
  }, { signal });
}

/* ------------------------------------------------------------------------------------------------
 * View API
 * ---------------------------------------------------------------------------------------------- */

/**
 * Render the Plan view.
 * @param {HTMLElement} root the <main> element
 * @param {object} ctx view context from app.js
 */
export function render(root, ctx) {
  // A new deep link (e.g. from Today's quick-plan card) sets the form once.
  if (location.hash !== handledHash) {
    applyQuery(ctx.route?.query ?? {});
    handledHash = location.hash;
  }
  ctx.signal?.addEventListener('abort', onAbort, { once: true });

  const kind = viewKind(ctx);
  current = { root, ctx, model: null };
  let model = null;
  if (kind === 'ready') {
    try {
      model = buildModel(ctx);
    } catch (err) {
      console.error('HeatWise: the planner failed', err);
    }
  }
  current.model = model;
  const resultsHtml = model ? resultsMarkup(model, ctx) : '';
  lastResultsMarkup = String(resultsHtml);

  setHTML(root, html`<div class="view view--plan" data-kind="${model ? 'ready' : kind}">
    ${headerMarkup(ctx)}
    ${model ? html`
      ${formMarkup(ctx, model)}
      <div class="plan-results" id="plan-results">${resultsHtml}</div>
      ${chartCardMarkup(model)}` : statusMarkup(kind === 'ready' ? 'no-risk' : kind, ctx)}
    ${coolPlacesMarkup(ctx)}
  </div>`);

  if (model) placeChart(root, ctx, model);
  else destroyChart();
  wire(root, ctx);
}

/**
 * Fast path when only "now" moved (replay tick or a new hour): refresh results and the timeline.
 * @param {HTMLElement} root
 * @param {object} ctx
 */
export function update(root, ctx) {
  const ready = root.querySelector('.view--plan[data-kind="ready"]');
  if (!ready || current?.root !== root || current?.ctx?.bundle !== ctx.bundle || viewKind(ctx) !== 'ready') {
    render(root, ctx);
    return;
  }
  current.ctx = ctx;
  refreshResults(ctx);
}
