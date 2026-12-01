/**
 * Welcome — the first-run flow. Each step has its own address, so the browser's Back button works:
 *
 *   #/welcome            1. What HeatWise does, or "See a heatwave replay" with no setup at all
 *   #/welcome/location   2. Choose a place: search, or "Use my location"
 *   #/welcome/profile    3. A few quick questions that make the warnings personal → Today
 *
 * The shell re-renders this view whenever saved data changes (for example while the forecast for a
 * new place loads). The place search in step 2 is kept alive across those re-renders, so whatever
 * you are typing is never lost.
 */
import { html, raw, setHTML, icon, delegate, announce, spinner, riskBadge } from '../ui.js';
import { mountPlaceSearch } from '../components/place-picker.js';
import { placeLabel } from '../geo.js';
import { personalThresholds } from '../risk.js';
import { brandMarkSvg } from '../icons.js';
import { welcomeIllustration } from '../content/art.js';
import {
  ageField, coolingField, switchField, profilePatchFrom, canBePregnant, cautionSentence, THRESHOLD_ROWS,
} from '../content/profile.js';
import { preciseTemp } from '../content/text.js';

const STEPS = ['welcome', 'location', 'profile'];
const TITLES = { welcome: 'Welcome', location: 'Choose your place', profile: 'About you' };
const DEMO_REPLAY = 'pnw-2021';

/** Which step the address asks for. */
const stepOf = (ctx) => {
  const param = String(ctx?.route?.params?.[0] ?? '').toLowerCase();
  return STEPS.includes(param) ? param : 'welcome';
};

export const meta = { title: (ctx) => TITLES[stepOf(ctx)] };

/** The user's own saved place (in a replay, ctx.place is the replay's city). */
const savedPlace = (ctx) => ctx.state.places.find((p) => p.id === ctx.state.activePlaceId) ?? null;

/**
 * @param {HTMLElement} root the <main> element
 * @param {object} ctx view context from app.js
 */
export function render(root, ctx) {
  const step = stepOf(ctx);
  if (step === 'location') renderLocation(root, ctx);
  else if (step === 'profile') renderProfile(root, ctx);
  else renderWelcome(root, ctx);
}

/**
 * Fast path when only "now" moved (a replay tick or a new hour). No step depends on the time, so
 * keep the page as it is instead of rebuilding it (and replaying the illustration) every tick.
 * @param {HTMLElement} root the <main> element
 * @param {object} ctx view context from app.js
 */
export function update(root, ctx) {
  if (!root.querySelector(':scope > .view--onboarding')) render(root, ctx);
}

/* ================================================================================================
 * Step 1 — welcome
 * ============================================================================================== */

const VALUES = [
  { icon: 'thermometer', title: 'Know when it’s dangerous for you', text: 'Heat and air-quality risk for each hour, tuned to your age, health and home.' },
  { icon: 'clock', title: 'Know what to do, and when', text: 'Clear steps for today and the safest times to go out.' },
  { icon: 'users', title: 'Look after others', text: 'Check-in reminders and ready-to-send messages for neighbours and family.' },
];

function renderWelcome(root, ctx) {
  setHTML(root, html`<div class="view view--onboarding onb onb--welcome">
    ${ctx.state.onboarded ? html`<p class="note onb-done">${icon('check-circle', { size: 18 })}<span>You’re already set up. <a href="#/today">Go to Today</a> or walk through the tour again.</span></p>` : ''}
    <section class="onb-hero" aria-labelledby="onb-title">
      <div class="onb-hero__text">
        <p class="onb-eyebrow">${raw(brandMarkSvg(22))}<span>Heat and air safety, hour by hour</span></p>
        <h1 class="onb-hero__title" id="onb-title" tabindex="-1">Know when heat and air are dangerous — <span class="onb-accent">for you</span></h1>
        <p class="onb-hero__intro">HeatWise turns your local forecast into simple, hour-by-hour advice for your age, health and home.</p>
        <div class="onb-actions">
          <a class="btn btn--primary btn--lg onb-start" id="onb-start" href="#/welcome/location"><span>Get started</span>${icon('arrow-right', { size: 20 })}</a>
          <button type="button" class="btn btn--secondary btn--lg onb-demo" id="onb-replay" data-action="replay" aria-describedby="onb-replay-hint">
            <span class="onb-demo__icon">${icon('history', { size: 20 })}</span><span data-label>See a heatwave replay (no setup)</span>
          </button>
        </div>
        <p class="onb-demo-hint" id="onb-replay-hint">Watch Portland’s record 2021 heat dome hour by hour, with the same engine.</p>
        <ul class="onb-values" role="list">
          ${VALUES.map((v) => html`<li class="onb-value">
            <span class="icon-circle onb-value__icon">${icon(v.icon, { size: 20 })}</span>
            <span class="onb-value__text"><strong>${v.title}</strong><span>${v.text}</span></span>
          </li>`)}
        </ul>
        <ul class="onb-trust" role="list">
          <li>${icon('lock', { size: 16 })}<span>Free, with no sign-up. Your answers stay on this device.</span></li>
          <li>${icon('book', { size: 16 })}<span>Built on guidance from the CDC, WHO, US EPA and the US National Weather Service.</span></li>
        </ul>
      </div>
      <div class="onb-hero__art">${welcomeIllustration()}</div>
    </section>
  </div>`);

  root.querySelector('#onb-replay')?.addEventListener('click', (event) => startDemo(event.currentTarget, ctx), { signal: ctx.signal });
}

