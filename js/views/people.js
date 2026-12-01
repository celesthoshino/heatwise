/**
 * HeatWise · People view (#/people) — check on the people who matter.
 *
 * Many heat deaths happen at home, among people who live alone (BC Coroners Service, 2021 heat dome).
 * This page turns that into a routine:
 *  - Each person gets their own risk for today, worked out from a small profile (age, living alone,
 *    home cooling, health condition) with the same engine as your own risk (risk.js).
 *  - On hot days (High or above) their usual check-in times become a schedule; very hot days (Very high
 *    or above) add one extra check. "Mark checked in" records the time.
 *  - "Message" writes a ready-to-send text (copy, share, SMS or call), and "Remind me" downloads
 *    calendar reminders (.ics) for every hot day in the forecast.
 *  - A visit checklist and a printable heat plan (js/print-plan.js) round it off.
 *
 * In a replay, check-ins you mark are practice only: they are kept in memory, never saved.
 */
import {
  html, setHTML, icon, riskBadge, levelLabel, levelIcon, toast, openModal, confirmDialog, announce, delegate,
  copyText, shareText, emptyState,
} from '../ui.js';
import { computeRisk, vulnerability } from '../risk.js';
import { downloadICS } from '../ics.js';
import {
  printHeatPlan, preparePrintPlan, isPrintPlanReady, personProfile, dialable, clockLabel, clockMinutes,
  extraCheckTime, RELATION_LABELS, AGE_LABELS,
} from '../print-plan.js';
import { emergencySigns } from '../content/health.js';

export const meta = { title: 'People' };

const HOUR_MS = 3600 * 1000;
const MINUTE_MS = 60 * 1000;
const DUE_EARLY_MS = 30 * MINUTE_MS; // a check-in counts as "due" from 30 minutes before its time
const MAX_TIMES = 6;
const TIME_PRESETS = ['08:00', '10:00', '12:00', '14:00', '16:00', '18:00', '20:00'];
const BC_REPORT_URL = 'https://www2.gov.bc.ca/assets/gov/birth-adoption-death-marriage-and-divorce/deaths/coroners-service/death-review-panel/extreme_heat_death_review_panel_report.pdf';

/** Things to check on a call or visit (detail can use the formatter and the emergency number). */
const VISIT_ITEMS = [
  {
    id: 'water',
    title: 'Are they drinking enough water?',
    detail: () => 'Offer a drink now and leave a full bottle or jug within reach. If a doctor limits their fluids, ask how much they should drink in the heat.',
  },
  {
    id: 'home',
    title: 'Is their home too hot?',
    detail: (ctx) => `Close curtains on sunny windows. Above about ${ctx.fmt.temp(35)} a fan isn’t enough — help them get somewhere cool.`,
  },
  {
    id: 'signs',
    title: 'Any signs of heat illness?',
    detail: (ctx) => 'Dizziness, headache, nausea or heavy sweating: move them somewhere cool, put cool, damp cloths on their skin and give sips of water. '
      + 'Get medical help right away if they are throwing up, or if their symptoms get worse or last longer than 1 hour. '
      + `Call ${ctx.emergency?.number || '112'} right away if the person ${emergencySigns(ctx.fmt)}.`,
  },
  { id: 'cool', title: 'Do they have a plan to cool off?', detail: () => 'A cool shower, damp cloths on the skin, or a few hours somewhere air-conditioned.' },
  { id: 'meds', title: 'Are their medicines stored somewhere cool?', detail: () => 'Heat can damage some medicines. Keep them out of the sun, and ask a pharmacist if unsure.' },
  {
    id: 'call',
    title: 'Do they know who to call?',
    detail: (ctx) => `Make sure your number and ${ctx.emergency?.number || '112'} are written down by the phone.`,
  },
];

/* ------------------------------------------------------------------------------------------------
 * Module state
 * ---------------------------------------------------------------------------------------------- */

/** The latest render: { root, ctx }. Event handlers read from here. */
let current = null;

/** Ticked visit-checklist items (for this visit; "Clear" resets them). */
const visitTicks = new Set();

/** Replay mode: practice check-ins by person id (memory only, never saved). */
const practiceCheckins = new Map();

/** Each person's risk, computed once per forecast bundle: bundle → Map(profile key → RiskResult). */
const riskCache = new WeakMap();

/** The signal our delegated listeners are tied to (so a local re-render never wires them twice). */
let wiredSignal = null;

/** Check-in states shown by the last render ("done,due|later"), to notice when one changes. */
let renderedStatuses = '';

/** A short fingerprint of everyone's check-in states. */
const statusSignature = (infos) => infos.map((i) => i.schedule.items.map((t) => t.status).join(',')).join('|');

/* ------------------------------------------------------------------------------------------------
 * Small helpers
 * ---------------------------------------------------------------------------------------------- */

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

/** First word of a name ("Mary Collins" → "Mary"). */
const firstName = (name) => String(name ?? '').trim().split(/\s+/)[0] || 'there';

/** Up to two initials for the avatar ("Mary Collins" → "MC", "Dad" → "D"). */
function initials(name) {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : words.slice(0, 1);
  return letters.map((w) => Array.from(w)[0] ?? '').join('').toUpperCase() || '?';
}

/** Sorted, de-duplicated 'HH:MM' times. */
const sortTimes = (times) => [...new Set((times ?? []).filter((t) => clockMinutes(t) !== null))]
  .sort((a, b) => clockMinutes(a) - clockMinutes(b));

/** sms: link with a prefilled message (the "?&body=" form works on both iOS and Android). */
const smsHref = (phone, text) => `sms:${phone}?&body=${encodeURIComponent(text)}`;

/** The person's check-ins: saved ones live, practice ones in a replay. (Today's check-in card uses it too.) */
export function checkinsFor(ctx, person) {
  if (ctx.mode === 'replay') return practiceCheckins.get(person.id) ?? [];
  return Array.isArray(person.checkins) ? person.checkins : [];
}

/**
 * Record a practice check-in during a replay (memory only, never saved). Today's check-in card uses it too.
 * @param {string} id person id
 * @param {number} ts the replay time
 * @returns {() => void} undoes this check-in
 */
export function addPracticeCheckin(id, ts) {
  practiceCheckins.set(id, [...(practiceCheckins.get(id) ?? []), ts]);
  return () => practiceCheckins.set(id, (practiceCheckins.get(id) ?? []).filter((t) => t !== ts));
}

