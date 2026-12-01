/**
 * Settings — who you are planning for (with your personal warning levels updating live), your
 * places, display options, the emergency number, privacy and data, and about.
 *
 * Every control saves straight away through ctx.actions (updateProfile, updateSettings, …). The shell
 * then re-renders this view and puts keyboard focus back on the same control (all controls have ids).
 * Deep links such as #/settings/safety scroll to that card.
 */
import { html, raw, setHTML, icon, delegate, debounce, toast, announce, flagEmoji } from '../ui.js';
import { openPlacePicker } from '../components/place-picker.js';
import { placeLabel } from '../geo.js';
import { emergencyFor } from '../emergency.js';
import { resolveUnits } from '../format.js';
import { ATTRIBUTION } from '../api.js';
import { brandMarkSvg } from '../icons.js';
import {
  ageField, coolingField, switchField, conditionsField, profilePatchFrom, thresholdsTable, factorSummary,
  canBePregnant, cautionSentence,
} from '../content/profile.js';
import { PRIVACY_POINTS } from '../content/sources.js';
import { telHref, focusableScrollers, AUTHOR_NAME } from '../content/text.js';

export const meta = { title: 'Settings' };

/** Cards that can be deep-linked: #/settings/<id>. */
const CARDS = ['profile', 'places', 'display', 'safety', 'privacy', 'about'];

/** Card asked for by the last render, so a plain re-render doesn't jump the page. */
let lastCard = null;

/** Where to put focus after the next render (a control we are about to remove, for example). */
let pendingFocus = null;

/* ================================================================================================
 * Render
 * ============================================================================================== */

/**
 * @param {HTMLElement} root the <main> element
 * @param {object} ctx view context from app.js
 */
export function render(root, ctx) {
  const requested = String(ctx.route?.params?.[0] ?? '').toLowerCase();
  const card = CARDS.includes(requested) ? requested : null;
  const fresh = !root.querySelector(':scope > .view--settings');
  const moved = fresh || card !== lastCard;
  lastCard = card;
  const typing = fresh ? null : fieldBeingTyped(root, ctx);

  setHTML(root, page(ctx));
  if (typing) {
    const input = root.querySelector(typing.selector);
    if (input) input.value = typing.value;
  }
  wire(root, ctx);

  if (moved && card) scrollToCard(card);
  if (pendingFocus) {
    root.querySelector(pendingFocus)?.focus({ preventScroll: true });
    pendingFocus = null;
  }
}

/**
 * Fast path when only "now" moved (replay tick or a new hour). Only the clock example depends on the
 * time, so update it in place: rebuilding the form while someone types would move their cursor.
 * @param {HTMLElement} root the <main> element
 * @param {object} ctx view context from app.js
 */
export function update(root, ctx) {
  const hint = root.querySelector(':scope > .view--settings #set-timeFormat-hint');
  if (!hint) {
    render(root, ctx);
    return;
  }
  hint.textContent = clockHint(ctx);
}

/** The text fields that save as you type, and the saved value each one shows. */
const TEXT_FIELDS = [
  { selector: '#set-name', saved: (ctx) => ctx.profile.name ?? '' },
  { selector: '#set-emergency', saved: (ctx) => ctx.settings.emergencyOverride ?? '' },
];

/**
 * The text field that has focus, if what is typed in it differs from what this render would show.
 * Leaving the page saves a half-typed value just before the next render, which can still carry the
 * old value; keeping the typed text means the cursor (put back by the shell) stays where it was.
 * @returns {{ selector: string, value: string }|null}
 */
function fieldBeingTyped(root, ctx) {
  const active = document.activeElement;
  for (const field of TEXT_FIELDS) {
    const input = root.querySelector(field.selector);
    if (input && input === active && input.value !== field.saved(ctx)) return { selector: field.selector, value: input.value };
  }
  return null;
}

