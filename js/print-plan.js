/**
 * HeatWise · print-plan.js — "My heat plan": one printable sheet to keep by the phone or on the fridge.
 *
 * It holds what matters when it is hot and someone feels unwell: the emergency number, the warning
 * signs of heat stroke and heat exhaustion with what to do (CDC wording), your cool places, the people
 * you check on with their phone numbers and check-in times, a heatwave checklist and your own heat
 * thresholds.
 *
 * How printing works:
 *   printHeatPlan(ctx) → fills #print-root, removes its `hidden` attribute and adds body.print-plan.
 *   base.css hides the whole app (#app) when body.print-plan is printed, and css/views/people.css styles
 *   the sheet (@media print). After the print dialog closes (`afterprint`) everything is put back.
 *
 * The small person helpers below (clock labels, label maps, extraCheckTime) are shared with the
 * People and Today views so the screens and the paper always agree.
 */
import { html, raw, setHTML, icon } from './ui.js';
import { brandMarkSvg } from './icons.js';
import { personalThresholds, vulnerability, DEFAULT_PROFILE } from './risk.js';
import { placeLabel } from './geo.js';
import { ATTRIBUTION } from './api.js';
import { preciseTemp } from './content/text.js';
import { emergencySigns } from './content/health.js';

/* ================================================================================================
 * Shared person helpers (also used by js/views/people.js and js/views/today.js)
 * ============================================================================================== */

/** Who the person is to the user. */
export const RELATION_LABELS = Object.freeze({
  neighbour: 'Neighbour',
  family: 'Family',
  friend: 'Friend',
  client: 'Client',
  other: 'Other',
});

/** Age groups, worded for someone else. */
export const AGE_LABELS = Object.freeze({
  baby: 'Under 5',
  child: 'Age 5–12',
  teen: 'Age 13–17',
  adult: 'Age 18–64',
  older: 'Age 65–74',
  senior: 'Age 75+',
});

const CLOCK = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/**
 * Minutes after midnight for an 'HH:MM' time, or null.
 * @param {string} hhmm e.g. '16:30'
 * @returns {number|null} e.g. 990
 */