/** Each person's RiskResult for the current bundle (cached; profiles with the same answers share one). */
function personRisk(ctx, person) {
  if (!ctx.bundle?.hours?.length) return null;
  const profile = personProfile(person);
  const key = JSON.stringify([profile.ageGroup, profile.livesAlone, profile.homeCooling, profile.conditions.length > 0]);
  let byProfile = riskCache.get(ctx.bundle);
  if (!byProfile) {
    byProfile = new Map();
    riskCache.set(ctx.bundle, byProfile);
  }
  if (!byProfile.has(key)) {
    let risk = null;
    try {
      risk = computeRisk(ctx.bundle, profile, { now: ctx.now, fmt: ctx.fmt });
    } catch (err) {
      console.warn('HeatWise: could not work out a person\'s risk', err);
    }
    byProfile.set(key, risk);
  }
  return byProfile.get(key);
}

/** Index of the local day containing "now" in a risk result (or -1). */
function todayIndexOf(ctx, risk) {
  const nowIndex = clamp(Math.round(Number(ctx.nowIndex) || 0), 0, risk.hours.length - 1);
  const fromHour = risk.hours[nowIndex]?.dayIndex;
  if (isNum(fromHour) && fromHour >= 0) return fromHour;
  const key = ctx.fmt.dateKey(ctx.now);
  return risk.days.findIndex((d) => d.date === key);
}

/** Epoch ms of a wall-clock 'HH:MM' on a forecast day, in the place's time zone (DST-safe). */
function localTs(ctx, day, hhmm) {
  const minutes = clockMinutes(hhmm);
  if (!day || minutes === null) return null;
  const hour = Math.floor(minutes / 60);
  const hours = ctx.bundle.hours;
  const from = isNum(day.startIndex) ? day.startIndex : 0;
  const to = isNum(day.endIndex) ? day.endIndex : hours.length - 1;
  for (let i = from; i <= to; i += 1) {
    if (ctx.fmt.parts(hours[i]?.ts)?.hour === hour) return hours[i].ts + (minutes % 60) * MINUTE_MS;
  }
  return isNum(day.ts) ? day.ts + minutes * MINUTE_MS : null;
}

/** Start and end (ms) of a forecast day. */
function dayBounds(ctx, day) {
  const hours = ctx.bundle.hours;
  const start = hours[day.startIndex]?.ts ?? day.ts;
  const end = (hours[day.endIndex]?.ts ?? day.ts + 23 * HOUR_MS) + HOUR_MS;
  return { start, end };
}

/**
 * Today's check-in times for a person and how each one stands.
 * Each time "owns" the part of the day closest to it, and a check-in in that part ticks it off.
 * @returns {{ needed: boolean, items: Array<{ time, ts, extra, status: 'done'|'due'|'missed'|'later' }>, next: object|null }}
 */
function buildSchedule(ctx, person, day, checkins) {
  if (!day || day.level < 2) return { needed: false, items: [], next: null };
  const times = sortTimes(person.checkTimes).map((time) => ({ time, extra: false }));
  if (day.level >= 3) {
    const extra = extraCheckTime(person.checkTimes);
    if (extra) times.push({ time: extra, extra: true });
  }
  times.sort((a, b) => clockMinutes(a.time) - clockMinutes(b.time));
  const { start, end } = dayBounds(ctx, day);
  const items = times.map((t) => ({ ...t, ts: localTs(ctx, day, t.time) })).filter((t) => isNum(t.ts));
  items.forEach((item, k) => {
    const slotStart = k === 0 ? start : (items[k - 1].ts + item.ts) / 2;
    const slotEnd = k === items.length - 1 ? end : (item.ts + items[k + 1].ts) / 2;
    const done = checkins.some((c) => c >= slotStart && c < slotEnd);
    if (done) item.status = 'done';
    else if (ctx.now >= slotEnd) item.status = 'missed';
    else if (ctx.now >= item.ts - DUE_EARLY_MS) item.status = 'due';
    else item.status = 'later';
  });
  return { needed: true, items, next: items.find((i) => i.status === 'due' || i.status === 'later') ?? null };
}

/**
 * Everything the card, message and reminders need for one person.
 * @returns {object} info ({ person, risk, today, ... } — risk fields are null without a forecast)
 */
function personInfo(ctx, person) {
  const checkins = checkinsFor(ctx, person);
  const last = checkins.length ? Math.max(...checkins) : null;
  const risk = personRisk(ctx, person);
  const base = { person, risk: null, today: null, todayIndex: -1, tomorrow: null, week: [], remaining: null, driver: 'heat', schedule: { needed: false, items: [], next: null }, checkins, last, nextHot: null };
  if (!risk?.days?.length) return base;
  const todayIndex = todayIndexOf(ctx, risk);
  const today = risk.days[todayIndex] ?? null;
  if (!today) return { ...base, risk };

  const nowIndex = clamp(Math.round(Number(ctx.nowIndex) || 0), 0, risk.hours.length - 1);
  let remaining = 0;
  for (let i = Math.max(nowIndex, today.startIndex ?? nowIndex); i <= (today.endIndex ?? nowIndex); i += 1) {
    remaining = Math.max(remaining, risk.hours[i]?.level ?? 0);
  }
  const driver = (today.airLevel ?? 0) > (today.heatLevel ?? 0) ? 'air' : 'heat';
  const upcoming = risk.days.slice(todayIndex + 1);
  return {
    ...base,
    risk,
    today,
    todayIndex,
    tomorrow: risk.days[todayIndex + 1] ?? null,
    week: risk.days.slice(todayIndex, todayIndex + 7),
    remaining,
    driver,
    schedule: buildSchedule(ctx, person, today, checkins),
    nextHot: upcoming.find((d) => d.level >= 2) ?? null,
  };
}

/* ------------------------------------------------------------------------------------------------
 * Ready-to-send message
 * ---------------------------------------------------------------------------------------------- */

/**
 * A friendly text for a person, based on their risk today (or tomorrow).
 * It keeps plain ' apostrophes (unlike the rest of the page): a curly ’ would make the phone send the
 * SMS in a format that fits 70 characters per message instead of 160.
 * @param {object} ctx
 * @param {object} info from personInfo()
 * @returns {string}
 */