function page(ctx) {
  return html`<div class="view view--settings">
    <header class="page-header">
      <p class="page-header__eyebrow">${icon('settings', { size: 14 })}<span>Settings</span></p>
      <h1 class="page-header__title" tabindex="-1">Make HeatWise fit you</h1>
      <p class="page-header__intro">Your profile, places and display options. Everything is saved on this device only.</p>
    </header>
    <div class="set-grid">
      ${profileCard(ctx)}
      ${levelsCard(ctx)}
      ${placesCard(ctx)}
      ${displayCard(ctx)}
      ${safetyCard(ctx)}
      ${privacyCard(ctx)}
      ${aboutCard()}
    </div>
  </div>`;
}

/** A settings card with an icon, a title and a one-line description. */
function card(id, { iconName, title, intro, body, className = '' }) {
  return html`<section class="card set-card set-card--${id} ${className}" id="settings-${id}" aria-labelledby="settings-${id}-title">
    <header class="set-card__header">
      <span class="icon-circle">${icon(iconName, { size: 20 })}</span>
      <div>
        <h2 class="set-card__title" id="settings-${id}-title" tabindex="-1">${title}</h2>
        ${intro ? html`<p class="set-card__intro">${intro}</p>` : ''}
      </div>
    </header>
    ${body}
  </section>`;
}

/* ------------------------------------------------------------------------------------------------
 * Profile + live levels
 * ---------------------------------------------------------------------------------------------- */

function profileCard(ctx) {
  const p = ctx.profile;
  return card('profile', {
    iconName: 'user',
    title: 'Who are you planning for?',
    intro: 'Heat affects people differently. These answers set the personal warning levels next to this card.',
    body: html`<div class="set-form">
      <div class="set-group">
        <div class="field">
          <label class="label" for="set-name">Name or label <span class="label__optional">(optional)</span></label>
          <input class="input set-name" id="set-name" type="text" maxlength="40" autocomplete="off" spellcheck="false"
            placeholder="For example: Me, Mum, Grandad" value="${p.name ?? ''}" aria-describedby="set-name-hint">
          <p class="help" id="set-name-hint">Helps you remember whose plan this is.</p>
        </div>
        ${ageField(p, { idPrefix: 'set' })}
        ${canBePregnant(p) ? switchField('pregnant', p.pregnant, { idPrefix: 'set' }) : ''}
      </div>

      <div class="set-group">
        <h3 class="set-group__title">Health</h3>
        ${conditionsField(p, { idPrefix: 'set' })}
        ${switchField('medications', p.medications, { idPrefix: 'set' })}
      </div>

      <div class="set-group">
        <h3 class="set-group__title">Home and daily life</h3>
        ${coolingField(p, { idPrefix: 'set' })}
        ${switchField('livesAlone', p.livesAlone, { idPrefix: 'set' })}
        ${switchField('outdoorWork', p.outdoorWork, { idPrefix: 'set' })}
        ${switchField('acclimatized', p.acclimatized, { idPrefix: 'set' })}
      </div>
    </div>`,
  });
}

function levelsCard(ctx) {
  return html`<div class="set-aside">
    ${card('levels', {
      iconName: 'thermometer',
      title: 'Your personal levels',
      intro: 'The feels-like temperature where each level starts. Updates as you change your profile.',
      className: 'set-levels',
      body: html`${thresholdsTable(ctx.profile, ctx.fmt)}
        ${factorSummary(ctx.profile, ctx.fmt)}
        <p class="set-levels__more"><a href="#/learn/method">How HeatWise works ${icon('arrow-right', { size: 16 })}</a></p>`,
    })}
  </div>`;
}

/* ------------------------------------------------------------------------------------------------
 * Places
 * ---------------------------------------------------------------------------------------------- */

