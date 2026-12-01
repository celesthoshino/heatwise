/**
 * Small helpers shared by the views (Learn, Settings, Welcome, Today) and the printed heat plan.
 *
 * Every temperature goes through the user's formatter (`ctx.fmt`), so someone who chose °F never
 * sees °C. Thresholds keep one decimal in °C (26.7 °C is the NWS 80 °F line; rounding it to 27 °C
 * would make the 1.5 °C steps between levels look uneven) and use whole degrees in °F.
 */
import { html, icon } from '../ui.js';

/**
 * Who built HeatWise, shown in Settings → About (LICENSE and README.md credit the same name).
 */
export const AUTHOR_NAME = 'Brian';

const round1 = (x) => Math.round(x * 10) / 10;
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

/**
 * A temperature threshold in the user's units: '26.7°C', '24°C' or '80°F'.
 * @param {object} fmt formatter from ctx.fmt
 * @param {number} c degrees Celsius
 * @returns {string}
 */
export function preciseTemp(fmt, c) {
  if (!isNum(c)) return fmt.temp(null);
  if (fmt.units === 'imperial') return fmt.temp(c);
  return fmt.temp(c, { decimals: Number.isInteger(round1(c)) ? 0 : 1 });
}

/**
 * A temperature difference in the user's units: '1.5°C', '3°C' or '2.7°F'.
 * @param {object} fmt
 * @param {number} dc difference in °C
 * @returns {string}
 */
export function preciseDelta(fmt, dc) {
  if (!isNum(dc)) return fmt.tempDelta(null);
  const shown = fmt.units === 'imperial' ? dc * 1.8 : dc;
  return fmt.tempDelta(dc, { decimals: Number.isInteger(round1(shown)) ? 0 : 1 });
}

/**
 * The gap between two temperatures *as they are shown* (so 80°F vs 75°F reads "5°F", never "4.9°F").
 * @param {object} fmt
 * @param {number} higher °C
 * @param {number} lower °C
 * @returns {string} e.g. '2.7°C' or '5°F'
 */
export function shownDifference(fmt, higher, lower) {
  if (!isNum(higher) || !isNum(lower)) return fmt.tempDelta(null);
  if (fmt.units === 'imperial') return `${fmt.tempNumber(higher) - fmt.tempNumber(lower)}${fmt.tempUnit}`;
  const gap = round1(round1(higher) - round1(lower));
  return `${Number.isInteger(gap) ? gap : gap.toFixed(1)}${fmt.tempUnit}`;
}

/**
 * The href of a phone link: keeps digits and a leading '+' ('+44 999' → 'tel:+44999').
 * @param {string|number} number
 * @returns {string}
 */
export function telHref(number) {
  return `tel:${String(number ?? '').replace(/[^\d+]/g, '')}`;
}

/**
 * A link that opens in a new tab, with an icon and a hint for screen-reader users.
 * @param {string} href
 * @param {string} label
 * @param {{ className?: string }} [options]
 * @returns {import('../ui.js').SafeHTML}
 */
export function externalLink(href, label, { className = '' } = {}) {
  return html`<a class="${className}" href="${href}" target="_blank" rel="noopener noreferrer">${label}${icon('external-link', { size: 14, className: 'ext-icon' })}<span class="visually-hidden"> (opens in a new tab)</span></a>`;
}

/**
 * Join words for a sentence: 'a', 'a and b', 'a, b and c'.
 * @param {string[]} items
 * @returns {string}
 */
export function listSentence(items) {
  const list = items.filter(Boolean);
  if (list.length <= 1) return list[0] ?? '';
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/**
 * A table wider than the screen scrolls sideways inside its `.table-wrap`. While (and only while) a
 * wrapper actually scrolls, make it reachable by keyboard: tabindex 0, role region, named by the
 * table's caption (WCAG 2.1.1 / axe "scrollable-region-focusable").
 * @param {ParentNode} root
 * @param {AbortSignal} [signal] stops watching when aborted
 */
export function focusableScrollers(root, signal) {
  const wraps = [...root.querySelectorAll('.table-wrap')];
  const update = (wrap) => {
    if (wrap.scrollWidth > wrap.clientWidth + 1) {
      const caption = wrap.querySelector('caption')?.textContent?.trim() || 'Table';
      wrap.setAttribute('tabindex', '0');
      wrap.setAttribute('role', 'region');
      wrap.setAttribute('aria-label', `${caption} (scrolls sideways)`);
    } else if (wrap.hasAttribute('tabindex')) {
      wrap.removeAttribute('tabindex');
      wrap.removeAttribute('role');
      wrap.removeAttribute('aria-label');
    }
  };
  wraps.forEach(update);
  if (typeof ResizeObserver !== 'function' || !wraps.length) return;
  const observer = new ResizeObserver((entries) => entries.forEach((entry) => update(entry.target)));
  wraps.forEach((wrap) => observer.observe(wrap));
  signal?.addEventListener('abort', () => observer.disconnect(), { once: true });
}
