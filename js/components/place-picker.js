/**
 * Place picker: search any city or town (Open-Meteo geocoding) or use the device location.
 *
 *  - `openPlacePicker()` shows it in a modal (with the user's saved places for quick switching).
 *  - `mountPlaceSearch()` renders the same search inline (onboarding, settings).
 *
 * Keyboard: type to search (300 ms debounce, 2+ characters), ↓/↑ to move through results,
 * Enter to choose, Esc to return to the search box.
 */
import { html, raw, setHTML, icon, debounce, openModal, flagEmoji, spinner } from '../ui.js';
import { searchPlaces, locateMe, placeLabel } from '../geo.js';

let seq = 0;

/** Messages for locateMe() error codes. */
const GPS_ERRORS = {
  denied: 'Location access is turned off for this site. You can search for your town instead.',
  unsupported: "This browser can't share your location. Please search for your town instead.",
  timeout: 'Finding your location took too long. Try again, or search for your town.',
  unavailable: "Your location isn't available right now. Please search for your town instead.",
};

/** A few example searches; handy for first-time users and demos. */
const SUGGESTIONS = ['Phoenix', 'Seville', 'New Delhi', 'Alice Springs', 'Rio de Janeiro'];

/** Second line for a result: region and country, without repeating the name. */
function placeMeta(place) {
  const parts = [place.admin1, place.country].filter((part, i, all) => part && part !== place.name && all.indexOf(part) === i);
  return parts.join(', ');
}

/** One selectable place row (a real <button>, so it works with every input method). */
function placeButton(place, index, { current = false, kind = 'result' } = {}) {
  const flag = flagEmoji(place.countryCode);
  const meta = placeMeta(place);
  return html`<li class="place-option-item">
    <button type="button" class="place-option${current ? ' is-current' : ''}" data-kind="${kind}" data-index="${index}" ${current ? raw('aria-current="true"') : ''}>
      <span class="place-option__flag" aria-hidden="true">${flag || icon('map-pin', { size: 18 })}</span>
      <span class="place-option__text">
        <span class="place-option__name">${place.name}</span>${meta ? html`<span class="visually-hidden">, </span><span class="place-option__meta">${meta}</span>` : ''}
      </span>
      ${current ? html`<span class="place-option__badge">${icon('check', { size: 16 })}<span>Current</span></span>` : html`<span class="place-option__go">${icon('chevron-right', { size: 18 })}</span>`}
    </button>
  </li>`;
}

/** Move focus between option buttons with the arrow keys; returns true when it handled the key. */
function handleListKeys(event, list, input) {
  const buttons = [...list.querySelectorAll('button.place-option')];
  const index = buttons.indexOf(document.activeElement);
  if (index < 0) return false;
  let next = null;
  if (event.key === 'ArrowDown') next = buttons[Math.min(buttons.length - 1, index + 1)];
  else if (event.key === 'ArrowUp') next = index === 0 ? input : buttons[index - 1];
  else if (event.key === 'Home') next = buttons[0];
  else if (event.key === 'End') next = buttons[buttons.length - 1];
  else if (event.key === 'Escape' && input) next = input;
  if (!next) return false;
  event.preventDefault();
  if (event.key === 'Escape') event.stopPropagation(); // keep the modal open
  next.focus();
  return true;
}

/**
 * Inline place search (input + "Use my location" + results).
 * @param {HTMLElement} container element to render into (its content is replaced)
 * @param {{ onPick?: (place: object) => void, autofocus?: boolean, allowGps?: boolean, signal?: AbortSignal,
 *           label?: string, suggestions?: boolean }} [options]
 * @returns {{ focus: () => void, destroy: () => void }}
 */
