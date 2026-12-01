/**
 * The Welcome screen illustration: an hour-by-hour heat forecast card (bars coloured by risk level,
 * with the safest time and the time to avoid marked), a warm sun, and two floating "what to do"
 * chips. It tells the HeatWise story at a glance.
 *
 * Inline SVG, no images. Colours come from CSS variables (see css/views/onboarding.css), so it
 * follows the light and dark themes. It is decorative (aria-hidden): the text next to it says the
 * same thing in words.
 */
import { raw } from '../ui.js';
import { iconPaths } from '../icons.js';

/** Feels-like over a hot day, as bar heights (px) and the risk level each bar shows. */
const BARS = [
  { h: 20, level: 0 }, { h: 26, level: 0 }, { h: 32, level: 1 }, { h: 42, level: 1 },
  { h: 56, level: 2 }, { h: 70, level: 2 }, { h: 84, level: 3 }, { h: 92, level: 3 },
  { h: 86, level: 3 }, { h: 68, level: 2 }, { h: 50, level: 1 }, { h: 36, level: 1 },
];
const PEAK = 7; // index of the tallest bar (gets the "Avoid" tag)
const BAR_W = 16;
const BAR_GAP = 8;
const BAR_X0 = 112;
const BASELINE = 316;

const barX = (i) => BAR_X0 + i * (BAR_W + BAR_GAP);

/** A smooth line through the bar tops (Catmull-Rom spline converted to cubic Béziers). */
function trendPath() {
  const pts = BARS.map((b, i) => [barX(i) + BAR_W / 2, BASELINE - b.h - 8]);
  let d = `M${pts[0][0]} ${pts[0][1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0]} ${p2[1]}`;
  }
  return d;
}

/** A Lucide icon placed inside the illustration. */
function glyph(name, x, y, size, className) {
  return `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="${className}">${iconPaths(name)}</svg>`;
}

/** Small four-pointed sparkle. */
const sparkle = (x, y, s, cls) => `<path class="${cls}" d="M${x} ${y - s}C${x + s * 0.18} ${y - s * 0.18} ${x + s * 0.18} ${y - s * 0.18} ${x + s} ${y}C${x + s * 0.18} ${y + s * 0.18} ${x + s * 0.18} ${y + s * 0.18} ${x} ${y + s}C${x - s * 0.18} ${y + s * 0.18} ${x - s * 0.18} ${y + s * 0.18} ${x - s} ${y}C${x - s * 0.18} ${y - s * 0.18} ${x - s * 0.18} ${y - s * 0.18} ${x} ${y - s}Z"/>`;

let markup = null;

/**
 * The illustration as SafeHTML (built once; it has no dynamic content).
 * @returns {import('../ui.js').SafeHTML}
 */