function placesCard(ctx) {
  const { places, activePlaceId } = ctx.state;
  const replay = ctx.mode === 'replay';
  const list = places.length
    ? html`<ul class="set-places" role="list">
      ${places.map((place) => {
        const active = place.id === activePlaceId;
        const label = placeLabel(place);
        const meta = label.startsWith(place.name) ? label.slice(place.name.length).replace(/^,\s*/, '') : label;
        const flag = flagEmoji(place.countryCode);
        return html`<li class="set-place${active ? ' is-active' : ''}">
          <span class="set-place__flag" aria-hidden="true">${flag || icon(place.source === 'gps' ? 'locate' : 'map-pin', { size: 18 })}</span>
          <span class="set-place__text">
            <span class="set-place__name">${place.name}</span>
            ${meta ? html`<span class="set-place__meta">${meta}</span>` : ''}
            ${active ? html`<span class="set-place__tag">${icon('check', { size: 14 })}Showing its forecast</span>` : ''}
          </span>
          ${active ? '' : html`<button type="button" class="btn btn--sm btn--secondary" data-action="activate-place" data-id="${place.id}">Show<span class="visually-hidden"> the forecast for ${place.name}</span></button>`}
          <button type="button" class="btn btn--icon btn--ghost set-place__remove" data-action="remove-place" data-id="${place.id}" aria-label="Remove ${place.name}">${icon('trash', { size: 18 })}</button>
        </li>`;
      })}
    </ul>`
    : html`<p class="set-empty">${icon('map-pin', { size: 18 })}<span>No places yet. Add your town to get a forecast.</span></p>`;
  return card('places', {
    iconName: 'map-pin',
    title: 'Your places',
    intro: 'HeatWise shows the forecast for one place at a time. Add home, work or family.',
    body: html`${replay ? html`<p class="note">${icon('history', { size: 18 })}<span>You are watching a replay. Your places are used again when you exit it.</span></p>` : ''}
      ${list}
      <div class="set-actions">
        <button type="button" class="btn btn--secondary" id="set-add-place" data-action="add-place">${icon('plus', { size: 18 })}<span>Add a place</span></button>
      </div>`,
  });
}

/* ------------------------------------------------------------------------------------------------
 * Display
 * ---------------------------------------------------------------------------------------------- */

/** "Times look like this: 3 pm (time in Alice Springs)." — the only text on this page that changes with the time. */
function clockHint(ctx) {
  return `Times look like this: ${ctx.fmt.time(ctx.now)}${ctx.place ? ` (time in ${ctx.place.name})` : ''}.`;
}

/** A labelled row of real radio buttons styled as a segmented control. */
function segmentedSetting(setting, { legend, value, options, hint = '' }) {
  const hintId = `set-${setting}-hint`;
  return html`<fieldset class="fieldset set-segment" ${hint ? raw(`aria-describedby="${hintId}"`) : ''}>
    <legend class="label">${legend}</legend>
    <div class="segmented segmented--block">
      ${options.map((o) => html`<label class="segmented__option">
        <input type="radio" name="set-${setting}" id="set-${setting}-${o.value}" value="${o.value}" data-setting="${setting}" ${value === o.value ? 'checked' : ''}>
        ${o.icon ? icon(o.icon, { size: 16 }) : ''}<span>${o.label}</span>
      </label>`)}
    </div>
    ${hint ? html`<p class="help" id="${hintId}">${hint}</p>` : ''}
  </fieldset>`;
}

function displayCard(ctx) {
  const s = ctx.settings;
  const place = ctx.place;
  const autoUnits = resolveUnits('auto', place?.countryCode ?? null) === 'imperial' ? '°F' : '°C';
  const unitsHint = place
    ? `Auto uses ${autoUnits} for ${place.name}. Showing ${ctx.fmt.tempUnit}.`
    : 'Auto uses °F for the United States and a few other places, and °C everywhere else.';
  return card('display', {
    iconName: 'sliders',
    title: 'Display',
    intro: 'Units, clock, colours and text size.',
    body: html`<div class="set-form">
      ${segmentedSetting('units', {
        legend: 'Temperature',
        value: s.units,
        options: [{ value: 'auto', label: 'Auto' }, { value: 'metric', label: '°C' }, { value: 'imperial', label: '°F' }],
        hint: unitsHint,
      })}
      ${segmentedSetting('timeFormat', {
        legend: 'Clock',
        value: s.timeFormat,
        options: [{ value: 'auto', label: 'Auto' }, { value: '12h', label: '12-hour' }, { value: '24h', label: '24-hour' }],
        hint: clockHint(ctx),
      })}
      ${segmentedSetting('theme', {
        legend: 'Theme',
        value: s.theme,
        options: [{ value: 'auto', label: 'Auto' }, { value: 'light', label: 'Light', icon: 'sun' }, { value: 'dark', label: 'Dark', icon: 'moon' }],
        hint: 'Auto follows your device.',
      })}
      ${segmentedSetting('textSize', {
        legend: 'Text size',
        value: s.textSize,
        options: [{ value: 'normal', label: 'Standard' }, { value: 'large', label: 'Large' }],
        hint: 'Large makes all text a little bigger.',
      })}
    </div>`,
  });
}