/** "See a heatwave replay": load the Pacific Northwest replay and jump straight into it. */
async function startDemo(button, ctx) {
  if (button.getAttribute('aria-disabled') === 'true') return;
  const label = button.querySelector('[data-label]');
  const iconSlot = button.querySelector('.onb-demo__icon');
  const original = { label: label?.textContent ?? '', icon: iconSlot?.innerHTML ?? '' };
  button.setAttribute('aria-disabled', 'true');
  button.setAttribute('aria-busy', 'true');
  if (label) label.textContent = 'Loading the replay…';
  if (iconSlot) setHTML(iconSlot, spinner());

  let ok = false;
  try {
    ok = await ctx.actions.startReplay(DEMO_REPLAY);
  } catch (err) {
    console.warn('HeatWise: the demo replay could not start', err);
  }
  // On success the app moves to Today. If it failed (a message was shown), let the user try again.
  if (!ok && button.isConnected) {
    button.removeAttribute('aria-disabled');
    button.removeAttribute('aria-busy');
    if (label) label.textContent = original.label;
    if (iconSlot) setHTML(iconSlot, raw(original.icon));
  }
}

/* ================================================================================================
 * Shared step chrome
 * ============================================================================================== */

function progress(n, backHref) {
  return html`<div class="onb-progress">
    <a class="btn btn--ghost btn--sm onb-back" id="onb-back" href="${backHref}">${icon('chevron-left', { size: 18 })}<span>Back</span></a>
    <div class="onb-progress__steps">
      <span class="dots" aria-hidden="true">${[1, 2, 3].map((i) => html`<span class="dots__dot${i < n ? ' is-done' : ''}${i === n ? ' is-active' : ''}"></span>`)}</span>
      <span class="onb-progress__text">Step ${n} of 3</span>
    </div>
  </div>`;
}

/* ================================================================================================
 * Step 2 — location
 * ============================================================================================== */

/** The inline search, kept alive across re-renders of step 2: { el, handle }. */
let search = null;

function renderLocation(root, ctx) {
  const place = savedPlace(ctx);
  setHTML(root, html`<div class="view view--onboarding onb onb--step">
    <div class="onb-panel">
      ${progress(2, '#/welcome')}
      <header class="onb-step__header">
        <span class="icon-circle icon-circle--lg onb-step__icon">${icon('map-pin', { size: 26 })}</span>
        <h1 class="onb-step__title" id="onb-step-title" tabindex="-1">Where are you?</h1>
        <p class="onb-step__intro">HeatWise uses the forecast for your town. You can add more places later.</p>
      </header>
      ${place ? html`<div class="onb-current">
        <span class="onb-current__icon">${icon('map-pin', { size: 20 })}</span>
        <span class="onb-current__text"><span class="onb-current__label">Selected</span><strong>${placeLabel(place)}</strong></span>
        <a class="btn btn--primary" id="onb-continue" href="#/welcome/profile">Continue</a>
      </div>` : ''}
      <div class="onb-search" id="onb-search-slot"></div>
      <div class="onb-step__footer">
        <a class="btn btn--ghost" id="onb-skip-location" href="#/welcome/profile">Skip for now</a>
      </div>
    </div>
  </div>`);
  attachSearch(root.querySelector('#onb-search-slot'), ctx, Boolean(place));
}

/**
 * Put the place search into the page, reusing the one from the previous render if there is one.
 * @param {HTMLElement|null} slot placeholder element
 * @param {object} ctx
 * @param {boolean} hasPlace a place is already chosen (the label then says "another")
 */
