/**
 * HeatWise UI helpers: safe HTML templating, icons, risk badges, toasts, modals and small DOM utilities.
 *
 * Security rule for the whole app: never build HTML by string concatenation. Use the `html` tagged
 * template, which escapes every interpolated value unless it is already SafeHTML.
 *
 *   setHTML(el, html`<p>Hello ${name}</p>`);          // name is escaped
 *   html`<ul>${items.map((i) => html`<li>${i}</li>`)}</ul>`;   // arrays are flattened
 */
import { iconPaths } from './icons.js';
import { LEVELS } from './risk.js';

/* ------------------------------------------------------------------------------------------------
 * Safe HTML
 * ---------------------------------------------------------------------------------------------- */

const SAFE = Symbol.for('heatwise.safe-html');

/** A string of trusted markup. Created only by `html` and `raw`. */
class SafeHTML {
  constructor(value) {
    this.value = value;
    this[SAFE] = true;
  }

  toString() {
    return this.value;
  }
}

const isSafe = (value) => value instanceof SafeHTML || (value != null && value[SAFE] === true);

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/**
 * Escape a value for use in HTML text or a quoted attribute.
 * @param {unknown} value
 * @returns {string} escaped string ('' for null/undefined)
 */
export function esc(value) {
  if (value == null) return '';
  return String(value).replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
}

/**
 * Mark a string as trusted markup (it will not be escaped). Only use for markup you built yourself.
 * @param {string} htmlString
 * @returns {SafeHTML}
 */
export function raw(htmlString) {
  return new SafeHTML(htmlString == null ? '' : String(htmlString));
}

/** Convert one interpolated value into markup. */
function toMarkup(value) {
  if (value == null || value === false) return '';
  if (isSafe(value)) return String(value);
  if (Array.isArray(value)) return value.map(toMarkup).join('');
  return esc(value);
}

/**
 * Tagged template that escapes interpolated values and returns SafeHTML.
 * SafeHTML values are inserted as-is; arrays are flattened; null, undefined and false render nothing.
 * @param {TemplateStringsArray} strings
 * @param {...unknown} values
 * @returns {SafeHTML}
 */
export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i += 1) {
    out += toMarkup(values[i]) + strings[i + 1];
  }
  return new SafeHTML(out);
}

/**
 * Replace an element's content with SafeHTML.
 * @param {Element|null} el
 * @param {SafeHTML|string} safeHtml
 */
export function setHTML(el, safeHtml) {
  if (!el) return;
  el.innerHTML = safeHtml == null ? '' : String(safeHtml);
}

/* ------------------------------------------------------------------------------------------------
 * Icons & risk levels
 * ---------------------------------------------------------------------------------------------- */

/**
 * Inline SVG icon. Decorative (aria-hidden) unless a label is given.
 * @param {string} name icon name from js/icons.js (unknown names render a neutral circle)
 * @param {{ size?: number, label?: string|null, className?: string }} [options]
 * @returns {SafeHTML}
 */
export function icon(name, { size = 20, label = null, className = '' } = {}) {
  const px = Number(size) > 0 ? Number(size) : 20;
  const slug = String(name ?? '').replace(/[^a-z0-9-]/gi, '');
  const cls = ['icon', slug && `icon--${slug}`, className].filter(Boolean).join(' ');
  const a11y = label ? `role="img" aria-label="${esc(label)}"` : 'aria-hidden="true" focusable="false"';
  return raw(`<svg xmlns="http://www.w3.org/2000/svg" class="${esc(cls)}" width="${px}" height="${px}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${a11y}>${iconPaths(name)}</svg>`);
}

/** Fallback copy of the level table, used only if risk.js exports something unexpected. */
const FALLBACK_LEVELS = [
  { level: 0, key: 'low', label: 'Low' },
  { level: 1, key: 'caution', label: 'Caution' },
  { level: 2, key: 'high', label: 'High' },
  { level: 3, key: 'very-high', label: 'Very high' },
  { level: 4, key: 'extreme', label: 'Extreme' },
];
const LEVEL_TABLE = Array.isArray(LEVELS) && LEVELS.length === 5 ? LEVELS : FALLBACK_LEVELS;

/** Shape icon per level, so risk is never shown by colour alone. */
export const LEVEL_ICONS = Object.freeze(['check-circle', 'info', 'alert-triangle', 'flame', 'alert-octagon']);