export function welcomeIllustration() {
  if (markup) return raw(markup);
  const rays = Array.from({ length: 12 }, (_, i) => {
    const a = (i * Math.PI) / 6;
    const x1 = 388 + Math.cos(a) * 64;
    const y1 = 104 + Math.sin(a) * 64;
    const x2 = 388 + Math.cos(a) * 78;
    const y2 = 104 + Math.sin(a) * 78;
    return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
  }).join('');

  const bars = BARS.map((b, i) => `<rect class="onb-art__bar onb-art__bar--${b.level}" style="--i:${i}" x="${barX(i)}" y="${BASELINE - b.h}" width="${BAR_W}" height="${b.h}" rx="5"/>`).join('');
  const hours = [['6a', 0], ['12p', 6], ['6p', 11]]
    .map(([label, i]) => `<text class="onb-art__axis" x="${barX(i) + BAR_W / 2}" y="${BASELINE + 18}" text-anchor="middle">${label}</text>`).join('');

  markup = `<svg class="onb-art" viewBox="0 0 520 440" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="onb-sky" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" class="onb-art__sky-a"/>
      <stop offset="1" class="onb-art__sky-b"/>
    </linearGradient>
    <radialGradient id="onb-sun" cx=".38" cy=".34" r=".75">
      <stop offset="0" stop-color="#FFE08A"/>
      <stop offset=".55" stop-color="#FFC23D"/>
      <stop offset="1" stop-color="#F59100"/>
    </radialGradient>
    <filter id="onb-shadow" x="-25%" y="-25%" width="150%" height="160%">
      <feDropShadow dx="0" dy="12" stdDeviation="14" flood-color="#0B2A30" flood-opacity=".16"/>
    </filter>
    <filter id="onb-shadow-sm" x="-25%" y="-40%" width="150%" height="200%">
      <feDropShadow dx="0" dy="6" stdDeviation="8" flood-color="#0B2A30" flood-opacity=".14"/>
    </filter>
  </defs>

  <circle class="onb-art__backdrop" cx="262" cy="226" r="188" fill="url(#onb-sky)"/>
  <circle class="onb-art__ring" cx="262" cy="226" r="214"/>

  <g class="onb-art__sun">
    <circle cx="388" cy="104" r="86" class="onb-art__glow"/>
    <g class="onb-art__rays">${rays}</g>
    <circle cx="388" cy="104" r="50" fill="url(#onb-sun)"/>
  </g>
  ${sparkle(470, 196, 9, 'onb-art__sparkle')}
  ${sparkle(64, 248, 7, 'onb-art__sparkle onb-art__sparkle--cool')}
  ${sparkle(300, 36, 6, 'onb-art__sparkle')}

  <g class="onb-art__card" filter="url(#onb-shadow)">
    <rect x="92" y="128" width="320" height="220" rx="28" class="onb-art__card-bg"/>
  </g>
  <g class="onb-art__card-content">
    <rect x="114" y="148" width="30" height="30" rx="9" class="onb-art__logo"/>
    <circle cx="133" cy="160" r="6" fill="url(#onb-sun)"/>
    <path d="M121 163.5c0 6 4.2 9 8 10.4 3.8-1.4 8-4.4 8-10.4v-5.2c-3 0-5.6-1.2-8-3.2-2.4 2-5 3.2-8 3.2z" class="onb-art__logo-shield"/>
    <text x="154" y="160" class="onb-art__title">Today</text>
    <rect x="154" y="168" width="78" height="7" rx="3.5" class="onb-art__line"/>

    <g class="onb-art__badge">
      <rect x="298" y="146" width="92" height="32" rx="16"/>
      <circle cx="315" cy="162" r="11" class="onb-art__badge-dot"/>
      ${glyph('alert-triangle', 307, 154, 16, 'onb-art__badge-icon')}
      <text x="333" y="167.5" class="onb-art__badge-text">High</text>
    </g>

    <line x1="106" y1="${BASELINE + 2}" x2="398" y2="${BASELINE + 2}" class="onb-art__axis-line"/>
    <rect x="${barX(0) - 6}" y="244" width="${3 * BAR_W + 2 * BAR_GAP + 12}" height="${BASELINE - 244 + 6}" rx="12" class="onb-art__window"/>
    <g class="onb-art__window-tag">
      <rect x="${barX(0) - 6}" y="218" width="${3 * BAR_W + 2 * BAR_GAP + 12}" height="20" rx="10"/>
      <text x="${barX(0) - 6 + (3 * BAR_W + 2 * BAR_GAP + 12) / 2}" y="232" text-anchor="middle">Best time</text>
    </g>
    <g class="onb-art__bars">${bars}</g>
    <path d="${trendPath()}" class="onb-art__trend"/>
    <g class="onb-art__avoid-tag">
      <rect x="${barX(PEAK) + BAR_W / 2 - 30}" y="${BASELINE - BARS[PEAK].h - 34}" width="60" height="20" rx="10"/>
      <text x="${barX(PEAK) + BAR_W / 2}" y="${BASELINE - BARS[PEAK].h - 20}" text-anchor="middle">Avoid</text>
    </g>
    ${hours}
  </g>

  <g class="onb-art__chip onb-art__chip--a">
    <g filter="url(#onb-shadow-sm)"><rect x="22" y="72" width="196" height="52" rx="26" class="onb-art__chip-bg"/></g>
    <circle cx="49" cy="98" r="17" class="onb-art__chip-dot"/>
    ${glyph('walk', 39, 88, 20, 'onb-art__chip-icon')}
    <text x="74" y="103" class="onb-art__chip-text">Safest time to walk</text>
  </g>

  <g class="onb-art__chip onb-art__chip--b">
    <g filter="url(#onb-shadow-sm)"><rect x="292" y="356" width="206" height="52" rx="26" class="onb-art__chip-bg"/></g>
    <circle cx="319" cy="382" r="17" class="onb-art__chip-dot onb-art__chip-dot--warm"/>
    ${glyph('users', 309, 372, 20, 'onb-art__chip-icon onb-art__chip-icon--warm')}
    <text x="344" y="387" class="onb-art__chip-text">Check on Mum, 4 pm</text>
  </g>
</svg>`;
  return raw(markup);
}