export function messageText(ctx, info) {
  const fmt = ctx.fmt;
  const hi = `Hi ${firstName(info.person.name)},`;
  const help = 'Call me if you need anything.';
  const plain = `${hi} just checking in — how are you doing today? Let me know if you need anything.`;
  const today = info.today;
  if (!today) return plain;
  const next = info.schedule.next;
  const nextLine = next ? ` I'll check in again around ${clockLabel(next.time, fmt.hour12)}.` : '';

  if (info.remaining >= 2 && info.driver === 'air') {
    const aqi = isNum(today.aqiMax) ? ` (AQI up to ${Math.round(today.aqiMax)})` : '';
    return `${hi} the air is polluted today${aqi}. Please keep windows and doors closed and stay inside if you can. If it gets too hot indoors, go somewhere cool with clean air. How are you feeling? ${help}${nextLine}`;
  }
  if (info.remaining >= 2) {
    const when = isNum(today.feelsMaxTs) && today.feelsMaxTs > ctx.now ? ` around ${fmt.time(today.feelsMaxTs)}` : '';
    const peak = isNum(today.feelsMax) ? ` (feels like up to ${fmt.temp(today.feelsMax)}${when})` : '';
    return `${hi} it's ${today.level >= 3 ? 'very hot' : 'hot'} today${peak}. How are you feeling? Please keep drinking water, close the curtains on sunny windows and stay somewhere cool during the hottest hours. ${help}${nextLine}`;
  }
  if (today.level >= 2) {
    return `${hi} it's been a hot day. How are you feeling? Please keep drinking water, and cool off with a shower or a damp cloth before bed. ${help}`;
  }
  if (info.tomorrow?.level >= 2) {
    const peak = isNum(info.tomorrow.feelsMax) ? ` (feels like up to ${fmt.temp(info.tomorrow.feelsMax)})` : '';
    return `${hi} it's going to be ${info.tomorrow.level >= 3 ? 'very hot' : 'hot'} tomorrow${peak}. Have you got plenty of water and somewhere cool to go? I'll check in on you tomorrow. ${help}`;
  }
  if (today.level === 1) return `${hi} it's warm today. How are you doing? Remember to drink plenty of water. ${help}`;
  return plain;
}

/* ------------------------------------------------------------------------------------------------
 * Calendar reminders
 * ---------------------------------------------------------------------------------------------- */

/** Check-in reminder events for every hot day (High or above) from today, future times only. */
function checkinEvents(ctx, info) {
  const { person, risk } = info;
  if (!risk || info.todayIndex < 0) return [];
  const fmt = ctx.fmt;
  const number = ctx.emergency?.number || '112';
  const phone = person.phone ? `Phone: ${person.phone}.` : '';
  const events = [];
  const nowTs = Date.now();
  for (const day of risk.days.slice(info.todayIndex)) {
    if (day.level < 2) continue;
    const extra = day.level >= 3 ? extraCheckTime(person.checkTimes) : null;
    const times = sortTimes([...(person.checkTimes ?? []), ...(extra ? [extra] : [])]);
    for (const time of times) {
      const ts = localTs(ctx, day, time);
      if (!isNum(ts) || ts <= nowTs) continue;
      const isExtra = time === extra && !(person.checkTimes ?? []).includes(time);
      const feels = isNum(day.feelsMax) ? ` (feels like up to ${fmt.temp(day.feelsMax)})` : '';
      events.push({
        uid: `checkin-${person.id}-${day.date}-${time.replace(':', '')}`,
        title: `Check on ${person.name}${isExtra ? ' — extra check, very hot day' : ''}`,
        description: [
          `${fmt.weekdayLong(day.ts)}: ${levelLabel(day.level)} heat risk for ${person.name}${feels}.`,
          'Call or visit. Ask if they are drinking water, if their home is too hot, and how they feel.',
          phone,
          `Heat stroke is an emergency. Call ${number} right away if ${firstName(person.name)} ${emergencySigns(fmt)}.`,
        ].filter(Boolean).join('\n'),
        startTs: ts,
        endTs: ts + 15 * MINUTE_MS,
        alarmMinutes: 0,
        transparent: true,
      });
    }
  }
  return events;
}

function downloadReminders(ctx, infos) {
  if (ctx.mode === 'replay') {
    toast('This replay happened in the past, so there are no reminders to add. Exit the replay to set up reminders for your live forecast.');
    return;
  }
  if (!ctx.bundle) {
    toast('Reminders need a forecast. Choose a location first.');
    return;
  }
  const events = infos.flatMap((info) => checkinEvents(ctx, info));
  const names = infos.map((info) => firstName(info.person.name));
  if (!events.length) {
    toast(`No hot days (High or above) for ${names.length === 1 ? names[0] : 'anyone'} in the forecast, so there is nothing to add yet.`, { timeout: 6000 });
    return;
  }
  const file = infos.length === 1 ? `heatwise-check-ins-${infos[0].person.name}` : 'heatwise-check-ins';
  const ok = downloadICS(file, events);
  if (ok) {
    toast(`Calendar file with ${events.length} check-in reminder${events.length === 1 ? '' : 's'} downloaded. Open it to add them to your calendar.`, { type: 'success', timeout: 6000 });
  } else {
    toast('Sorry, the calendar file couldn’t be created on this device.', { type: 'error' });
  }
}

/* ------------------------------------------------------------------------------------------------
 * Markup
 * ---------------------------------------------------------------------------------------------- */

function headerMarkup() {
  return html`<header class="page-header page-header--row">
    <p class="page-header__eyebrow">${icon('users', { size: 14 })}People</p>
    <h1 tabindex="-1">Check on the people who matter</h1>
    <p class="page-header__intro">HeatWise works out each person’s own heat risk every day and tells you when to call or visit.</p>
    <div class="page-header__actions">
      <button type="button" class="btn btn--primary" id="person-add" data-action="add-person">${icon('plus', { size: 18 })}<span>Add a person</span></button>
      <button type="button" class="btn btn--secondary" id="print-plan-top" data-action="print">${icon('print', { size: 18 })}<span>Print my heat plan</span></button>
    </div>
  </header>`;
}

function factMarkup() {
  return html`<section class="people-fact" aria-labelledby="people-fact-title">
    <h2 class="visually-hidden" id="people-fact-title">Why check-ins matter</h2>
    <div class="people-fact__stats">
      <p class="people-fact__stat"><span class="people-fact__num">98%</span><span class="people-fact__label">died indoors</span></p>
      <p class="people-fact__stat"><span class="people-fact__num">56%</span><span class="people-fact__label">lived alone</span></p>
    </div>
    <p class="people-fact__text">Of the 619 people who died from the heat in British Columbia’s 2021 heat dome. A phone call or a visit on hot days can save a life.
      <a href="${BC_REPORT_URL}" target="_blank" rel="noopener noreferrer">BC Coroners Service, 2022<span class="visually-hidden"> (opens in a new tab)</span></a></p>
  </section>`;
}