export function clockMinutes(hhmm) {
  const match = CLOCK.exec(String(hhmm ?? '').trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/**
 * Show an 'HH:MM' wall-clock time the way the rest of the app shows times.
 * @param {string} hhmm e.g. '16:00'
 * @param {boolean} hour12 true → '4 pm' / '4:30 pm'; false → '16:00'
 * @returns {string}
 */
export function clockLabel(hhmm, hour12) {
  const minutes = clockMinutes(hhmm);
  if (minutes === null) return String(hhmm ?? '');
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const mm = String(m).padStart(2, '0');
  if (!hour12) return `${String(h).padStart(2, '0')}:${mm}`;
  const h12 = h % 12 || 12;
  const suffix = h < 12 ? 'am' : 'pm';
  return m ? `${h12}:${mm} ${suffix}` : `${h12} ${suffix}`;
}

/** Candidate times for the extra check on very hot days, in order of preference. */
const EXTRA_CANDIDATES = ['19:00', '13:00', '21:00', '08:00', '11:00', '15:00'];

/**
 * The extra check-in time HeatWise suggests on very hot days (level 3+): early evening by default,
 * or another time at least two hours away from the person's usual check-ins.
 * @param {string[]} times the person's usual 'HH:MM' times
 * @returns {string|null} e.g. '19:00', or null if no time is far enough away
 */
export function extraCheckTime(times) {
  const taken = (Array.isArray(times) ? times : []).map(clockMinutes).filter((m) => m !== null);
  return EXTRA_CANDIDATES.find((candidate) => {
    const minutes = clockMinutes(candidate);
    return taken.every((t) => Math.abs(t - minutes) >= 120);
  }) ?? null;
}

/**
 * The risk profile HeatWise uses for a person you check on (the same one the People page uses).
 * @param {object} person
 * @returns {object} a full profile for computeRisk
 */
export function personProfile(person) {
  return {
    ...DEFAULT_PROFILE,
    conditions: person?.hasCondition ? ['other'] : [],
    ageGroup: person?.ageGroup ?? 'older',
    livesAlone: Boolean(person?.livesAlone),
    homeCooling: person?.homeCooling ?? 'ac',
  };
}

/** Digits and a leading + only, for tel: and sms: links ('' when there is no usable number). */
export function dialable(phone) {
  const raw = String(phone ?? '').trim();
  const digits = raw.replace(/[^\d]/g, '');
  if (digits.length < 2) return '';
  return `${raw.startsWith('+') ? '+' : ''}${digits}`;
}

/* ================================================================================================
 * Plan content
 * ============================================================================================== */

/** CDC wording, as on the Learn page. */
const STROKE_SIGNS = (fever) => [
  `High body temperature (${fever} or higher)`,
  'Hot, red, dry, or damp skin',
  'Fast, strong pulse',
  'Headache',
  'Dizziness',
  'Nausea',
  'Confusion',
  'Losing consciousness (passing out)',
];
const STROKE_STEPS = (number) => [
  `Call ${number} right away — heat stroke is a medical emergency.`,
  'Move the person somewhere cooler.',
  'Cool them down with cool cloths or a cool bath.',
  'Do not give them anything to drink.',
];
const EXHAUSTION_SIGNS = [
  'Heavy sweating',
  'Cold, pale, clammy skin',
  'Fast, weak pulse',
  'Nausea or vomiting',
  'Muscle cramps',
  'Tiredness or weakness',
  'Dizziness',
  'Headache',
  'Fainting (passing out)',
];
/** The CDC steps, worded for a helper and kept short so the plan stays on one page. */
const EXHAUSTION_STEPS = [
  'Move them to a cool place.',
  'Loosen tight clothes.',
  'Cool them with cool, wet cloths or a cool bath.',
  'Have them sip water.',
  'Get medical help right away if they are throwing up, or if it gets worse or lasts over 1 hour.',
];

/** Things to do before and during a heatwave (short enough for one printed line each). */
const HEATWAVE_CHECKLIST = [
  'Stock up on water and food that needs no cooking',
  'Check that your fan or air-conditioner works',
  'Plan where you will go to cool off (see "My cool places")',
  'Arrange a call or visit at least twice a day',
  'Ask a pharmacist how heat affects your medicines',
  'Store medicines somewhere cool, out of the sun',
  'Close curtains by day; open windows on cool nights',
  'Know the warning signs of heat illness (above)',
];

const levelName = (level) => ['Low', 'Caution', 'High', 'Very high', 'Extreme'][level] ?? 'Unknown';

/** A row of blank lines to write on (used when a list is empty). */
const blankRows = (count, columns) => Array.from({ length: count }, () => html`<tr class="heat-plan__blank-row">${
  Array.from({ length: columns }, () => html`<td><span class="heat-plan__blank"></span></td>`)}</tr>`);

/** Days ahead (from today) that are High or above for the user, for the "Hot days ahead" box. */
function hotDaysAhead(ctx) {
  if (ctx.mode !== 'live' || !Array.isArray(ctx.risk?.days)) return null;
  const today = ctx.fmt.dateKey(ctx.now);
  return ctx.risk.days.filter((d) => d.date >= today && d.level >= 2);
}

/** "Planning for" line: name or "Me", plus the profile's risk factors. */
function profileLine(profile) {
  const name = String(profile?.name ?? '').trim() || 'Me';
  const factors = vulnerability(profile).factors.map((f) => f.label);
  return factors.length ? `${name} (${factors.join(', ')})` : name;
}

/**
 * The heat plan markup (no side effects). Uses the user's units, clock and place time zone.
 * @param {object} ctx view context from app.js (place, fmt, emergency, state, people, profile, risk)
 * @returns {import('./ui.js').SafeHTML}
 */
export function buildHeatPlan(ctx) {
  const fmt = ctx.fmt;
  const hour12 = Boolean(fmt.hour12);
  const number = ctx.emergency?.number || '112';
  const place = ctx.mode === 'replay' ? null : ctx.place;
  const where = place ? placeLabel(place) : '';
  const fever = fmt.units === 'imperial' ? fmt.temp(39.4) : fmt.temp(39.4, { decimals: 1 });
  const coolPlaces = Array.isArray(ctx.state?.coolPlaces) ? ctx.state.coolPlaces : [];
  const people = Array.isArray(ctx.people) ? ctx.people : [];
  const profile = { ...DEFAULT_PROFILE, ...(ctx.profile ?? {}) };
  const thresholds = personalThresholds(profile);
  const hotDays = hotDaysAhead(ctx);
  const printed = fmt.date(Date.now());

  const peopleRows = people.map((person) => {
    const usual = (person.checkTimes ?? []).map((t) => clockLabel(t, hour12)).join(', ');
    const extra = extraCheckTime(person.checkTimes);
    return html`<tr>
      <td><strong>${person.name}</strong><span class="heat-plan__sub">${RELATION_LABELS[person.relation] ?? ''}${person.livesAlone ? ' · lives alone' : ''}</span></td>
      <td class="heat-plan__nowrap">${person.phone || html`<span class="heat-plan__blank"></span>`}</td>
      <td>${usual}${extra ? html`<span class="heat-plan__sub">+ ${clockLabel(extra, hour12)} on very hot days</span>` : ''}</td>
    </tr>`;
  });

  const coolRows = coolPlaces.map((p) => html`<tr>
    <td><strong>${p.name}</strong>${p.notes ? html`<span class="heat-plan__sub">${p.notes}</span>` : ''}</td>
    <td>${p.address || '–'}</td>
    <td>${p.hours || '–'}</td>
  </tr>`);

  return html`<article class="heat-plan" aria-label="My heat plan">
    <header class="heat-plan__header">
      <div class="heat-plan__brand">${raw(brandMarkSvg(40))}<span>Heat<b>Wise</b></span></div>
      <div class="heat-plan__heading">
        <h1 class="heat-plan__title">My heat plan</h1>
        <p class="heat-plan__meta">For ${profileLine(profile)}${where ? html` · ${where}` : ''} · Printed ${printed}</p>
      </div>
    </header>

    <section class="heat-plan__emergency" aria-label="Emergency">
      <div class="heat-plan__call">
        <span class="heat-plan__call-label">${icon('phone', { size: 22 })}In an emergency call</span>
        <span class="heat-plan__number">${number}</span>
      </div>
      <p>Call right away if someone <strong>${emergencySigns(fmt)}</strong>. Heat stroke can kill — act fast.${ctx.emergency?.note ? html` <span class="heat-plan__note">${ctx.emergency.note}</span>` : ''}</p>
      <dl class="heat-plan__numbers" aria-label="Important numbers">
        <div><dt>My doctor</dt><dd><span class="heat-plan__blank"></span></dd></div>
        <div><dt>Pharmacy</dt><dd><span class="heat-plan__blank"></span></dd></div>
        <div><dt>Someone who can help</dt><dd><span class="heat-plan__blank"></span></dd></div>
      </dl>
    </section>

    <section class="heat-plan__risk" aria-label="When heat is risky for me">
      <p>${icon('thermometer', { size: 16 })}<strong>My heat risk starts at</strong> (feels-like):
        <span class="heat-plan__levels">Caution ${preciseTemp(fmt, thresholds.caution)} · High ${preciseTemp(fmt, thresholds.high)} · Very high ${preciseTemp(fmt, thresholds.veryHigh)} · Extreme ${preciseTemp(fmt, thresholds.extreme)}</span></p>
      ${hotDays ? html`<p class="heat-plan__hot"><strong>Hot days ahead:</strong> ${hotDays.length
        ? hotDays.slice(0, 6).map((d) => `${fmt.weekdayShort(d.ts)} ${fmt.dateShort(d.ts)} (${levelName(d.level)})`).join(' · ')
        : 'none in the forecast when this was printed.'}</p>` : ''}
    </section>

    <div class="heat-plan__grid">
      <section class="heat-plan__box heat-plan__box--danger">
        <h2>${icon('alert-octagon', { size: 18 })}Heat stroke <span class="heat-plan__tag">Emergency</span></h2>
        <h3>Signs</h3>
        <ul>${STROKE_SIGNS(fever).map((s) => html`<li>${s}</li>`)}</ul>
        <h3>What to do</h3>
        <ol>${STROKE_STEPS(number).map((s) => html`<li>${s}</li>`)}</ol>
      </section>
      <section class="heat-plan__box heat-plan__box--warn">
        <h2>${icon('alert-triangle', { size: 18 })}Heat exhaustion</h2>
        <h3>Signs</h3>
        <ul>${EXHAUSTION_SIGNS.map((s) => html`<li>${s}</li>`)}</ul>
        <h3>What to do</h3>
        <ol>${EXHAUSTION_STEPS.map((s) => html`<li>${s}</li>`)}</ol>
      </section>
    </div>

    <section class="heat-plan__section">
      <h2>${icon('snowflake', { size: 18 })}My cool places</h2>
      <table class="heat-plan__table">
        <thead><tr><th scope="col">Place</th><th scope="col">Address</th><th scope="col">Opening hours</th></tr></thead>
        <tbody>${coolRows.length ? coolRows : blankRows(2, 3)}</tbody>
      </table>
    </section>

    <section class="heat-plan__section">
      <h2>${icon('users', { size: 18 })}People to check on</h2>
      <table class="heat-plan__table">
        <thead><tr><th scope="col">Name</th><th scope="col">Phone</th><th scope="col">Check-in times on hot days</th></tr></thead>
        <tbody>${peopleRows.length ? peopleRows : blankRows(2, 3)}</tbody>
      </table>
    </section>

    <section class="heat-plan__section">
      <h2>${icon('clipboard-check', { size: 18 })}Heatwave checklist <span class="heat-plan__aside">Keep this plan by the phone or on the fridge.</span></h2>
      <ul class="heat-plan__checklist">${HEATWAVE_CHECKLIST.map((item) => html`<li><span class="heat-plan__tick" aria-hidden="true"></span>${item}</li>`)}</ul>
    </section>

    <footer class="heat-plan__footer">
      <p><strong>Not medical advice.</strong> If you are worried about someone, call for help. Made with HeatWise — free, private heat-safety planning.</p>
      <p>${ATTRIBUTION}</p>
    </footer>
  </article>`;
}

/* ================================================================================================
 * Printing
 * ============================================================================================== */

let cleanupCurrent = null;

/** The #print-root element (created if a page is missing it). */
function printRoot() {
  let root = document.getElementById('print-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'print-root';
    root.hidden = true;
    document.body.append(root);
  }
  return root;
}

/**
 * Put the heat plan in place for printing (without opening the print dialog).
 * Useful from a `beforeprint` handler, so Ctrl+P on the People page prints the plan too.
 * @param {object} ctx view context
 * @returns {() => void} cleanup (also runs automatically on `afterprint`)
 */
export function preparePrintPlan(ctx) {
  cleanupCurrent?.();
  const root = printRoot();
  setHTML(root, buildHeatPlan(ctx));
  root.hidden = false;
  document.body.classList.add('print-plan');

  const cleanup = () => {
    window.removeEventListener('afterprint', cleanup);
    if (cleanupCurrent !== cleanup) return;
    cleanupCurrent = null;
    document.body.classList.remove('print-plan');
    root.hidden = true;
    root.replaceChildren();
  };
  cleanupCurrent = cleanup;
  window.addEventListener('afterprint', cleanup);
  return cleanup;
}

/** True while the heat plan is in place for printing. */
export function isPrintPlanReady() {
  return cleanupCurrent !== null;
}

/**
 * Fill #print-root with the heat plan and open the browser's print dialog.
 * @param {object} ctx view context
 * @returns {boolean} false when the plan could not be prepared or printing is unavailable
 */
export function printHeatPlan(ctx) {
  let cleanup = null;
  try {
    cleanup = preparePrintPlan(ctx);
  } catch (err) {
    console.warn('HeatWise: could not prepare the heat plan', err);
    cleanupCurrent?.();
    return false;
  }
  try {
    window.print();
    return true;
  } catch (err) {
    console.warn('HeatWise: printing is not available', err);
    cleanup();
    return false;
  }
}