/**
 * Clamp a risk level to 0..4, or null when it is not a number.
 * @param {unknown} level
 * @returns {number|null}
 */
export function normalizeLevel(level) {
  if (level === null || level === undefined || level === '') return null;
  const n = Number(level);
  if (!Number.isFinite(n)) return null;
  return Math.min(4, Math.max(0, Math.round(n)));
}

/**
 * Human label for a level: 'Low' | 'Caution' | 'High' | 'Very high' | 'Extreme' ('No data' if unknown).
 * @param {number|null} level
 * @returns {string}
 */
export function levelLabel(level) {
  const lvl = normalizeLevel(level);
  return lvl === null ? 'No data' : LEVEL_TABLE[lvl].label;
}

/**
 * Machine key for a level: 'low' | 'caution' | 'high' | 'very-high' | 'extreme' ('none' if unknown).
 * @param {number|null} level
 * @returns {string}
 */
export function levelKey(level) {
  const lvl = normalizeLevel(level);
  return lvl === null ? 'none' : LEVEL_TABLE[lvl].key;
}

/**
 * Shape icon name for a level.
 * @param {number|null} level
 * @returns {string}
 */
export function levelIcon(level) {
  const lvl = normalizeLevel(level);
  return lvl === null ? 'minus' : LEVEL_ICONS[lvl];
}

const BADGE_ICON_SIZE = { sm: 13, md: 15, lg: 20 };

/**
 * Risk badge: shape icon + text label, coloured by level (never colour-only).
 * @param {number|null} level 0..4
 * @param {{ size?: 'sm'|'md'|'lg', text?: string|null, suffix?: string|SafeHTML, driver?: 'heat'|'air'|'none'|null }} [options]
 * @returns {SafeHTML}
 */
export function riskBadge(level, { size = 'md', text = null, suffix = '', driver = null } = {}) {
  const sz = BADGE_ICON_SIZE[size] ? size : 'md';
  const lvl = normalizeLevel(level);
  const iconSize = BADGE_ICON_SIZE[sz];
  const levelClass = lvl === null ? 'risk-badge--none' : `risk-${lvl}`;
  const label = text ?? levelLabel(lvl);
  const airMark = driver === 'air'
    ? html`<span class="risk-badge__driver">${icon('air', { size: iconSize })}<span class="visually-hidden"> (air quality)</span></span>`
    : '';
  return html`<span class="risk-badge risk-badge--${sz} ${levelClass}" data-level="${lvl ?? ''}"><span class="risk-badge__icon">${icon(levelIcon(lvl), { size: iconSize })}</span><span class="risk-badge__text">${label}${suffix}</span>${airMark}</span>`;
}

/**
 * Five-segment meter showing a level (segments light up to the level, each in its own colour).
 * @param {number|null} level
 * @param {{ label?: string }} [options] context for the accessible name, e.g. 'Heat risk at 3 pm'
 * @returns {SafeHTML}
 */
export function riskMeter(level, { label = '' } = {}) {
  const lvl = normalizeLevel(level);
  const name = levelLabel(lvl);
  const aria = `${label ? `${label}: ` : ''}${name}${lvl === null ? '' : ` (level ${lvl + 1} of 5)`}`;
  const segments = [0, 1, 2, 3, 4].map((i) => {
    const on = lvl !== null && i <= lvl ? ' is-on' : '';
    const current = i === lvl ? ' is-current' : '';
    return html`<span class="risk-meter__seg risk-${i}${on}${current}"></span>`;
  });
  return html`<span class="risk-meter${lvl === null ? ' risk-meter--none' : ` risk-${lvl}`}" role="img" aria-label="${aria}">${segments}</span>`;
}

/* ------------------------------------------------------------------------------------------------
 * Small building blocks
 * ---------------------------------------------------------------------------------------------- */

/**
 * Friendly empty-state block.
 * @param {{ icon?: string, title?: string, body?: string|SafeHTML, action?: SafeHTML|string }} options
 * @returns {SafeHTML}
 */
export function emptyState({ icon: iconName = 'info', title = '', body = '', action = '' } = {}) {
  return html`<div class="empty-state">
    <div class="empty-state__icon">${icon(iconName, { size: 28 })}</div>
    ${title ? html`<h2 class="empty-state__title">${title}</h2>` : ''}
    ${body ? html`<p class="empty-state__body">${body}</p>` : ''}
    ${action ? html`<div class="empty-state__actions">${action}</div>` : ''}
  </div>`;
}