/** A notice when there is no forecast for the risk badges (no place, loading or error). */
function forecastNotice(ctx) {
  if (ctx.bundle?.hours?.length) return '';
  if (ctx.mode === 'live' && !ctx.place) {
    return html`<div class="banner banner--info people-notice" role="status">${icon('map-pin', { size: 20 })}
      <div class="banner__body"><strong>Choose a location</strong> to see each person’s heat risk and check-in times.</div>
      <div class="banner__actions"><button type="button" class="btn btn--sm btn--primary" id="people-choose" data-action="choose-place">Choose a location</button></div>
    </div>`;
  }
  if (ctx.session?.status === 'loading' || ctx.session?.status === 'idle') {
    return html`<div class="banner banner--info people-notice" role="status">${icon('clock', { size: 20 })}
      <div class="banner__body">Loading the forecast…</div></div>`;
  }
  return html`<div class="banner banner--warn people-notice" role="status">${icon('alert-triangle', { size: 20 })}
    <div class="banner__body"><strong>Couldn’t load the forecast.</strong> ${ctx.session?.error || 'Check your connection and try again.'}</div>
    <div class="banner__actions"><button type="button" class="btn btn--sm btn--secondary" id="people-retry" data-action="retry">Try again</button></div>
  </div>`;
}

/** Summary line above the list: who needs a check-in today and what is next. */
function summaryMarkup(ctx, infos) {
  if (!infos.length || !ctx.bundle) return '';
  const fmt = ctx.fmt;
  const needed = infos.filter((i) => i.schedule.needed);
  const due = infos.filter((i) => i.schedule.items.some((t) => t.status === 'due'));
  const upcoming = infos
    .flatMap((i) => i.schedule.items.filter((t) => t.status === 'due' || t.status === 'later').map((t) => ({ ...t, info: i })))
    .sort((a, b) => a.ts - b.ts)[0];
  let text;
  if (!needed.length) {
    const nextHot = infos.map((i) => i.nextHot).filter(Boolean).sort((a, b) => a.ts - b.ts)[0];
    text = nextHot
      ? html`No check-ins needed today. Next hot day: <strong>${fmt.dayLabel(nextHot.ts, ctx.now)}</strong>.`
      : html`No check-ins needed today — it isn’t hot enough. A friendly call is always welcome.`;
  } else {
    let who;
    if (infos.length === 1) who = `${firstName(needed[0].person.name)} needs`;
    else if (needed.length === infos.length) who = `All ${infos.length} people need`;
    else who = `${needed.length} of ${infos.length} people ${needed.length === 1 ? 'needs' : 'need'}`;
    const nextText = due.length
      ? html` <strong>${due.map((i) => firstName(i.person.name)).join(', ')}</strong> ${due.length === 1 ? 'is' : 'are'} due now.`
      : upcoming ? html` Next: <strong>${firstName(upcoming.info.person.name)}</strong> at ${clockLabel(upcoming.time, fmt.hour12)}.` : html` Today’s check-ins are done.`;
    text = html`${who} check-ins today.${nextText}`;
  }
  return html`<section class="card people-summary${due.length ? ' people-summary--due' : ''}" aria-labelledby="people-summary-title">
    <span class="icon-circle icon-circle--lg">${icon(due.length ? 'bell' : 'clipboard-check', { size: 24 })}</span>
    <div class="people-summary__body">
      <h2 class="people-summary__title" id="people-summary-title">Check-ins today</h2>
      <p class="people-summary__text">${text}</p>
    </div>
    <button type="button" class="btn btn--secondary people-summary__action" id="remind-all" data-action="remind-all">${icon('calendar-plus', { size: 18 })}<span>Add all to calendar</span></button>
  </section>`;
}

const STATUS_TEXT = { done: 'Done', due: 'Due now', missed: 'Missed', later: '' };
const STATUS_ICON = { done: 'check-circle', due: 'bell', missed: 'alert-triangle', later: 'clock' };

function scheduleMarkup(ctx, info) {
  const fmt = ctx.fmt;
  if (!info.today) return '';
  if (!info.schedule.needed) {
    const next = info.nextHot;
    return html`<p class="person-card__none">${icon('check-circle', { size: 16 })}<span>No check-in needed today.${next
      ? html` Next hot day: <strong>${fmt.dayLabel(next.ts, ctx.now)}</strong> (${levelLabel(next.level)}).`
      : ' No hot days in the forecast.'}</span></p>`;
  }
  return html`<ul class="check-times" role="list" aria-label="${`Check-in times today for ${info.person.name}`}">
    ${info.schedule.items.map((item) => html`<li class="check-time check-time--${item.status}${item.extra ? ' check-time--extra' : ''}">
      ${icon(STATUS_ICON[item.status], { size: 15 })}
      <span class="check-time__time">${clockLabel(item.time, fmt.hour12)}</span>
      ${STATUS_TEXT[item.status] ? html`<span class="check-time__state">${STATUS_TEXT[item.status]}</span>` : ''}
      ${item.extra ? html`<span class="check-time__extra">Extra<span class="visually-hidden"> check for a very hot day</span></span>` : ''}
    </li>`)}
  </ul>`;
}

function weekMarkup(ctx, info) {
  if (info.week.length < 2) return '';
  const fmt = ctx.fmt;
  return html`<ol class="person-week" aria-label="${`Heat risk for ${info.person.name}, day by day`}">
    ${info.week.map((day, k) => html`<li class="person-week__day risk-${day.level}${k === 0 ? ' is-today' : ''}">
      <span class="person-week__name">${k === 0 ? 'Today' : fmt.weekdayShort(day.ts)}</span>
      <span class="person-week__dot">${icon(levelIcon(day.level), { size: 13 })}</span>
      <span class="visually-hidden">: ${levelLabel(day.level)}</span>
    </li>`)}
  </ol>`;
}

function todayLine(ctx, info) {
  const today = info.today;
  if (!today) return '';
  const fmt = ctx.fmt;
  if (info.driver === 'air' && isNum(today.aqiMax)) {
    return html`<p class="person-card__today">Air quality up to AQI ${Math.round(today.aqiMax)} today.</p>`;
  }
  if (!isNum(today.feelsMax)) return '';
  const when = isNum(today.feelsMaxTs) ? ` around ${fmt.time(today.feelsMaxTs)}` : '';
  return html`<p class="person-card__today">Feels like up to <strong>${fmt.temp(today.feelsMax)}</strong>${when} today.</p>`;
}