/* ------------------------------------------------------------------------------------------------
 * Safety: emergency number
 * ---------------------------------------------------------------------------------------------- */

/** The user's own (live) place: in a replay the emergency number should still work where they are. */
function homePlace(ctx) {
  return ctx.state.places.find((p) => p.id === ctx.state.activePlaceId) ?? (ctx.mode === 'live' ? ctx.place : null);
}

function safetyCard(ctx) {
  const override = ctx.settings.emergencyOverride || '';
  const home = homePlace(ctx);
  const detected = emergencyFor(home?.countryCode ?? null, '');
  const where = home?.country || home?.name || null;
  const detectedText = detected.known && where
    ? html`For ${where}: <strong>${detected.number}</strong> (${detected.label.toLowerCase()}).${detected.note ? ` ${detected.note}` : ''}`
    : html`We don’t know the number for ${where ?? 'your place'} yet, so HeatWise suggests <strong>${detected.number}</strong>. ${detected.note ?? ''}`;
  const number = ctx.emergency?.number || detected.number;
  return card('safety', {
    iconName: 'phone',
    title: 'Emergency number',
    intro: 'Shown at the bottom of every page, on Learn and in the symptom checker.',
    body: html`<div class="set-form">
      <p class="set-detected">${icon('info', { size: 18 })}<span>${detectedText}</span></p>
      <div class="field">
        <label class="label" for="set-emergency">Use a different number <span class="label__optional">(optional)</span></label>
        <input class="input set-emergency" id="set-emergency" type="tel" inputmode="tel" autocomplete="off" maxlength="16"
          placeholder="${detected.number}" value="${override}" aria-describedby="set-emergency-hint">
        <p class="help" id="set-emergency-hint">Leave it empty to use ${detected.number}. Digits, + * and # only.</p>
      </div>
      <div class="set-call">
        <span class="set-call__label">HeatWise shows</span>
        <a class="btn btn--sm set-call__button" href="${telHref(number)}">${icon('phone', { size: 16 })}<span>Call ${number}</span></a>
        ${override ? html`<button type="button" class="btn btn--sm btn--ghost" id="set-emergency-clear" data-action="clear-emergency">Use ${detected.number} instead</button>` : ''}
      </div>
    </div>`,
  });
}

/* ------------------------------------------------------------------------------------------------
 * Privacy & data, About
 * ---------------------------------------------------------------------------------------------- */

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function privacyCard(ctx) {
  const { places, people, coolPlaces } = ctx.state;
  return card('privacy', {
    iconName: 'shield-check',
    title: 'Privacy & data',
    intro: 'Everything stays on this device.',
    body: html`<ul class="set-privacy" role="list">
        ${PRIVACY_POINTS.map((p) => html`<li>${icon(p.icon, { size: 18 })}<span>${p.text}</span></li>`)}
      </ul>
      <p class="set-stored">Saved on this device: ${plural(places.length, 'place', 'places')}, ${plural(people.length, 'person', 'people')} and ${plural(coolPlaces.length, 'cool place', 'cool places')}.</p>
      <div class="set-danger">
        <div>
          <h3 class="set-danger__title">Delete all my data</h3>
          <p class="help">Removes your profile, places, people, cool places and saved forecasts from this device. This can’t be undone.</p>
        </div>
        <button type="button" class="btn btn--danger" id="set-reset" data-action="reset-data">${icon('trash', { size: 18 })}<span>Delete all data</span></button>
      </div>`,
  });
}