/**
 * Animated loading placeholder (announced as "Loading…" to screen readers).
 * @param {number} [lines=3]
 * @returns {SafeHTML}
 */
export function skeleton(lines = 3) {
  const count = Math.min(12, Math.max(1, Math.round(Number(lines) || 3)));
  const bars = Array.from({ length: count }, () => html`<span class="skeleton__line"></span>`);
  return html`<div class="skeleton" role="status"><span class="visually-hidden">Loading…</span>${bars}</div>`;
}

/**
 * Small inline spinner (decorative).
 * @returns {SafeHTML}
 */
export function spinner() {
  return raw('<span class="spinner" aria-hidden="true"></span>');
}

/**
 * Flag emoji for an ISO-3166 alpha-2 country code ('' when missing or invalid).
 * @param {string|null} countryCode
 * @returns {string}
 */
export function flagEmoji(countryCode) {
  const code = String(countryCode ?? '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return '';
  return String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

/* ------------------------------------------------------------------------------------------------
 * Announcements & toasts
 * ---------------------------------------------------------------------------------------------- */

let announceTimer = null;

/**
 * Politely announce a message to screen-reader users (re-announces identical text).
 * @param {string} text
 */
export function announce(text) {
  const el = document.getElementById('sr-announcer');
  if (!el) return;
  el.textContent = '';
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => {
    el.textContent = String(text ?? '');
  }, 60);
}

const TOAST_ICONS = { info: 'info', success: 'check-circle', warn: 'alert-triangle', warning: 'alert-triangle', error: 'alert-octagon' };
const MAX_TOASTS = 3;

/**
 * Show a short, dismissible message. Lives in the polite live region `#toast-root`.
 * @param {string|SafeHTML} message
 * @param {{ type?: 'info'|'success'|'warn'|'error', timeout?: number,
 *           action?: { label: string, onClick: () => void } }} [options] timeout ≤ 0 keeps it open
 * @returns {{ el: HTMLElement, close: () => void }}
 */
export function toast(message, { type = 'info', timeout = 4000, action = null } = {}) {
  let root = document.getElementById('toast-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'toast-root';
    root.className = 'toast-root';
    root.setAttribute('aria-live', 'polite');
    document.body.append(root);
  }
  const kind = TOAST_ICONS[type] ? type : 'info';
  const el = document.createElement('div');
  el.className = `toast toast--${kind}`;
  setHTML(el, html`<span class="toast__icon">${icon(TOAST_ICONS[kind], { size: 18 })}</span>
    <div class="toast__message">${message}</div>
    ${action ? html`<button type="button" class="toast__action">${action.label}</button>` : ''}
    <button type="button" class="toast__close" aria-label="Dismiss message">${icon('x', { size: 16 })}</button>`);

  let timer = null;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    el.classList.add('is-leaving');
    const done = () => el.remove();
    el.addEventListener('animationend', done, { once: true });
    setTimeout(done, 260); // fallback when animations are disabled
  };
  const arm = () => {
    clearTimeout(timer);
    if (timeout > 0 && Number.isFinite(timeout)) timer = setTimeout(close, timeout);
  };

  el.querySelector('.toast__close').addEventListener('click', close);
  el.querySelector('.toast__action')?.addEventListener('click', () => {
    close();
    try { action.onClick?.(); } catch (err) { console.error(err); }
  });
  // Pause the timer while the user is reading or interacting.
  el.addEventListener('pointerenter', () => clearTimeout(timer));
  el.addEventListener('pointerleave', arm);
  el.addEventListener('focusin', () => clearTimeout(timer));
  el.addEventListener('focusout', arm);

  root.append(el);
  const live = [...root.querySelectorAll('.toast:not(.is-leaving)')];
  live.slice(0, Math.max(0, live.length - MAX_TOASTS)).forEach((old) => old.remove());
  arm();
  return { el, close };
}

/* ------------------------------------------------------------------------------------------------
 * Modal dialogs
 * ---------------------------------------------------------------------------------------------- */

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), summary';
let modalSeq = 0;
let openModalCount = 0;

/** Visible, focusable descendants of an element (in DOM order). */
function focusableIn(root) {
  return [...root.querySelectorAll(FOCUSABLE)].filter((el) => !el.closest('[hidden], [inert]') && el.getClientRects().length > 0);
}