function personCard(ctx, info) {
  const { person } = info;
  const fmt = ctx.fmt;
  const level = info.today?.level ?? null;
  const factors = vulnerability(personProfile(person)).factors.map((f) => f.label);
  const phone = dialable(person.phone);
  const due = info.schedule.items.some((t) => t.status === 'due');
  const lastText = info.last
    ? html`Checked in <span data-relative-ts="${info.last}">${fmt.relative(info.last, ctx.now)}</span>`
    : 'No check-ins yet';
  const badge = info.today
    ? riskBadge(level, { suffix: ' today', driver: info.driver === 'air' ? 'air' : null })
    : riskBadge(null, { text: ctx.bundle ? 'No data' : 'No forecast' });

  return html`<li class="card person-card${level === null ? '' : ` risk-${level}`}${due ? ' person-card--due' : ''}" data-person="${person.id}">
    <div class="person-card__head">
      <span class="person-card__avatar" aria-hidden="true">${initials(person.name)}</span>
      <div class="person-card__who">
        <h3 class="person-card__name">${person.name}</h3>
        <p class="person-card__relation">${RELATION_LABELS[person.relation] ?? 'Other'} · ${AGE_LABELS[person.ageGroup] ?? ''}</p>
      </div>
      <div class="person-card__badge">${badge}</div>
    </div>

    <ul class="person-card__chips" role="list" aria-label="What raises their risk">
      ${factors.filter((f) => !f.startsWith('Age')).map((f) => html`<li class="chip chip--sm chip--static">${f}</li>`)}
      ${person.homeCooling === 'ac' ? html`<li class="chip chip--sm chip--brand">${icon('snowflake', { size: 13 })}Has A/C</li>` : ''}
    </ul>

    ${todayLine(ctx, info)}
    ${scheduleMarkup(ctx, info)}
    ${weekMarkup(ctx, info)}

    <p class="person-card__last">${icon('history', { size: 14 })}<span>${lastText}</span></p>
    ${person.notes ? html`<p class="person-card__notes">${icon('info', { size: 14 })}<span>${person.notes}</span></p>` : ''}

    <div class="person-card__actions">
      <button type="button" class="btn ${due ? 'btn--primary' : 'btn--secondary'}" data-action="checkin" data-id="${person.id}">${icon('check', { size: 18 })}<span>Mark checked in</span></button>
      <button type="button" class="btn btn--secondary" data-action="message" data-id="${person.id}">${icon('message', { size: 18 })}<span>Message</span></button>
      ${phone ? html`<a class="btn btn--secondary btn--icon" href="tel:${phone}" data-action-link="call" aria-label="${`Call ${person.name} (${person.phone})`}" title="${`Call ${person.phone}`}">${icon('phone', { size: 18 })}</a>` : ''}
    </div>
    <div class="person-card__more">
      <button type="button" class="btn btn--ghost btn--sm" data-action="remind" data-id="${person.id}">${icon('calendar-plus', { size: 16 })}<span>Remind me</span></button>
      <button type="button" class="btn btn--ghost btn--sm" data-action="edit" data-id="${person.id}">${icon('edit', { size: 16 })}<span>Edit<span class="visually-hidden"> ${person.name}</span></span></button>
      <button type="button" class="btn btn--ghost btn--sm person-card__remove" data-action="remove" data-id="${person.id}">${icon('trash', { size: 16 })}<span>Remove<span class="visually-hidden"> ${person.name}</span></span></button>
    </div>
  </li>`;
}

function peopleMarkup(ctx, infos) {
  if (!infos.length) {
    return html`<section class="card people-empty" aria-labelledby="people-list-title">
      <h2 class="visually-hidden" id="people-list-title" tabindex="-1">Your people</h2>
      ${emptyState({
        icon: 'users',
        title: 'Who do you look out for?',
        body: 'Add older neighbours, family or friends — especially anyone who lives alone. HeatWise works out their own heat risk each day and tells you when to check in.',
        action: html`<button type="button" class="btn btn--primary" id="person-add-empty" data-action="add-person">${icon('plus', { size: 18 })}<span>Add a person</span></button>`,
      })}
    </section>`;
  }
  return html`<section class="people-section" aria-labelledby="people-list-title">
    <h2 class="section-title" id="people-list-title" tabindex="-1">Your people <span class="section-title__aside muted">${infos.length}</span></h2>
    <ul class="people-list" role="list">${infos.map((info) => personCard(ctx, info))}</ul>
  </section>`;
}

function visitMarkup(ctx) {
  return html`<section class="card people-visit" aria-labelledby="visit-title">
    <div class="card__header">
      <span class="icon-circle">${icon('clipboard-check')}</span>
      <div class="people-visit__heading">
        <h2 class="card__title" id="visit-title">Visit checklist</h2>
        <p class="card__subtitle">What to check when you call or visit on a hot day.</p>
      </div>
      <div class="card__actions">
        <button type="button" class="btn btn--ghost btn--sm" id="visit-reset" data-action="visit-reset">Clear<span class="visually-hidden"> the checklist</span></button>
      </div>
    </div>
    <ul class="checklist">
      ${VISIT_ITEMS.map((item) => html`<li class="checklist__item">
        <input type="checkbox" id="${`visit-${item.id}`}" data-visit="${item.id}" ${visitTicks.has(item.id) ? 'checked' : ''}>
        <label class="checklist__label" for="${`visit-${item.id}`}">
          <span class="checklist__title">${item.title}</span>
          <span class="checklist__detail">${item.detail(ctx)}</span>
        </label>
      </li>`)}
    </ul>
    <p class="people-visit__more"><a href="#/learn/symptoms">${icon('first-aid', { size: 16 })}<span>Learn the signs of heat illness</span></a></p>
  </section>`;
}