export function mountPlaceSearch(container, { onPick, autofocus = false, allowGps = true, signal, label = 'Search for a city or town', suggestions = true } = {}) {
  const uid = `ps-${++seq}`;
  const life = new AbortController();
  const on = { signal: life.signal };
  let results = [];
  let searchController = null;
  let lastQuery = '';

  setHTML(container, html`<div class="place-search">
    <div class="field">
      <label class="label" for="${uid}-input">${label}</label>
      <div class="input-group">
        <span class="input-group__icon">${icon('search', { size: 18 })}</span>
        <input id="${uid}-input" class="input place-search__input" type="search" inputmode="search" enterkeyhint="search"
          autocomplete="off" autocapitalize="words" spellcheck="false" placeholder="Type a place name"
          aria-controls="${uid}-results" ${autofocus ? 'autofocus' : ''}>
        <span class="input-group__end place-search__busy" hidden>${spinner()}</span>
      </div>
    </div>
    ${suggestions ? html`<div class="place-search__suggest cluster" data-role="suggest">
      <span class="help">Try:</span>
      ${SUGGESTIONS.map((name) => html`<button type="button" class="chip chip--sm" data-suggest="${name}">${name}</button>`)}
    </div>` : ''}
    <p class="place-search__status" id="${uid}-status" role="status"></p>
    <ul class="place-search__results option-list" id="${uid}-results" aria-label="Matching places" hidden></ul>
    ${allowGps ? html`<div class="place-search__or" aria-hidden="true"><span>or</span></div>
    <button type="button" class="btn btn--secondary btn--block place-search__gps" data-role="gps">
      ${icon('locate', { size: 18 })}<span data-role="gps-label">Use my current location</span>
    </button>` : ''}
    <p class="place-search__privacy help">${icon('lock', { size: 14 })}<span>Only the name you type (or your coordinates) is sent to find the forecast. Nothing else leaves this device.</span></p>
  </div>`);

  const input = container.querySelector('input');
  const list = container.querySelector('.place-search__results');
  const status = container.querySelector('.place-search__status');
  const busy = container.querySelector('.place-search__busy');
  const suggest = container.querySelector('[data-role="suggest"]');
  const gpsButton = container.querySelector('[data-role="gps"]');

  const setStatus = (text = '', tone = '') => {
    status.textContent = text;
    status.dataset.tone = tone;
  };

  const renderResults = () => {
    list.hidden = results.length === 0;
    setHTML(list, html`${results.map((place, i) => placeButton(place, i))}`);
  };

  const pick = (place) => {
    if (!place) return;
    try {
      onPick?.(place);
    } catch (err) {
      console.error('HeatWise: choosing a place failed', err);
    }
  };

  const runSearch = async (rawQuery) => {
    const query = String(rawQuery ?? '').trim();
    searchController?.abort();
    if (suggest) suggest.hidden = query.length > 0;
    if (query.length < 2) {
      results = [];
      lastQuery = '';
      renderResults();
      busy.hidden = true;
      setStatus(query.length === 1 ? 'Keep typing — at least 2 letters.' : '');
      return;
    }
    const controller = new AbortController();
    searchController = controller;
    busy.hidden = false;
    setStatus('Searching…');
    try {
      const found = await searchPlaces(query, { signal: controller.signal, count: 8 });
      if (controller.signal.aborted) return;
      results = Array.isArray(found) ? found.filter(Boolean) : [];
      lastQuery = query;
      renderResults();
      if (results.length) {
        setStatus(`${results.length} ${results.length === 1 ? 'place' : 'places'} found. Press the down arrow to choose.`);
      } else {
        setStatus(`No places found for “${query}”. Check the spelling, or try a nearby larger town.`, 'warn');
      }
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'AbortError') return;
      results = [];
      renderResults();
      setStatus(navigator.onLine === false
        ? "You're offline. Connect to the internet to search for places."
        : "Search isn't working right now. Please try again in a moment.", 'error');
    } finally {
      if (searchController === controller) busy.hidden = true;
    }
  };
  const debouncedSearch = debounce(runSearch, 300);

  input.addEventListener('input', () => debouncedSearch(input.value), on);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' && results.length) {
      event.preventDefault();
      list.querySelector('button')?.focus();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const query = input.value.trim();
      if (results.length && query === lastQuery) list.querySelector('button')?.focus();
      else {
        debouncedSearch.cancel();
        runSearch(query);
      }
    } else if (event.key === 'Escape' && input.value) {
      event.preventDefault();
      event.stopPropagation(); // first Esc clears the box; the next one closes a modal
      input.value = '';
      runSearch('');
    }
  }, on);

  list.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('button.place-option') : null;
    if (button) pick(results[Number(button.dataset.index)]);
  }, on);
  list.addEventListener('keydown', (event) => handleListKeys(event, list, input), on);

  suggest?.addEventListener('click', (event) => {
    const chip = event.target instanceof Element ? event.target.closest('[data-suggest]') : null;
    if (!chip) return;
    input.value = chip.dataset.suggest;
    input.focus();
    debouncedSearch.cancel();
    runSearch(input.value);
  }, on);

  gpsButton?.addEventListener('click', async () => {
    const labelEl = gpsButton.querySelector('[data-role="gps-label"]');
    const original = labelEl.textContent;
    gpsButton.disabled = true;
    gpsButton.setAttribute('aria-busy', 'true');
    labelEl.textContent = 'Finding your location…';
    setStatus('Finding your location…');
    try {
      const place = await locateMe();
      if (life.signal.aborted) return;
      setStatus(`Found ${placeLabel(place, { short: true })}.`);
      pick(place);
    } catch (err) {
      if (life.signal.aborted) return;
      setStatus(GPS_ERRORS[err?.code] ?? GPS_ERRORS.unavailable, 'error');
    } finally {
      if (gpsButton.isConnected) {
        gpsButton.disabled = false;
        gpsButton.removeAttribute('aria-busy');
        labelEl.textContent = original;
      }
    }
  }, on);

  const destroy = () => {
    debouncedSearch.cancel();
    searchController?.abort();
    life.abort();
  };
  signal?.addEventListener('abort', destroy, { once: true });
  if (autofocus && input.isConnected) input.focus();

  return { focus: () => input.focus(), destroy };
}