function aboutCard() {
  const version = (typeof window !== 'undefined' && window.__heatwise?.version) || '1.0.0';
  return card('about', {
    iconName: 'info',
    title: 'About HeatWise',
    intro: '',
    body: html`<div class="set-about">
      <div class="set-about__brand">
        ${raw(brandMarkSvg(48))}
        <div>
          <p class="set-about__name">HeatWise <span class="set-about__version">version ${version}</span></p>
          <p class="set-about__tagline">Personal heat and air safety, hour by hour.</p>
        </div>
      </div>
      <p>Free and open source under the MIT licence. Built by ${AUTHOR_NAME} for the Code for Change hackathon.</p>
      <p class="help">${ATTRIBUTION}</p>
      <ul class="set-links" role="list">
        <li><a href="#/learn/method">${icon('sliders', { size: 16 })}<span>How HeatWise works</span></a></li>
        <li><a href="#/learn/sources">${icon('book', { size: 16 })}<span>Sources and privacy</span></a></li>
        <li><a href="#/welcome">${icon('sparkles', { size: 16 })}<span>See the welcome tour again</span></a></li>
      </ul>
    </div>`,
  });
}

/* ================================================================================================
 * Events
 * ============================================================================================== */

function wire(root, ctx) {
  const { signal, actions } = ctx;

  // Profile controls (radios, switches, condition checkboxes) save on change.
  delegate(root, 'change', 'input[data-profile]', (event, input) => {
    const patch = profilePatchFrom(input, ctx.profile, root);
    if (!patch) return;
    actions.updateProfile(patch);
    announce(cautionSentence({ ...ctx.profile, ...patch }, ctx.fmt));
  }, { signal });

  // Display controls.
  delegate(root, 'change', 'input[data-setting]', (event, input) => {
    if (input.type === 'radio' && !input.checked) return;
    actions.updateSettings({ [input.dataset.setting]: input.value });
  }, { signal });

  // Text fields save shortly after typing stops, and when you leave the field.
  watchPointer();
  textSetting(root, signal, '#set-name', 40, (value) => {
    if (value !== (ctx.profile.name ?? '')) actions.updateProfile({ name: value });
  });
  textSetting(root, signal, '#set-emergency', 16, (value) => {
    if (value !== (ctx.settings.emergencyOverride ?? '')) actions.updateSettings({ emergencyOverride: value });
  });

  focusableScrollers(root, signal);

  delegate(root, 'click', '[data-action]', (event, el) => {
    switch (el.dataset.action) {
      case 'activate-place': activatePlace(ctx, el.dataset.id); break;
      case 'remove-place': removePlace(ctx, el.dataset.id); break;
      case 'add-place': addPlace(ctx); break;
      case 'clear-emergency':
        waitingSaves.get('#set-emergency')?.(); // a number typed just before this click is dropped too
        waitingSaves.delete('#set-emergency');
        pendingFocus = '#set-emergency';
        actions.updateSettings({ emergencyOverride: '' });
        break;
      case 'reset-data': actions.resetAllData(); break;
      default: break;
    }
  }, { signal });
}

/**
 * Save a text input 700 ms after typing stops, on change (blur/Enter), and before the view goes away.
 * Reads the live element each time, because a re-render replaces it.
 */
function textSetting(root, signal, selector, maxLength, save) {
  const input = root.querySelector(selector);
  if (!input) return;
  const read = () => (document.querySelector(selector) ?? input).value.slice(0, maxLength);
  const later = debounce(() => saveWhenFree(selector, read(), save), 700);
  input.addEventListener('input', (event) => {
    if (!event.isComposing) later();
  }, { signal });
  input.addEventListener('change', () => {
    later.cancel();
    const el = document.querySelector(selector) ?? input;
    if (selector === '#set-name') el.value = el.value.trim();
    saveWhenFree(selector, read(), save);
  }, { signal });
  signal.addEventListener('abort', () => later.flush(), { once: true });
}