/** A tiny paper sheet drawn in SVG (decorative), coloured by the theme. */
const PAPER_ART = html`<svg class="people-print__art" viewBox="0 0 120 150" width="120" height="150" aria-hidden="true" focusable="false">
  <rect class="paper" x="6" y="4" width="108" height="142" rx="10"/>
  <rect class="paper-head" x="18" y="16" width="56" height="8" rx="4"/>
  <rect class="paper-alert" x="18" y="32" width="84" height="24" rx="6"/>
  <rect class="paper-alert-text" x="26" y="40" width="40" height="8" rx="4"/>
  <rect class="paper-line" x="18" y="66" width="38" height="6" rx="3"/><rect class="paper-line" x="64" y="66" width="38" height="6" rx="3"/>
  <rect class="paper-line" x="18" y="78" width="32" height="6" rx="3"/><rect class="paper-line" x="64" y="78" width="30" height="6" rx="3"/>
  <rect class="paper-line" x="18" y="90" width="36" height="6" rx="3"/><rect class="paper-line" x="64" y="90" width="34" height="6" rx="3"/>
  <rect class="paper-box" x="18" y="106" width="8" height="8" rx="2"/><rect class="paper-line" x="32" y="107" width="56" height="6" rx="3"/>
  <rect class="paper-box" x="18" y="122" width="8" height="8" rx="2"/><rect class="paper-line" x="32" y="123" width="46" height="6" rx="3"/>
</svg>`;

function printCardMarkup() {
  return html`<section class="card people-print" aria-labelledby="print-title">
    ${PAPER_ART}
    <div class="people-print__body">
      <h2 class="card__title" id="print-title">Print your heat plan</h2>
      <p class="people-print__text">One page for the fridge or by the phone: the emergency number, warning signs and what to do, your cool places, the people you check on and a heatwave checklist.</p>
      <button type="button" class="btn btn--primary" id="print-plan" data-action="print">${icon('print', { size: 18 })}<span>Print my heat plan</span></button>
    </div>
  </section>`;
}

function replayNote(ctx) {
  if (ctx.mode !== 'replay') return '';
  return html`<p class="note people-replay-note">${icon('history', { size: 18 })}<span>Replay: risk and check-in times show what this event would have meant for your people. Check-ins you mark now are practice only and aren’t saved.</span></p>`;
}

/* ------------------------------------------------------------------------------------------------
 * Add / edit a person
 * ---------------------------------------------------------------------------------------------- */

function timeChips(times, selected, hour12) {
  return times.map((time) => html`<label class="time-chip">
    <input type="checkbox" name="checkTimes" value="${time}" ${selected.has(time) ? 'checked' : ''}>
    <span>${clockLabel(time, hour12)}</span>
  </label>`);
}

function personFormMarkup(person, hour12) {
  const p = person ?? {};
  const selected = new Set(person ? sortTimes(p.checkTimes) : ['10:00', '16:00']);
  const allTimes = sortTimes([...TIME_PRESETS, ...selected]);
  const option = (value, label, chosen) => html`<option value="${value}" ${chosen === value ? 'selected' : ''}>${label}</option>`;
  const cooling = p.homeCooling ?? 'ac';
  return html`<form class="person-form" id="person-form" novalidate>
    <div class="field">
      <label class="label" for="person-name">Name</label>
      <input class="input" id="person-name" name="name" type="text" maxlength="80" autocomplete="off" required
        aria-describedby="person-name-error" value="${p.name ?? ''}" placeholder="e.g. Mary next door">
      <p class="field__error" id="person-name-error" hidden>Please enter a name.</p>
    </div>
    <div class="person-form__row">
      <div class="field">
        <label class="label" for="person-relation">Who are they to you?</label>
        <select class="select" id="person-relation" name="relation">
          ${Object.entries(RELATION_LABELS).map(([value, label]) => option(value, label, p.relation ?? 'neighbour'))}
        </select>
      </div>
      <div class="field">
        <label class="label" for="person-age">Age</label>
        <select class="select" id="person-age" name="ageGroup">
          ${Object.entries(AGE_LABELS).map(([value, label]) => option(value, label, p.ageGroup ?? 'older'))}
        </select>
      </div>
    </div>
    <div class="field">
      <label class="label" for="person-phone">Phone <span class="label__optional">(optional)</span></label>
      <input class="input" id="person-phone" name="phone" type="tel" inputmode="tel" maxlength="40" autocomplete="off"
        aria-describedby="person-phone-help" value="${p.phone ?? ''}">
      <p class="help" id="person-phone-help">Used for the Call and Text buttons. It stays on this device.</p>
    </div>
    <fieldset class="fieldset">
      <legend>Cooling at home</legend>
      <div class="segmented segmented--block person-form__cooling">
        <label class="segmented__option"><input type="radio" name="homeCooling" value="ac" ${cooling === 'ac' ? 'checked' : ''}><span>Air-conditioning</span></label>
        <label class="segmented__option"><input type="radio" name="homeCooling" value="fan" ${cooling === 'fan' ? 'checked' : ''}><span>Fan only</span></label>
        <label class="segmented__option"><input type="radio" name="homeCooling" value="none" ${cooling === 'none' ? 'checked' : ''}><span>No cooling</span></label>
      </div>
    </fieldset>
    <div class="person-form__switches">
      <label class="switch">
        <span class="switch__text"><span class="switch__title">Lives alone</span><span class="switch__hint">People who live alone are at higher risk.</span></span>
        <input type="checkbox" role="switch" name="livesAlone" ${p.livesAlone ? 'checked' : ''}>
      </label>
      <label class="switch">
        <span class="switch__text"><span class="switch__title">Has a health condition</span><span class="switch__hint">Heart, lung or kidney disease, diabetes, or another long-term condition.</span></span>
        <input type="checkbox" role="switch" name="hasCondition" ${p.hasCondition ? 'checked' : ''}>
      </label>
    </div>
    <fieldset class="fieldset" aria-describedby="person-times-help person-times-error">
      <legend>Check-in times on hot days</legend>
      <div class="person-form__times" id="person-times">${timeChips(allTimes, selected, hour12)}</div>
      <div class="person-form__custom">
        <label class="label" for="person-time-custom">Another time</label>
        <div class="person-form__custom-row">
          <input class="input" type="time" id="person-time-custom" step="900">
          <button type="button" class="btn btn--secondary" id="person-time-add">${icon('plus', { size: 16 })}<span>Add time</span></button>
        </div>
      </div>
      <p class="help" id="person-times-help">Pick up to ${MAX_TIMES}. On very hot days HeatWise suggests one extra check.</p>
      <p class="field__error" id="person-times-error" hidden></p>
    </fieldset>
    <div class="field">
      <label class="label" for="person-notes">Notes <span class="label__optional">(optional)</span></label>
      <textarea class="textarea" id="person-notes" name="notes" rows="3" maxlength="1000" placeholder="e.g. Medicines, their doctor’s number, who has a spare key">${p.notes ?? ''}</textarea>
    </div>
  </form>`;
}