/**
 * Modal place picker.
 * @param {{ title?: string, onPick?: (place: object) => void, allowGps?: boolean,
 *           places?: object[], activePlaceId?: string|null }} [options] `places` lists saved places for quick switching
 * @returns {{ el: HTMLDialogElement, close: Function }}
 */
export function openPlacePicker({ title = 'Choose a location', onPick, allowGps = true, places = [], activePlaceId = null } = {}) {
  const life = new AbortController();
  const body = document.createElement('div');
  body.className = 'place-picker';
  let modal = null;

  const choose = (place) => {
    modal?.close('picked');
    onPick?.(place);
  };

  const saved = Array.isArray(places) ? places.filter(Boolean) : [];
  if (saved.length) {
    const section = document.createElement('section');
    section.className = 'place-picker__saved';
    const headingId = `pp-saved-${++seq}`;
    section.setAttribute('aria-labelledby', headingId);
    setHTML(section, html`<h3 class="place-picker__heading" id="${headingId}">Your places</h3>
      <ul class="option-list">${saved.map((place, i) => placeButton(place, i, { current: place.id === activePlaceId, kind: 'saved' }))}</ul>`);
    const list = section.querySelector('ul');
    list.addEventListener('click', (event) => {
      const button = event.target instanceof Element ? event.target.closest('button.place-option') : null;
      if (button) choose(saved[Number(button.dataset.index)]);
    }, { signal: life.signal });
    list.addEventListener('keydown', (event) => handleListKeys(event, list, null), { signal: life.signal });
    body.append(section);
  }

  const searchHost = document.createElement('div');
  searchHost.className = 'place-picker__search';
  body.append(searchHost);
  mountPlaceSearch(searchHost, {
    onPick: choose,
    autofocus: true,
    allowGps,
    signal: life.signal,
    label: saved.length ? 'Add another place' : 'Search for a city or town',
  });

  modal = openModal({ title, body, size: 'md', className: 'modal--sheet', onClose: () => life.abort() });
  return modal;
}