/**
 * Open an accessible modal dialog (native <dialog>: focus trap, Esc closes, focus returns to the opener).
 * @param {{ title?: string, body?: SafeHTML|string|Node, size?: 'sm'|'md'|'lg',
 *           actions?: Array<{ id: string, label: string, variant?: 'primary'|'secondary'|'ghost'|'danger', onClick?: (close: Function) => void }>,
 *           onClose?: (reason: string) => void, initialFocus?: string, role?: 'dialog'|'alertdialog', className?: string }} [options]
 * @returns {{ el: HTMLDialogElement, body: HTMLElement, close: (reason?: string) => void }}
 */
export function openModal({ title = '', body = '', actions = [], size = 'md', onClose, initialFocus = '', role = 'dialog', className = '' } = {}) {
  const host = document.getElementById('modal-root') ?? document.body;
  const id = `modal-${++modalSeq}`;
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const sz = ['sm', 'md', 'lg'].includes(size) ? size : 'md';

  const dialog = document.createElement('dialog');
  dialog.className = ['modal', `modal--${sz}`, className].filter(Boolean).join(' ');
  dialog.setAttribute('role', role === 'alertdialog' ? 'alertdialog' : 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', `${id}-title`);
  setHTML(dialog, html`<div class="modal__panel">
    <header class="modal__header">
      <h2 class="modal__title" id="${id}-title">${title}</h2>
      <button type="button" class="btn btn--icon btn--ghost modal__close" data-modal-close aria-label="Close">${icon('x')}</button>
    </header>
    <div class="modal__body" id="${id}-body"></div>
    ${actions.length ? html`<footer class="modal__footer">${actions.map((a) => html`<button type="button" class="btn btn--${a.variant || 'secondary'}" data-modal-action="${a.id}">${a.label}</button>`)}</footer>` : ''}
  </div>`);

  const bodyEl = dialog.querySelector('.modal__body');
  if (typeof Node !== 'undefined' && body instanceof Node) bodyEl.append(body);
  else if (isSafe(body)) setHTML(bodyEl, body);
  else if (body) setHTML(bodyEl, html`<p>${body}</p>`);

  let closed = false;
  const close = (reason = 'close') => {
    if (closed) return;
    closed = true;
    if (dialog.open) dialog.close();
    dialog.remove();
    openModalCount = Math.max(0, openModalCount - 1);
    if (openModalCount === 0) document.documentElement.classList.remove('modal-open');
    // Return focus to whatever opened the dialog (or the main region if it has gone).
    const target = opener && opener.isConnected ? opener : document.getElementById('main');
    target?.focus({ preventScroll: true });
    try { onClose?.(reason); } catch (err) { console.error(err); }
  };

  // Esc: run our own close so callbacks and focus restoration always happen.
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close('cancel');
  });
  dialog.addEventListener('close', () => close('close'));

  // Backdrop click closes, but only when the press both started and ended on the backdrop.
  let downOnBackdrop = false;
  dialog.addEventListener('pointerdown', (event) => { downOnBackdrop = event.target === dialog; });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog && downOnBackdrop) {
      close('backdrop');
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[data-modal-close]')) {
      close('close');
      return;
    }
    const actionEl = target?.closest('[data-modal-action]');
    if (!actionEl || !dialog.contains(actionEl)) return;
    const action = actions.find((a) => String(a.id) === actionEl.dataset.modalAction);
    if (action?.onClick) action.onClick(close);
    else close(String(action?.id ?? 'action'));
  });

  // Keep Tab inside the dialog.
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const items = focusableIn(dialog);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  host.append(dialog);
  dialog.showModal();
  openModalCount += 1;
  document.documentElement.classList.add('modal-open');

  const preferred = (initialFocus && dialog.querySelector(initialFocus))
    || bodyEl.querySelector('[autofocus]')
    || focusableIn(bodyEl)[0]
    || dialog.querySelector('.modal__footer .btn')
    || dialog.querySelector('.modal__close');
  preferred?.focus();

  return { el: dialog, body: bodyEl, close };
}

/**
 * Ask the user to confirm something.
 * @param {{ title: string, message: string|SafeHTML, confirmLabel?: string, cancelLabel?: string, danger?: boolean }} options
 * @returns {Promise<boolean>} true when confirmed
 */