/**
 * Open the add/edit form.
 * @param {object|null} existing person to edit, or null to add
 */
function openPersonForm(existing) {
  const ctx = current?.ctx;
  if (!ctx) return;
  const hour12 = Boolean(ctx.fmt.hour12);
  const editing = Boolean(existing);
  const modal = openModal({
    title: editing ? `Edit ${existing.name}` : 'Add a person',
    body: personFormMarkup(existing, hour12),
    className: 'modal--person',
    initialFocus: '#person-name',
    actions: [
      { id: 'cancel', label: 'Cancel', variant: 'ghost' },
      { id: 'save', label: editing ? 'Save changes' : 'Add person', variant: 'primary', onClick: () => {} },
    ],
  });
  const form = modal.el.querySelector('#person-form');
  const save = modal.el.querySelector('[data-modal-action="save"]');
  save.setAttribute('type', 'submit'); // the footer button submits the form, so Enter in a field saves too
  save.setAttribute('form', 'person-form');

  const nameInput = form.querySelector('#person-name');
  const nameError = form.querySelector('#person-name-error');
  const timesBox = form.querySelector('#person-times');
  const timesError = form.querySelector('#person-times-error');
  const showNameError = (show) => {
    nameError.hidden = !show;
    nameInput.setAttribute('aria-invalid', show ? 'true' : 'false');
  };
  const showTimesError = (message) => {
    timesError.textContent = message;
    timesError.hidden = !message;
  };
  const chosenTimes = () => [...form.querySelectorAll('input[name="checkTimes"]:checked')].map((i) => i.value);

  nameInput.addEventListener('input', () => { if (nameInput.value.trim()) showNameError(false); });
  timesBox.addEventListener('change', () => showTimesError(''));

  // "Add time": adds a chip for a custom time (checked), keeping the other choices.
  form.querySelector('#person-time-add').addEventListener('click', () => {
    const input = form.querySelector('#person-time-custom');
    const value = String(input.value || '').slice(0, 5);
    if (clockMinutes(value) === null) {
      showTimesError('Type a time first, for example 09:30.');
      input.focus();
      return;
    }
    const selected = new Set([...chosenTimes(), value]);
    const all = sortTimes([...[...timesBox.querySelectorAll('input[name="checkTimes"]')].map((i) => i.value), value]);
    setHTML(timesBox, html`${timeChips(all, selected, hour12)}`);
    input.value = '';
    showTimesError('');
    timesBox.querySelector(`input[value="${CSS.escape(value)}"]`)?.focus();
    announce(`${clockLabel(value, hour12)} added.`);
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const name = String(data.get('name') ?? '').trim();
    const times = sortTimes(chosenTimes());
    if (!name) {
      showNameError(true);
      nameInput.focus();
      return;
    }
    if (!times.length || times.length > MAX_TIMES) {
      showTimesError(times.length ? `Choose up to ${MAX_TIMES} times.` : 'Choose at least one check-in time.');
      timesBox.querySelector('input')?.focus();
      return;
    }
    const c = current?.ctx ?? ctx;
    c.actions.upsertPerson({
      ...(editing ? { id: existing.id } : {}),
      name,
      relation: String(data.get('relation') ?? 'neighbour'),
      ageGroup: String(data.get('ageGroup') ?? 'older'),
      phone: String(data.get('phone') ?? '').trim(),
      homeCooling: String(data.get('homeCooling') ?? 'ac'),
      livesAlone: data.get('livesAlone') !== null,
      hasCondition: data.get('hasCondition') !== null,
      checkTimes: times,
      notes: String(data.get('notes') ?? '').trim(),
    });
    modal.close('saved');
    toast(editing ? `Saved changes for ${name}.` : `${name} was added. HeatWise will show when to check on them.`, { type: 'success' });
  });
}

async function removePerson(id) {
  const ctx = current?.ctx;
  const person = ctx?.people?.find((p) => p.id === id);
  if (!person) return;
  const confirmed = await confirmDialog({
    title: `Remove ${person.name}?`,
    message: 'Their details and check-in history will be deleted from this device.',
    confirmLabel: 'Remove',
    danger: true,
  });
  if (!confirmed) return;
  (current?.ctx ?? ctx).actions.removePerson(id);
  practiceCheckins.delete(id);
  toast(`${person.name} was removed.`);
  requestAnimationFrame(() => {
    const target = document.getElementById('people-list-title') ?? document.getElementById('person-add');
    target?.focus({ preventScroll: true });
  });
}

/* ------------------------------------------------------------------------------------------------
 * Check-ins and messages
 * ---------------------------------------------------------------------------------------------- */

/** Re-render this view ourselves (replay practice check-ins do not change saved state). */
function rerender() {
  if (!current?.root || !current.ctx) return;
  const active = document.activeElement;
  let key = null;
  if (active instanceof HTMLElement && current.root.contains(active)) {
    if (active.id) key = `#${CSS.escape(active.id)}`;
    else if (active.dataset.action && active.dataset.id) {
      key = `[data-action="${CSS.escape(active.dataset.action)}"][data-id="${CSS.escape(active.dataset.id)}"]`;
    }
  }
  const scroll = window.scrollY;
  render(current.root, current.ctx);
  if (key) current.root.querySelector(key)?.focus({ preventScroll: true });
  window.scrollTo({ top: scroll, left: 0, behavior: 'instant' });
}

function markCheckedIn(id) {
  const ctx = current?.ctx;
  const person = ctx?.people?.find((p) => p.id === id);
  if (!person) return;
  const name = firstName(person.name);
  if (ctx.mode === 'replay') {
    const undo = addPracticeCheckin(id, ctx.now);
    rerender();
    toast(`Practice check-in for ${name} recorded (replay only, not saved).`, {
      type: 'success',
      action: { label: 'Undo', onClick: () => { undo(); rerender(); } },
    });
    return;
  }
  const ts = Date.now();
  ctx.actions.markCheckin(id, ts);
  announce(`${person.name} marked as checked in.`);
  toast(`Marked ${name} as checked in.`, {
    type: 'success',
    action: {
      label: 'Undo',
      onClick: () => {
        const latest = current?.ctx?.people?.find((p) => p.id === id);
        if (latest) current.ctx.actions.upsertPerson({ ...latest, checkins: (latest.checkins ?? []).filter((t) => t !== ts) });
      },
    },
  });
}