function attachSearch(slot, ctx, hasPlace) {
  if (!slot) return;
  if (!search) {
    const el = document.createElement('div');
    el.className = 'onb-search__inner';
    const { actions } = ctx;
    const handle = mountPlaceSearch(el, {
      label: hasPlace ? 'Or search for another town or city' : 'Search for your town or city',
      allowGps: true,
      suggestions: true,
      onPick: (place) => {
        const id = actions.addPlace(place);
        if (!id) return;
        announce(`Location set to ${placeLabel(place, { short: true })}.`);
        actions.navigate('#/welcome/profile');
      },
    });
    search = { el, handle };
  }
  slot.append(search.el);

  // When this render is torn down, keep the search only if the next render took it back.
  const mine = search;
  ctx.signal.addEventListener('abort', () => queueMicrotask(() => {
    if (search === mine && !mine.el.isConnected) {
      mine.handle.destroy();
      search = null;
    }
  }), { once: true });
}

/* ================================================================================================
 * Step 3 — quick profile
 * ============================================================================================== */

function renderProfile(root, ctx) {
  const p = ctx.profile;
  const place = savedPlace(ctx);
  const t = personalThresholds(p);
  const hasCondition = Array.isArray(p.conditions) && p.conditions.length > 0;
  setHTML(root, html`<div class="view view--onboarding onb onb--step">
    <div class="onb-panel">
      ${progress(3, '#/welcome/location')}
      <header class="onb-step__header">
        <span class="icon-circle icon-circle--lg onb-step__icon">${icon('user', { size: 26 })}</span>
        <h1 class="onb-step__title" id="onb-step-title" tabindex="-1">Who are you planning for?</h1>
        <p class="onb-step__intro">Heat affects people differently. A few quick answers make your warnings personal. You can change them any time in Settings.</p>
      </header>
      ${place ? html`<p class="onb-place-chip">${icon('map-pin', { size: 16 })}<span>Forecast for <strong>${place.name}</strong></span><a href="#/welcome/location">Change<span class="visually-hidden"> place</span></a></p>` : ''}

      <div class="onb-form">
        ${ageField(p, { idPrefix: 'onb', legend: 'Age' })}
        ${coolingField(p, { idPrefix: 'onb', legend: 'Cooling at home' })}
        <fieldset class="fieldset onb-switches">
          <legend class="label">Does any of this apply?</legend>
          ${switchField('hasCondition', hasCondition, { idPrefix: 'onb' })}
          ${switchField('medications', p.medications, { idPrefix: 'onb' })}
          ${switchField('livesAlone', p.livesAlone, { idPrefix: 'onb' })}
          ${switchField('outdoorWork', p.outdoorWork, { idPrefix: 'onb' })}
          ${canBePregnant(p) ? switchField('pregnant', p.pregnant, { idPrefix: 'onb' }) : ''}
        </fieldset>
      </div>

      <section class="onb-preview" aria-labelledby="onb-preview-title">
        <h2 class="onb-preview__title" id="onb-preview-title">${icon('sparkles', { size: 18 })}<span>Your heat warnings</span></h2>
        <ul class="onb-preview__levels" role="list">
          ${THRESHOLD_ROWS.map(({ key, level }) => html`<li class="onb-preview__level">
            ${riskBadge(level, { size: 'sm' })}<span class="onb-preview__temp">from <strong>${preciseTemp(ctx.fmt, t[key])}</strong></span>
          </li>`)}
        </ul>
        <p class="onb-preview__text">${cautionSentence(p, ctx.fmt)}</p>
      </section>

      <div class="onb-step__footer onb-step__footer--finish">
        <button type="button" class="btn btn--primary btn--lg" id="onb-finish" data-action="finish">${place ? 'Finish and see my forecast' : 'Finish'}${icon('arrow-right', { size: 20 })}</button>
        <button type="button" class="btn btn--ghost" id="onb-skip-profile" data-action="finish">Skip for now</button>
      </div>
    </div>
  </div>`);

  const { signal, actions } = ctx;
  delegate(root, 'change', 'input[data-profile]', (event, input) => {
    const patch = profilePatchFrom(input, ctx.profile, root);
    if (!patch) return;
    actions.updateProfile(patch);
    announce(cautionSentence({ ...ctx.profile, ...patch }, ctx.fmt));
  }, { signal });
  delegate(root, 'click', '[data-action="finish"]', () => actions.completeOnboarding(), { signal });
}