/** Text-field saves waiting for a click or key press to finish: selector → cancel(). */
const waitingSaves = new Map();

/** Is a mouse button, pen or finger down? (Watched from the first Settings render on.) */
let pointerDown = false;
let watchingPointer = false;

function watchPointer() {
  if (watchingPointer) return;
  watchingPointer = true;
  window.addEventListener('pointerdown', () => { pointerDown = true; }, true);
  window.addEventListener('pointerup', () => { pointerDown = false; }, true);
  window.addEventListener('pointercancel', () => { pointerDown = false; }, true);
}

/**
 * Save `value` once the click, tap or key press in progress is over. A text field's change event fires
 * while the browser is still moving focus to whatever was clicked or tabbed to, and saving re-renders
 * this page: doing that mid-click would drop the click and the focus, so the next keystrokes (a new
 * emergency number, say) would go nowhere.
 */
function saveWhenFree(selector, value, save) {
  waitingSaves.get(selector)?.();
  let timer = 0;
  const run = () => {
    stop();
    timer = setTimeout(() => {
      waitingSaves.delete(selector);
      save(value);
    }, 0);
  };
  const stop = () => {
    clearTimeout(timer);
    window.removeEventListener('pointerup', run, true);
    window.removeEventListener('pointercancel', run, true);
  };
  waitingSaves.set(selector, stop);
  if (!pointerDown) {
    run();
    return;
  }
  window.addEventListener('pointerup', run, true);
  window.addEventListener('pointercancel', run, true);
  timer = setTimeout(run, 3000); // in case the button is released somewhere we never hear about
}

function activatePlace(ctx, id) {
  const place = ctx.state.places.find((p) => p.id === id);
  if (!place) return;
  pendingFocus = `[data-action="remove-place"][data-id="${CSS.escape(id)}"]`;
  ctx.actions.setActivePlace(id);
  announce(`Showing the forecast for ${place.name}.`);
}

function removePlace(ctx, id) {
  const { places, activePlaceId } = ctx.state;
  const index = places.findIndex((p) => p.id === id);
  if (index < 0) return;
  const place = places[index];
  const wasActive = activePlaceId === id;
  const next = places[index + 1] ?? places[index - 1] ?? null;
  pendingFocus = next ? `[data-action="remove-place"][data-id="${CSS.escape(next.id)}"]` : '#set-add-place';
  const { actions } = ctx;
  actions.removePlace(id);
  toast(`Removed ${place.name}.`, {
    timeout: 7000,
    action: { label: 'Undo', onClick: () => actions.addPlace(place, { makeActive: wasActive }) },
  });
}

function addPlace(ctx) {
  const { actions } = ctx;
  const hadActive = Boolean(ctx.state.activePlaceId);
  openPlacePicker({
    title: 'Add a place',
    onPick: (place) => {
      const id = actions.addPlace(place, { makeActive: !hadActive });
      if (!id) return;
      if (hadActive) {
        toast(`Added ${place.name}.`, { type: 'success', action: { label: 'Show it', onClick: () => actions.setActivePlace(id) } });
      } else {
        announce(`Added ${place.name}. Showing its forecast.`);
      }
    },
  });
}

/** Scroll a card to just below the sticky header and focus its title. */
function scrollToCard(id) {
  const el = document.getElementById(`settings-${id}`);
  if (!el) return;
  const header = document.getElementById('app-header');
  const banners = document.getElementById('app-banners');
  let offset = (header?.getBoundingClientRect().height ?? 0) + 12;
  if (banners && getComputedStyle(banners).position === 'sticky') offset += banners.getBoundingClientRect().height;
  window.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top + window.scrollY - offset), left: 0, behavior: 'instant' });
  el.querySelector('.set-card__title')?.focus({ preventScroll: true });
}