function openMessage(id) {
  const ctx = current?.ctx;
  const person = ctx?.people?.find((p) => p.id === id);
  if (!person) return;
  const info = personInfo(ctx, person);
  const first = firstName(person.name);
  const phone = dialable(person.phone);
  const canShare = typeof navigator.share === 'function';
  const text = messageText(ctx, info);

  const modal = openModal({
    title: `Message ${first}`,
    className: 'modal--message',
    // Start on the main action: focusing the text box would pop up the keyboard over the buttons on phones.
    initialFocus: phone ? '#message-sms' : '#message-copy',
    body: html`<div class="message-form">
      <div class="field">
        <label class="label" for="message-text">Your message to ${person.name}</label>
        <textarea class="textarea message-form__text" id="message-text" rows="6" maxlength="1000" aria-describedby="message-help">${text}</textarea>
        <p class="help" id="message-help">Change it if you like. HeatWise never sends anything itself — these buttons open your own apps.</p>
      </div>
      <div class="message-form__actions">
        ${phone ? html`<a class="btn btn--primary" id="message-sms" href="${smsHref(phone, text)}">${icon('message', { size: 18 })}<span>Send as text</span></a>` : ''}
        ${canShare ? html`<button type="button" class="btn btn--secondary" id="message-share">${icon('share', { size: 18 })}<span>Share…</span></button>` : ''}
        <button type="button" class="btn btn--secondary" id="message-copy">${icon('copy', { size: 18 })}<span>Copy</span></button>
        ${phone ? html`<a class="btn btn--ghost" id="message-call" href="tel:${phone}">${icon('phone', { size: 18 })}<span>Call ${person.phone}</span></a>` : ''}
      </div>
      ${phone ? '' : html`<p class="note">${icon('info', { size: 18 })}<span>Add a phone number to text or call ${first} straight from HeatWise. <button type="button" class="link-button" id="message-edit">Add a number</button></span></p>`}
    </div>`,
  });

  const area = modal.el.querySelector('#message-text');
  const sms = modal.el.querySelector('#message-sms');
  area.addEventListener('input', () => { if (sms) sms.href = smsHref(phone, area.value); });

  modal.el.querySelector('#message-copy')?.addEventListener('click', async () => {
    const ok = await copyText(area.value);
    toast(ok ? 'Message copied. Paste it into any app.' : 'Couldn’t copy. Select the text and copy it yourself.', { type: ok ? 'success' : 'error' });
  });
  modal.el.querySelector('#message-share')?.addEventListener('click', async () => {
    const result = await shareText({ title: `Message for ${first}`, text: area.value });
    if (result === 'copied') toast('Sharing isn’t available here, so the message was copied instead.', { type: 'success' });
    else if (result === 'failed') toast('Couldn’t share or copy. Select the text and copy it yourself.', { type: 'error' });
  });
  modal.el.querySelector('#message-edit')?.addEventListener('click', () => {
    modal.close('edit');
    openPersonForm(person);
  });
}

/* ------------------------------------------------------------------------------------------------
 * Events
 * ---------------------------------------------------------------------------------------------- */

function wire(root, ctx) {
  const { signal } = ctx;
  if (signal && signal === wiredSignal) return;
  wiredSignal = signal ?? null;

  delegate(root, 'click', '[data-action]', (event, el) => {
    const c = current?.ctx ?? ctx;
    const id = el.dataset.id;
    switch (el.dataset.action) {
      case 'add-person': openPersonForm(null); break;
      case 'edit': {
        const person = c.people.find((p) => p.id === id);
        if (person) openPersonForm(person);
        break;
      }
      case 'remove': removePerson(id); break;
      case 'checkin': markCheckedIn(id); break;
      case 'message': openMessage(id); break;
      case 'remind': {
        const person = c.people.find((p) => p.id === id);
        if (person) downloadReminders(c, [personInfo(c, person)]);
        break;
      }
      case 'remind-all': downloadReminders(c, c.people.map((p) => personInfo(c, p))); break;
      case 'print':
        if (!printHeatPlan(c)) toast('Printing isn’t available in this browser.', { type: 'error' });
        break;
      case 'visit-reset':
        visitTicks.clear();
        root.querySelectorAll('[data-visit]').forEach((box) => { box.checked = false; });
        announce('Visit checklist cleared.');
        break;
      case 'choose-place': c.actions.openPlacePicker(); break;
      case 'retry': c.actions.refresh({ force: true }); break;
      default: break;
    }
  }, { signal });

  delegate(root, 'change', '[data-visit]', (event, box) => {
    if (box.checked) visitTicks.add(box.dataset.visit);
    else visitTicks.delete(box.dataset.visit);
  }, { signal });

  // Ctrl+P / Cmd+P on this page prints the heat plan rather than the page itself.
  window.addEventListener('beforeprint', () => {
    if (!isPrintPlanReady() && current?.ctx) preparePrintPlan(current.ctx);
  }, { signal });

  // Live mode: keep "Checked in 5 min ago" fresh, and redraw when a check-in becomes due or is missed
  // (the shell only re-renders when the hour changes).
  const timer = setInterval(() => {
    const c = current?.ctx;
    if (!c || c.mode !== 'live') return;
    const now = Date.now();
    root.querySelectorAll('[data-relative-ts]').forEach((el) => {
      el.textContent = c.fmt.relative(Number(el.dataset.relativeTs), now);
    });
    const fresh = { ...c, now };
    if (statusSignature((fresh.people ?? []).map((p) => personInfo(fresh, p))) !== renderedStatuses) {
      current.ctx = fresh;
      rerender();
    }
  }, 30 * 1000);
  signal?.addEventListener('abort', () => clearInterval(timer), { once: true });
}

/* ------------------------------------------------------------------------------------------------
 * View API
 * ---------------------------------------------------------------------------------------------- */

/**
 * Render the People view.
 * @param {HTMLElement} root the <main> element
 * @param {object} ctx view context from app.js
 */
export function render(root, ctx) {
  current = { root, ctx };
  const people = Array.isArray(ctx.people) ? ctx.people : [];
  const infos = people.map((person) => personInfo(ctx, person));
  renderedStatuses = statusSignature(infos);

  setHTML(root, html`<div class="view view--people">
    ${headerMarkup()}
    ${factMarkup()}
    ${forecastNotice(ctx)}
    ${replayNote(ctx)}
    ${summaryMarkup(ctx, infos)}
    ${peopleMarkup(ctx, infos)}
    <div class="people-extras">
      ${visitMarkup(ctx)}
      ${printCardMarkup()}
    </div>
  </div>`);
  wire(root, ctx);
}