export function confirmDialog({ title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false } = {}) {
  return new Promise((resolve) => {
    let confirmed = false;
    const modal = openModal({
      title,
      size: 'sm',
      role: 'alertdialog',
      body: html`<p class="modal__message">${message}</p>`,
      actions: [
        { id: 'cancel', label: cancelLabel, variant: 'ghost' },
        {
          id: 'confirm',
          label: confirmLabel,
          variant: danger ? 'danger' : 'primary',
          onClick: (close) => {
            confirmed = true;
            close('confirm');
          },
        },
      ],
      // Destructive actions start on "Cancel" so a stray Enter is harmless.
      initialFocus: danger ? '[data-modal-action="cancel"]' : '[data-modal-action="confirm"]',
      onClose: () => resolve(confirmed),
    });
    modal.el.setAttribute('aria-describedby', modal.body.id);
  });
}

/* ------------------------------------------------------------------------------------------------
 * Events & utilities
 * ---------------------------------------------------------------------------------------------- */

/**
 * Event delegation: call handler(event, matchedEl) when an event inside root matches selector.
 * @param {Element|Document} root
 * @param {string} type event type, e.g. 'click' (use focusin/focusout for focus events)
 * @param {string} selector CSS selector to match against the event target's ancestors
 * @param {(event: Event, matched: Element) => void} handler
 * @param {{ signal?: AbortSignal }} [options] listener is removed when the signal aborts
 * @returns {() => void} function that removes the listener
 */
export function delegate(root, type, selector, handler, { signal } = {}) {
  if (!root) return () => {};
  const listener = (event) => {
    const start = event.target instanceof Element ? event.target : event.target?.parentElement;
    const match = start?.closest(selector);
    if (match && (root === document || root.contains(match))) handler(event, match);
  };
  root.addEventListener(type, listener, signal ? { signal } : undefined);
  return () => root.removeEventListener(type, listener);
}

/**
 * Debounce a function. The returned function has `.cancel()` and `.flush()`.
 * @template {(...args: any[]) => void} F
 * @param {F} fn
 * @param {number} ms
 * @returns {F & { cancel: () => void, flush: () => void }}
 */
export function debounce(fn, ms) {
  let timer = null;
  let lastArgs = [];
  let lastThis = null;
  const run = () => {
    timer = null;
    fn.apply(lastThis, lastArgs);
  };
  function debounced(...args) {
    lastArgs = args;
    lastThis = this;
    clearTimeout(timer);
    timer = setTimeout(run, ms);
  }
  debounced.cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  debounced.flush = () => {
    if (timer) {
      clearTimeout(timer);
      run();
    }
  };
  return debounced;
}

/** Where temporary helper elements go: inside an open modal (the rest of the page is inert). */
const helperHost = () => document.querySelector('dialog[open]') ?? document.body;

/**
 * Copy text to the clipboard.
 * @param {string} text
 * @returns {Promise<boolean>} true on success
 */
export async function copyText(text) {
  const value = String(text ?? '');
  try {
    if (navigator.clipboard?.writeText && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Permission denied or unsupported: fall back to a hidden textarea below.
  }
  const active = document.activeElement;
  try {
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.className = 'visually-hidden';
    helperHost().append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (active instanceof HTMLElement) active.focus({ preventScroll: true });
    return ok;
  } catch {
    return false;
  }
}

/**
 * Share text with the system share sheet, falling back to copying it.
 * @param {{ title?: string, text?: string, url?: string }} data
 * @returns {Promise<'shared'|'copied'|'failed'|'cancelled'>} 'cancelled' when the user closed the share sheet
 */
export async function shareText({ title = '', text = '', url = '' } = {}) {
  const data = {};
  if (title) data.title = title;
  if (text) data.text = text;
  if (url) data.url = url;
  if (typeof navigator.share === 'function') {
    try {
      if (!navigator.canShare || navigator.canShare(data)) {
        await navigator.share(data);
        return 'shared';
      }
    } catch (err) {
      if (err?.name === 'AbortError') return 'cancelled';
      // Any other failure: fall through to copying.
    }
  }
  const ok = await copyText([text, url].filter(Boolean).join('\n'));
  return ok ? 'copied' : 'failed';
}

/**
 * Save content as a file download.
 * @param {string} filename
 * @param {string|Blob} content
 * @param {string} [mime='text/plain']
 * @returns {boolean}
 */
export function downloadFile(filename, content, mime = 'text/plain') {
  try {
    const blob = content instanceof Blob ? content : new Blob([String(content ?? '')], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    link.hidden = true;
    helperHost().append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return true;
  } catch (err) {
    console.warn('HeatWise: download failed', err);
    return false;
  }
}
