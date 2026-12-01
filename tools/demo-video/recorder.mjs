/**
 * recorder.mjs - record polished, captioned product-demo videos of a web app with headless Microsoft Edge.
 *
 * Vendored copy for HeatWise (used by tools/demo-video/record.mjs). `playwright-core` resolves from the
 * project's node_modules (`npm install`); Microsoft Edge and ffmpeg/ffprobe must be installed.
 *
 *   import { createRecorder, concatVideos, probeVideo } from './recorder.mjs';
 *
 *   const rec = await createRecorder({ outDir: './out' });          // launches Edge (1280x720 @1.5x => 1920x1080)
 *   await rec.page.goto('http://localhost:5173/');                   // set the stage BEFORE start()
 *   await rec.start();                                               // t = 0 of the video
 *   await rec.titleCard({ kicker: 'Hackathon 2026', title: 'HeatWise', subtitle: 'Plan your day around heat', duration: 3500 });
 *   rec.caption('Pick a city to get a **heat-safe plan**', { duration: 3500, wait: false });
 *   await rec.type('#city', 'Phoenix, AZ');
 *   await rec.click('text=Plan my day');
 *   await rec.highlight('.risk-card', { label: 'Heat risk', duration: 2200 });
 *   await rec.scrollTo('#hourly', { duration: 1400 });
 *   const result = await rec.finish({ mp4Path: './out/demo.mp4' });  // -> { duration, frames, mp4Path, srtPath, posterPath, ... }
 *
 * Recorder API (all async unless noted; `target` = selector string | Locator | ElementHandle | {x,y}):
 *   start({ warmup })                       begin capture (t = 0); overlays are pre-rendered off the record first
 *   titleCard({ kicker, title, subtitle, footer, duration, theme:'brand'|'dark', align, fadeIn, fadeOut, wait, opening, titleSize, decor, zoom })
 *   hideTitleCard()
 *   caption(text, { duration:'auto'|ms|0, position:'bottom'|'top', wait, html })   hideCaption()
 *   moveTo(target, { duration, position, scroll }) / hover(target, { dwell }) / click(target, { pause, after, button, clickCount })
 *   type(target, text, { delay, jitter, clear }) / press(key)
 *   showCursor(at?) / hideCursor()
 *   highlight(target | {x,y,width,height}, { duration, label, padding, color, spotlight, pulse, wait })   clearHighlights()
 *   scrollTo(target | y | {y} | {by}, { duration, block:'center'|'start'|'end'|'nearest', offset, container })   scrollBy(dy)
 *   wait(ms)   pause() / resume() (cut a stretch out)   mark(name) / markPoster() (sync)   elapsed() (sync, seconds)
 *   finish({ mp4Path, srtPath, posterPath, posterTime, keepFrames, crf, preset, tune, close, titlesInSrt })   close()
 *   page / context / browser / cdp         the live Playwright objects
 *
 * Capture: CDP Page.startScreencast (JPEG). Chrome only emits a frame when something repaints, so every
 * frame is held until the next one arrives (sample-and-hold) and the last frame lasts until finish().
 * Frames are decimated on arrival onto the constant-fps output grid, so only frames that will actually be
 * shown are written to disk; an ffconcat list with per-frame `duration` is then encoded by ffmpeg/libx264.
 *
 * Overlays live in a shadow-DOM host in the browser top layer (pointer-events:none, max z-index), are
 * injected into every document (addInitScript) and restored after full navigations from a CDP boot script.
 * All overlay motion uses the Web Animations API plus a requestAnimationFrame/performance.now captured
 * before page scripts run, so page.clock (fake timers) in the app does not affect it.
 */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

export const DEFAULT_BRAND = Object.freeze({
  primary: '#0B6E79',
  accent: '#F08C00',
  font: 'Segoe UI, system-ui, sans-serif',
});

const OVERLAY_VERSION = 3;
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms || 0)));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const now = () => performance.now();
const even = (n) => (n % 2 ? n + 1 : n);

/* ------------------------------------------------------------------------------------------------ */
/* small helpers                                                                                      */
/* ------------------------------------------------------------------------------------------------ */

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
/** Tiny markup: **emphasis** and newlines. */
function richText(s) {
  return escapeHtml(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\r?\n/g, '<br>');
}
function plainText(s) {
  return String(s ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/\*\*(.+?)\*\*/g, '$1').trim();
}
function parseHex(c) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(c).trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.split('').map((x) => x + x).join('');
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function luminance(rgb) {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
}
/** Best text colour (white or near-black) on top of `bg`. */
function inkFor(bg) {
  const rgb = parseHex(bg);
  if (!rgb) return '#ffffff';
  const L = luminance(rgb);
  return 1.05 / (L + 0.05) >= (L + 0.05) / 0.057 ? '#ffffff' : '#141414';
}
function srtTime(ms) {
  ms = Math.max(0, Math.round(ms));
  const p = (n, w) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000), 2)}:${p(Math.floor(ms / 60000) % 60, 2)}:${p(Math.floor(ms / 1000) % 60, 2)},${p(ms % 1000, 3)}`;
}
function parseSrtTime(s) {
  const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(s);
  return m ? ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * 1000 + +m[4].padEnd(3, '0').slice(0, 3) : 0;
}
function buildSrt(cues) {
  return cues.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join('\n');
}
function isLocator(t) {
  return !!t && typeof t === 'object' && typeof t.elementHandle === 'function' && typeof t.first === 'function';
}
function isElementHandle(t) {
  return !!t && typeof t === 'object' && typeof t.asElement === 'function' && typeof t.boundingBox === 'function';
}
function isPoint(t) {
  return !!t && typeof t === 'object' && !isLocator(t) && !isElementHandle(t) && Number.isFinite(t.x) && Number.isFinite(t.y);
}
function isNavigationError(e) {
  return /Execution context was destroyed|Cannot find context|navigat|Target closed|frame was detached|Frame has been detached/i.test(String(e && e.message));
}

/** Run a process, resolve with { stdout, stderr }; reject with stderr tail on non-zero exit. */
function run(cmd, args, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, windowsHide: true });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; if (err.length > 2e6) err = err.slice(-1e6); });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve({ stdout: out, stderr: err })
      : reject(new Error(`${cmd} exited with code ${code}\n${err.slice(-3000)}`))));
  });
}

/* ------------------------------------------------------------------------------------------------ */
/* overlay stylesheet (generated in Node; sizes scale with viewport width relative to 1280)           */
/* ------------------------------------------------------------------------------------------------ */

const CURSOR_BOX = 24; // svg viewBox size
const CURSOR_TIP = { x: 3.4, y: 2.4 }; // hotspot inside the viewBox
const CURSOR_SVG = `<svg viewBox="0 0 ${CURSOR_BOX} ${CURSOR_BOX}" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">`
  + '<path d="M3.4 2.4 L3.4 19.9 L7.75 15.95 L10.65 22.35 L13.85 20.95 L11.0 14.6 L16.9 14.6 Z" '
  + 'fill="#ffffff" stroke="#16191c" stroke-width="1.45" stroke-linejoin="round" stroke-linecap="round"/></svg>';

function buildCss({ scale: s, brand }) {
  const px = (n) => `${+(n * s).toFixed(3)}px`;
  const cursorSize = 30 * s;
  const k = cursorSize / CURSOR_BOX;
  const display = brand.displayFont;
  const text = brand.textFont;
  return `
:host { all: initial; }
*, *::before, *::after { box-sizing: border-box; }
.root { position: fixed; inset: 0; overflow: hidden; pointer-events: none; color: #fff; font-family: ${text};
  -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility; font-kerning: normal; line-height: 1.3;
  --primary: ${brand.primary}; --accent: ${brand.accent}; --accent-ink: ${brand.accentInk}; --primary-ink: ${brand.primaryInk};
  --accent-hi: color-mix(in srgb, var(--accent) 82%, #fff); }
.layer { position: absolute; inset: 0; }

/* ---------- captions (lower third) ---------- */
.cap-wrap { position: absolute; left: 0; right: 0; display: grid; justify-items: center; }
.cap-wrap.bottom { bottom: ${px(46)}; align-items: end; }
.cap-wrap.top { top: ${px(40)}; align-items: start; }
.cap { grid-area: 1 / 1; display: flex; align-items: stretch; gap: ${px(16)}; max-width: 80vw;
  padding: ${px(15)} ${px(30)} ${px(17)} ${px(20)}; border-radius: ${px(18)};
  background: rgba(13, 19, 23, .80); backdrop-filter: blur(${px(14)}) saturate(1.35);
  box-shadow: 0 ${px(14)} ${px(40)} rgba(0,0,0,.30), 0 ${px(2)} ${px(8)} rgba(0,0,0,.20), inset 0 0 0 1px rgba(255,255,255,.10);
  color: #fff; font: 600 ${px(30)}/1.3 ${display}; letter-spacing: -.004em; text-wrap: balance; text-align: left; }
.cap::before { content: ''; flex: 0 0 auto; width: ${px(5)}; margin: ${px(4)} 0 ${px(2)}; border-radius: ${px(3)}; background: var(--accent); }
.cap-text { display: block; min-width: 0; }
.cap strong, .cap b { color: var(--accent-hi); font-weight: 700; }

/* ---------- highlight ---------- */
.hl { position: absolute; left: 0; top: 0; --r: 12px; }
.hl-dim { position: absolute; inset: 0; border-radius: var(--r); box-shadow: 0 0 0 200vmax rgba(4, 14, 18, .40); }
.hl-box { position: absolute; inset: 0; border-radius: var(--r); }
.hl-glow { position: absolute; inset: ${px(-1)}; border-radius: var(--r);
  box-shadow: 0 0 0 ${px(5)} color-mix(in srgb, var(--hl) 26%, transparent), 0 0 ${px(30)} ${px(6)} color-mix(in srgb, var(--hl) 48%, transparent); }
.hl-ring { position: absolute; inset: 0; border-radius: var(--r); border: ${px(3)} solid var(--hl);
  box-shadow: inset 0 0 0 1px rgba(255,255,255,.35); }
.hl-label { position: absolute; left: ${px(-3)}; bottom: calc(100% + ${px(10)}); padding: ${px(6)} ${px(12)} ${px(7)};
  border-radius: ${px(9)}; background: var(--hl); color: var(--hl-ink); white-space: nowrap;
  font: 700 ${px(16)}/1.15 ${text}; letter-spacing: .01em; box-shadow: 0 ${px(8)} ${px(20)} rgba(0,0,0,.22); }
.hl-label.below { bottom: auto; top: calc(100% + ${px(10)}); }

/* ---------- click ripple ---------- */
.ripple { position: absolute; left: 0; top: 0; width: ${px(76)}; height: ${px(76)}; margin: ${px(-38)} 0 0 ${px(-38)};
  border-radius: 50%; border: ${px(3.5)} solid var(--accent); background: color-mix(in srgb, var(--accent) 22%, transparent);
  box-shadow: inset 0 0 0 1px rgba(255,255,255,.55), 0 0 0 1px rgba(255,255,255,.35), 0 0 ${px(14)} color-mix(in srgb, var(--accent) 45%, transparent); }
.ripple.dot { width: ${px(26)}; height: ${px(26)}; margin: ${px(-13)} 0 0 ${px(-13)}; border: 0; box-shadow: none;
  background: color-mix(in srgb, var(--accent) 62%, transparent); }

/* ---------- cursor ---------- */
.cursor { position: absolute; left: 0; top: 0; width: 0; height: 0; opacity: 0; }
.cursor svg { position: absolute; left: ${(-CURSOR_TIP.x * k).toFixed(3)}px; top: ${(-CURSOR_TIP.y * k).toFixed(3)}px;
  width: ${cursorSize.toFixed(3)}px; height: ${cursorSize.toFixed(3)}px; overflow: visible;
  transform-origin: ${(CURSOR_TIP.x * k).toFixed(3)}px ${(CURSOR_TIP.y * k).toFixed(3)}px;
  filter: drop-shadow(0 ${px(1.5)} ${px(1.5)} rgba(0,0,0,.30)) drop-shadow(0 ${px(4)} ${px(7)} rgba(0,0,0,.20)); }

/* ---------- title card ---------- */
.card { position: absolute; inset: 0; display: grid; place-items: center; overflow: hidden; color: #fff; }
.card-bg { position: absolute; inset: 0; }
.card.brand .card-bg { background:
  radial-gradient(62% 78% at 86% 4%, rgba(255,255,255,.20) 0%, rgba(255,255,255,.07) 38%, rgba(255,255,255,0) 66%),
  radial-gradient(75% 85% at 4% 104%, rgba(0,10,14,.34) 0%, rgba(0,10,14,0) 62%),
  linear-gradient(150deg, color-mix(in srgb, var(--primary) 86%, #fff) 0%, var(--primary) 42%, color-mix(in srgb, var(--primary) 58%, #00151a) 100%); }
.card.dark .card-bg { background:
  radial-gradient(62% 78% at 86% 4%, color-mix(in srgb, var(--primary) 72%, transparent) 0%, transparent 64%),
  radial-gradient(50% 60% at 6% 100%, color-mix(in srgb, var(--primary) 22%, transparent) 0%, transparent 62%),
  linear-gradient(160deg, #0f1b1f 0%, #080e11 100%); }
.card-deco { position: absolute; left: 0; top: 0; width: 100%; height: 100%; }
.card-deco circle { fill: none; stroke: #fff; }
.card.dark .card-deco { opacity: .7; }
.card-inner { position: relative; display: flex; flex-direction: column; align-items: center; text-align: center;
  max-width: ${px(1180)}; padding: 0 ${px(64)}; }
.card.left { place-items: center start; }
.card.left .card-inner { align-items: flex-start; text-align: left; margin-left: ${px(112)}; padding: 0; }
.kicker { display: inline-flex; align-items: center; gap: ${px(10)}; margin-bottom: ${px(28)}; padding: ${px(8)} ${px(17)} ${px(9)} ${px(14)};
  border-radius: 999px; background: rgba(255,255,255,.12); box-shadow: inset 0 0 0 1px rgba(255,255,255,.22);
  font: 700 ${px(15)}/1 ${text}; letter-spacing: .16em; text-transform: uppercase; color: #fff; }
.card.dark .kicker { color: var(--accent-hi); }
.kicker .dot { width: ${px(8)}; height: ${px(8)}; border-radius: 50%; background: var(--accent);
  box-shadow: 0 0 0 ${px(4)} color-mix(in srgb, var(--accent) 30%, transparent); }
.title { margin: 0; font: 700 ${px(84)}/1.05 ${display}; letter-spacing: -.028em; text-wrap: balance;
  text-shadow: 0 ${px(2)} ${px(30)} rgba(0,0,0,.16); }
.title.xl { font-size: ${px(100)}; letter-spacing: -.032em; }
.title.md { font-size: ${px(70)}; }
.title.sm { font-size: ${px(58)}; letter-spacing: -.02em; }
.title strong { color: var(--accent-hi); font-weight: inherit; }
.bar { width: ${px(76)}; height: ${px(5)}; border-radius: ${px(3)}; background: var(--accent); margin: ${px(28)} 0 ${px(24)}; }
.subtitle { margin: 0; max-width: ${px(900)}; font: 400 ${px(29)}/1.38 ${text}; color: rgba(255,255,255,.88); text-wrap: balance; }
.subtitle strong { color: #fff; font-weight: 600; }
.footer { position: absolute; left: 0; right: 0; bottom: ${px(38)}; text-align: center; font: 600 ${px(15)}/1 ${text};
  letter-spacing: .14em; text-transform: uppercase; color: rgba(255,255,255,.66); }
.card.left .footer { left: ${px(112)}; text-align: left; }

/* invisible 1px element animated to force a fresh compositor frame (screencast only sends on repaint) */
.nudge { position: absolute; right: 0; bottom: 0; width: 1px; height: 1px; background: #000; opacity: .012; }
`;
}

/* ------------------------------------------------------------------------------------------------ */
/* in-page overlay runtime (serialized by Playwright - must be self-contained, uses only `cfg`)      */
/* ------------------------------------------------------------------------------------------------ */

function overlayInit(cfg) {
  if (window.top !== window) return; // top frame only
  if (window.__demo && window.__demo.v === cfg.v) return;
  // Capture native timing primitives before any page script (or page.clock) can patch them.
  const nativeRAF = window.requestAnimationFrame.bind(window);
  const nativeNow = performance.now.bind(performance);
  const EASE_OUT = 'cubic-bezier(.2,.8,.2,1)';
  const EASE_IN = 'cubic-bezier(.4,0,1,1)';
  const EASE_INOUT = 'cubic-bezier(.45,0,.2,1)';
  const L = {};
  let host = null;
  let root = null;
  const cur = { x: cfg.cursorStart.x, y: cfg.cursorStart.y, visible: false, anim: null };
  const hls = new Map();

  const mk = (tag, cls, parent, html) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    if (parent) parent.appendChild(e);
    return e;
  };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const done = (a) => a.finished.then(() => true, () => false);
  function freeze(el) {
    for (const a of el.getAnimations()) {
      try { a.commitStyles(); } catch (e) { /* not rendered */ }
      a.cancel();
    }
  }

  function ensure() {
    if (host && host.isConnected && root) { raise(); return true; }
    const de = document.documentElement;
    if (!de) return false;
    host = document.createElement('demo-recorder-overlay');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'all: initial !important; position: fixed !important; inset: 0 !important; width: 100vw !important;'
      + ' height: 100vh !important; max-width: none !important; max-height: none !important; margin: 0 !important;'
      + ' padding: 0 !important; border: 0 !important; background: transparent !important; overflow: visible !important;'
      + ' z-index: 2147483647 !important; pointer-events: none !important; display: block !important; contain: strict !important;'
      + ' color-scheme: normal !important; opacity: 1 !important; visibility: visible !important; transform: none !important;';
    root = host.attachShadow({ mode: 'open' });
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(cfg.css);
      root.adoptedStyleSheets = [sheet];
    } catch (e) {
      mk('style', null, root).textContent = cfg.css;
    }
    const top = mk('div', 'root', root);
    L.hl = mk('div', 'layer', top);
    L.capBottom = mk('div', 'cap-wrap bottom', top);
    L.capTop = mk('div', 'cap-wrap top', top);
    L.ripples = mk('div', 'layer', top);
    L.cursor = mk('div', 'cursor', top, cfg.cursorSvg);
    L.cursorSvg = L.cursor.firstElementChild;
    L.title = mk('div', 'layer', top);
    L.nudge = mk('div', 'nudge', top);
    de.appendChild(host);
    try { host.setAttribute('popover', 'manual'); host.showPopover(); } catch (e) { /* top layer unavailable: z-index fallback */ }
    hls.clear();
    cur.anim = null;
    applyCursor();
    return true;
  }
  // Keep the overlay above anything the app puts in the top layer (modal dialogs, popovers).
  function raise() {
    try {
      if (!host.matches(':popover-open')) { host.showPopover(); return; }
      for (const o of document.querySelectorAll('dialog[open], [popover]')) {
        if (o !== host && (o.matches(':modal') || o.matches(':popover-open'))) { host.hidePopover(); host.showPopover(); return; }
      }
    } catch (e) { /* ignore */ }
  }
  function whenReady(fn) {
    if (document.body) { fn(); return; }
    let fired = false;
    const go = () => { if (!fired && document.body) { fired = true; mo.disconnect(); fn(); } };
    const mo = new MutationObserver(go);
    mo.observe(document, { childList: true, subtree: true });
    document.addEventListener('DOMContentLoaded', go, { once: true });
  }
  /** Run a tiny invisible animation so the compositor emits fresh frames (captures final states). */
  function nudge(ms) {
    if (!ensure()) return false;
    L.nudge.animate([{ opacity: 0.012 }, { opacity: 0.02 }], { duration: ms || 180 });
    return true;
  }

  /* ---------- state restore after navigation ---------- */
  function boot(state) {
    window.__demoBoot = state;
    whenReady(() => sync(state));
  }
  function sync(s) {
    if (!ensure() || !s) return false;
    if (s.cursor) {
      if (cur.anim) { cur.anim.cancel(); cur.anim = null; }
      cur.x = s.cursor.x; cur.y = s.cursor.y; cur.visible = !!s.cursor.visible;
      applyCursor();
    }
    const caps = [...root.querySelectorAll('.cap:not(.leaving)')];
    if (s.caption) {
      if (!caps.some((c) => c.dataset.id === String(s.caption.id))) captionShow(s.caption.id, s.caption.html, s.caption.position, true);
    } else caps.forEach((c) => c.remove());
    if (s.title) {
      if (L.title.dataset.key !== String(s.title.key) || !L.title.firstElementChild) titleShow(s.title, true);
    } else { L.title.replaceChildren(); L.title.dataset.key = ''; }
    return true;
  }

  /* ---------- cursor ---------- */
  function applyCursor() {
    L.cursor.style.transform = `translate(${cur.x}px, ${cur.y}px)`;
    L.cursor.style.opacity = cur.visible ? '1' : '0';
  }
  function cursorPos() {
    if (cur.anim && cur.anim.playState === 'running') {
      const m = new DOMMatrixReadOnly(getComputedStyle(L.cursor).transform);
      return { x: m.m41, y: m.m42 };
    }
    return { x: cur.x, y: cur.y };
  }
  function cursorShow(p, ms) {
    ensure();
    if (p) { cur.x = p.x; cur.y = p.y; }
    L.cursor.style.transform = `translate(${cur.x}px, ${cur.y}px)`;
    if (cur.visible) return Promise.resolve(true);
    cur.visible = true;
    L.cursor.style.opacity = '1';
    const a = L.cursor.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms == null ? 260 : ms, easing: EASE_OUT });
    return done(a).then(() => nudge());
  }
  function cursorHide(ms) {
    ensure();
    if (!cur.visible) return Promise.resolve(true);
    cur.visible = false;
    L.cursor.style.opacity = '0';
    const a = L.cursor.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms == null ? 260 : ms, easing: EASE_IN });
    return done(a).then(() => nudge());
  }
  function cursorMove(to, duration) {
    ensure();
    const from = cursorPos();
    if (cur.anim) { cur.anim.cancel(); cur.anim = null; }
    cur.x = to.x; cur.y = to.y;
    L.cursor.style.transform = `translate(${to.x}px, ${to.y}px)`;
    let fade = null;
    if (!cur.visible) {
      cur.visible = true;
      L.cursor.style.opacity = '1';
      fade = L.cursor.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: EASE_OUT });
    }
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.5 || !(duration > 0)) return (fade ? done(fade) : Promise.resolve(true)).then(() => nudge());
    // gentle arc (people rarely move a mouse in a perfectly straight line)
    const bend = Math.min(dist * 0.08, 48) * (dx >= 0 ? -1 : 1);
    const cx = (from.x + to.x) / 2 + (-dy / dist) * bend;
    const cy = (from.y + to.y) / 2 + (dx / dist) * bend;
    const kf = [];
    const N = 40;
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const u = 1 - t;
      const x = u * u * from.x + 2 * u * t * cx + t * t * to.x;
      const y = u * u * from.y + 2 * u * t * cy + t * t * to.y;
      kf.push({ transform: `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px)` });
    }
    const a = L.cursor.animate(kf, { duration, easing: 'cubic-bezier(.32,0,.18,1)' });
    cur.anim = a;
    return done(a).then((ok) => { if (cur.anim === a) cur.anim = null; nudge(); return ok; });
  }
  function clickFx(p) {
    ensure();
    const ring = mk('div', 'ripple', L.ripples);
    const dot = mk('div', 'ripple dot', L.ripples);
    const T = (s) => `translate(${p.x}px, ${p.y}px) scale(${s})`;
    ring.style.opacity = '0';
    dot.style.opacity = '0';
    const a1 = ring.animate([{ transform: T(0.12), opacity: 1 }, { transform: T(0.72), opacity: 0.9, offset: 0.45 }, { transform: T(1), opacity: 0 }],
      { duration: 760, easing: 'cubic-bezier(.15,.7,.35,1)' });
    const a2 = dot.animate([{ transform: T(0.3), opacity: 1 }, { transform: T(1), opacity: 0.85, offset: 0.4 }, { transform: T(1.2), opacity: 0 }],
      { duration: 520, easing: 'ease-out' });
    L.cursorSvg.animate([{ transform: 'scale(1)' }, { transform: 'scale(.8)', offset: 0.35 }, { transform: 'scale(1)' }], { duration: 320, easing: 'ease-out' });
    Promise.all([done(a1), done(a2)]).then(() => { ring.remove(); dot.remove(); nudge(); });
    return true;
  }

  /* ---------- captions ---------- */
  function leave(el, ms, dy) {
    el.classList.add('leaving');
    freeze(el);
    const a = el.animate([{ opacity: 0, transform: `translateY(${dy || 0}px) scale(.985)` }], { duration: ms, easing: EASE_IN, fill: 'forwards' });
    return done(a).then(() => { el.remove(); nudge(); return true; });
  }
  function captionShow(id, html, position, instant) {
    ensure();
    let replaced = false;
    for (const old of root.querySelectorAll('.cap:not(.leaving)')) {
      replaced = true;
      leave(old, 260, old.parentElement === L.capTop ? -8 : 8);
    }
    const wrap = position === 'top' ? L.capTop : L.capBottom;
    const el = mk('div', 'cap', wrap, `<span class="cap-text">${html}</span>`);
    el.dataset.id = String(id);
    if (instant) return true;
    const dy = position === 'top' ? -16 : 16;
    const a = el.animate([{ opacity: 0, transform: `translateY(${dy}px) scale(.97)` }, { opacity: 1, transform: 'none' }],
      { duration: 560, delay: replaced ? 170 : 0, easing: EASE_OUT, fill: 'backwards' });
    done(a).then(() => nudge());
    return true;
  }
  function captionHide(id) {
    if (!ensure()) return Promise.resolve(true);
    const els = [...root.querySelectorAll('.cap:not(.leaving)')].filter((c) => id == null || c.dataset.id === String(id));
    return Promise.all(els.map((c) => leave(c, 380, c.parentElement === L.capTop ? -10 : 10))).then(() => true);
  }

  /* ---------- title card ---------- */
  function titleShow(o, instant) {
    ensure();
    const card = mk('div', `card ${o.theme === 'dark' ? 'dark' : 'brand'} ${o.align === 'left' ? 'left' : 'center'}`);
    const parts = [];
    const len = String(o.titleText || '').length;
    const size = o.titleSize || (len <= 12 ? 'xl' : len <= 22 ? '' : len <= 34 ? 'md' : 'sm');
    if (o.kicker) parts.push(`<div class="kicker"><span class="dot"></span><span>${esc(o.kicker)}</span></div>`);
    if (o.titleHtml) parts.push(`<h1 class="title ${size}">${o.titleHtml}</h1>`);
    if (o.subtitleHtml) parts.push(`<div class="bar"></div><p class="subtitle">${o.subtitleHtml}</p>`);
    // subtle concentric "heat contour" rings, top-right
    const W = window.innerWidth || 1280;
    const H = window.innerHeight || 720;
    const cx = W * 0.9;
    const cy = H * -0.06;
    const rings = [0.2, 0.31, 0.44, 0.6, 0.79].map((f, i) => `<circle cx="${cx}" cy="${cy}" r="${(W * f).toFixed(1)}" stroke-width="${i ? 1.2 : 1.6}" stroke-opacity="${[0.2, 0.15, 0.11, 0.08, 0.055][i]}"/>`).join('');
    const deco = o.decor === false ? '' : `<svg class="card-deco" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${rings}</svg>`;
    card.innerHTML = `<div class="card-bg"></div>${deco}`
      + `<div class="card-inner">${parts.join('')}</div>${o.footer ? `<div class="footer">${esc(o.footer)}</div>` : ''}`;
    L.title.replaceChildren(card);
    L.title.dataset.key = String(o.key);
    if (instant) return true;
    if (o.fadeIn !== false) card.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 650, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'backwards' });
    if (o.zoom !== false) card.querySelector('.card-bg').animate([{ transform: 'scale(1.08)' }, { transform: 'scale(1)' }],
      { duration: Math.max(3000, (o.duration || 3500) + 900), easing: 'cubic-bezier(.25,.6,.3,1)', fill: 'both' });
    const decoEl = card.querySelector('.card-deco');
    if (decoEl) decoEl.animate([{ transform: 'scale(.94)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 2200, easing: EASE_OUT, fill: 'backwards' });
    const items = [...card.querySelectorAll('.card-inner > *, .footer')];
    let last = null;
    items.forEach((it, i) => {
      const delay = 160 + i * 110;
      last = it.classList.contains('bar')
        ? it.animate([{ opacity: 0, transform: 'scaleX(0)' }, { opacity: 1, transform: 'scaleX(1)' }], { duration: 800, delay, easing: EASE_OUT, fill: 'backwards' })
        : it.animate([{ opacity: 0, transform: 'translateY(26px)' }, { opacity: 1, transform: 'none' }], { duration: 900, delay, easing: EASE_OUT, fill: 'backwards' });
    });
    if (last) done(last).then(() => nudge());
    // resolve once the card has actually been painted (two animation frames)
    return new Promise((resolve) => nativeRAF(() => nativeRAF(() => resolve(true))));
  }
  function titleHide(ms) {
    ensure();
    const card = L.title.firstElementChild;
    L.title.dataset.key = '';
    if (!card) return Promise.resolve(true);
    ms = ms || 700;
    freeze(card);
    const inner = card.querySelector('.card-inner');
    if (inner) inner.animate([{ transform: 'none' }, { transform: 'translateY(-14px) scale(1.012)' }], { duration: ms, easing: EASE_IN, fill: 'forwards' });
    const a = card.animate([{ opacity: 0 }], { duration: ms, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' });
    return done(a).then(() => { card.remove(); nudge(); return true; });
  }

  /* ---------- highlight ---------- */
  function place(e) {
    if (e.el && !e.el.isConnected) return;
    const r = e.el ? e.el.getBoundingClientRect() : e.rect;
    const dpr = window.devicePixelRatio || 1;
    const snap = (v) => Math.round(v * dpr) / dpr;
    const x = snap(r.left - e.pad);
    const y = snap(r.top - e.pad);
    const w = snap(r.width + 2 * e.pad);
    const h = snap(r.height + 2 * e.pad);
    const key = `${x},${y},${w},${h}`;
    if (key === e.last) return;
    e.last = key;
    const s = e.w.style;
    s.left = `${x}px`; s.top = `${y}px`; s.width = `${w}px`; s.height = `${h}px`;
    s.setProperty('--r', `${Math.min(e.radius, w / 2, h / 2)}px`);
    if (e.label) e.label.classList.toggle('below', y < 52);
  }
  function highlightShow(id, target, o) {
    ensure();
    const isEl = !!target && target.nodeType === 1;
    let radius = 12;
    if (isEl) {
      const br = getComputedStyle(target).borderTopLeftRadius;
      if (/px$/.test(br)) radius = parseFloat(br) || 0;
    }
    const w = mk('div', 'hl', L.hl);
    w.style.setProperty('--hl', o.color);
    w.style.setProperty('--hl-ink', o.ink);
    w.innerHTML = `${o.spotlight ? '<div class="hl-dim"></div>' : ''}<div class="hl-box"><div class="hl-glow"></div><div class="hl-ring"></div>`
      + `${o.label ? `<div class="hl-label">${esc(o.label)}</div>` : ''}</div>`;
    const e = { id, el: isEl ? target : null, rect: isEl ? null : target, pad: o.padding, radius: Math.max(8, radius + o.padding), w, label: w.querySelector('.hl-label'), alive: true, last: '' };
    hls.set(id, e);
    place(e);
    const box = w.querySelector('.hl-box');
    const a = box.animate([{ opacity: 0, transform: 'scale(1.06)' }, { opacity: 1, transform: 'none' }], { duration: 560, easing: EASE_OUT, fill: 'backwards' });
    const dim = w.querySelector('.hl-dim');
    if (dim) dim.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 650, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'backwards' });
    if (o.pulse !== false) w.querySelector('.hl-glow').animate([{ opacity: 1 }, { opacity: 0.4 }], { duration: 1100, delay: 560, iterations: Infinity, direction: 'alternate', easing: 'ease-in-out' });
    done(a).then(() => nudge());
    const loop = () => { if (!e.alive) return; place(e); nativeRAF(loop); };
    nativeRAF(loop);
    return true;
  }
  function highlightHide(id) {
    const ids = id == null ? [...hls.keys()] : [id];
    return Promise.all(ids.map((k) => {
      const e = hls.get(k);
      if (!e) return true;
      hls.delete(k);
      const a = e.w.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 450, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' });
      return done(a).then(() => { e.alive = false; e.w.remove(); nudge(); return true; });
    })).then(() => true);
  }

  /* ---------- smooth scrolling ---------- */
  const docScroller = () => document.scrollingElement || document.documentElement;
  function isScrollable(n) {
    const cs = getComputedStyle(n);
    return /(auto|scroll|overlay)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1;
  }
  function scrollParents(el) {
    const out = [];
    let n = el;
    for (;;) {
      n = n.parentElement || (n.getRootNode && n.getRootNode().host) || null;
      if (!n || n === document.documentElement) break;
      if (n === document.body) { if (n !== docScroller() && isScrollable(n)) out.push(n); break; }
      if (isScrollable(n)) out.push(n);
    }
    out.push(docScroller());
    return out;
  }
  function viewOf(sc) {
    if (sc === docScroller()) return { top: 0, height: window.innerHeight };
    const r = sc.getBoundingClientRect();
    return { top: r.top + sc.clientTop, height: sc.clientHeight };
  }
  function getTop(sc) { return sc === docScroller() ? (window.scrollY || sc.scrollTop) : sc.scrollTop; }
  function maxTop(sc) {
    return sc === docScroller() ? Math.max(0, sc.scrollHeight - window.innerHeight) : Math.max(0, sc.scrollHeight - sc.clientHeight);
  }
  function setTop(sc, y) {
    if (sc === docScroller()) window.scrollTo({ left: window.scrollX, top: y, behavior: 'instant' });
    else sc.scrollTo({ left: sc.scrollLeft, top: y, behavior: 'instant' });
  }
  function scroll(spec, el, container, duration) {
    ensure();
    const dpr = window.devicePixelRatio || 1;
    const snap = (v) => Math.round(v * dpr) / dpr;
    const plans = [];
    if (el) {
      const r = el.getBoundingClientRect();
      const block = spec.block || 'center';
      const offset = spec.offset || 0;
      let shift = 0;
      for (const sc of (container ? [container] : scrollParents(el))) {
        const v = viewOf(sc);
        const top = r.top - shift;
        const h = r.height;
        let delta;
        if (block === 'start' || (block === 'center' && h > v.height - 2 * Math.abs(offset) - 40)) delta = top - (v.top + offset);
        else if (block === 'end') delta = top + h - (v.top + v.height - offset);
        else if (block === 'nearest') {
          if (top >= v.top + offset && top + h <= v.top + v.height - offset) delta = 0;
          else if (top < v.top + offset) delta = top - (v.top + offset);
          else delta = top + h - (v.top + v.height - offset);
        } else delta = top + h / 2 - (v.top + v.height / 2 + offset);
        const from = getTop(sc);
        const to = snap(clampN(from + delta, 0, maxTop(sc)));
        plans.push({ sc, from, to });
        shift += to - from;
      }
    } else {
      const sc = container || docScroller();
      const from = getTop(sc);
      const target = spec.by != null ? from + spec.by : spec.y;
      plans.push({ sc, from, to: snap(clampN(target, 0, maxTop(sc))) });
    }
    const moving = plans.filter((p) => Math.abs(p.to - p.from) >= 0.5);
    if (!moving.length) return Promise.resolve({ duration: 0, distance: 0 });
    const dist = Math.max(...moving.map((p) => Math.abs(p.to - p.from)));
    const dur = duration > 0 ? duration : clampN(500 + dist * 0.7, 800, 2400);
    const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    return new Promise((resolve) => {
      const t0 = nativeNow();
      const step = () => {
        const p = Math.min(1, (nativeNow() - t0) / dur);
        const e = ease(p);
        for (const m of moving) setTop(m.sc, p >= 1 ? m.to : m.from + (m.to - m.from) * e);
        if (p < 1) nativeRAF(step);
        else { nudge(); resolve({ duration: dur, distance: dist }); }
      };
      nativeRAF(step);
    });
  }
  function clampN(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  function info() {
    return { scrollY: window.scrollY, innerWidth: window.innerWidth, innerHeight: window.innerHeight, dpr: window.devicePixelRatio, url: location.href };
  }

  /**
   * Render every overlay type once (title cards in both themes and several sizes, caption, spotlight highlight,
   * ripple) so the browser's one-off raster/shader/glyph warm-up (100-300 ms of jank) happens before recording.
   */
  function warmup() {
    ensure();
    const frames = (n) => new Promise((r) => { const f = () => (--n <= 0 ? r() : nativeRAF(f)); nativeRAF(f); });
    const base = { kicker: 'Warm up', subtitleHtml: 'Subtitle with <strong>emphasis</strong>', footer: 'Footer', duration: 2000, fadeIn: false };
    return (async () => {
      titleShow({ ...base, key: '__w1', theme: 'brand', titleHtml: 'Warm', titleText: 'Warm' }, false);
      captionShow('__w', 'Caption <strong>emphasis</strong> text', 'bottom', true);
      highlightShow('__w', { left: 160, top: 160, width: 320, height: 160 }, { padding: 8, label: 'Label', color: cfg.brand.accent, ink: '#141414', spotlight: true, pulse: true });
      clickFx({ x: 320, y: 240 });
      L.cursor.style.transform = 'translate(320px, 240px)';
      L.cursor.style.opacity = '1';
      await frames(14);
      titleShow({ ...base, key: '__w2', theme: 'dark', titleHtml: 'Warm up a <strong>longer</strong> title', titleText: 'Warm up a longer title' }, false);
      await frames(10);
      titleShow({ ...base, key: '__w3', theme: 'brand', titleHtml: 'A considerably longer warm-up title here', titleText: 'A considerably longer warm-up title here' }, false);
      await frames(8);
      L.title.replaceChildren();
      L.title.dataset.key = '';
      for (const c of root.querySelectorAll('.cap')) c.remove();
      for (const [k, e] of hls) { e.alive = false; e.w.remove(); hls.delete(k); }
      L.ripples.replaceChildren();
      applyCursor();
      await frames(2);
      return true;
    })();
  }

  window.__demo = {
    v: cfg.v, ensure, nudge, boot, sync, cursorShow, cursorHide, cursorMove, clickFx,
    captionShow, captionHide, titleShow, titleHide, highlightShow, highlightHide, scroll, info, warmup,
  };
  if (window.__demoBoot) boot(window.__demoBoot);
}

/* ------------------------------------------------------------------------------------------------ */
/* recorder                                                                                          */
/* ------------------------------------------------------------------------------------------------ */

function resolveBrand(b = {}) {
  const brand = { ...DEFAULT_BRAND, ...b };
  const fontGiven = !!b.font;
  brand.displayFont = b.displayFont || (fontGiven ? brand.font : `"Segoe UI Variable Display", ${brand.font}`);
  brand.textFont = b.textFont || (fontGiven ? brand.font : `"Segoe UI Variable Text", ${brand.font}`);
  brand.accentInk = inkFor(brand.accent);
  brand.primaryInk = inkFor(brand.primary);
  return brand;
}

/**
 * Launch headless Edge and return a recorder.
 * @param {object} [options]
 * @param {number} [options.width=1280]  CSS viewport width
 * @param {number} [options.height=720]  CSS viewport height
 * @param {number} [options.deviceScaleFactor=1.5]  => frames are width*dsf x height*dsf (1920x1080)
 * @param {number} [options.fps=30]  output frame rate
 * @param {string} [options.outDir='./out']
 * @param {{primary?:string, accent?:string, font?:string, displayFont?:string, textFont?:string}} [options.brand]
 * @param {number} [options.jpegQuality=92]  screencast JPEG quality
 * @param {boolean} [options.headless=true]
 * @param {string} [options.channel='msedge']
 * @param {object} [options.launchOptions]  extra chromium.launch() options
 * @param {object} [options.contextOptions] extra browser.newContext() options (geolocation, locale, colorScheme, ...)
 * @param {string} [options.ffmpegPath='ffmpeg']
 * @param {number} [options.cursorIdleHide=0]  fade the fake cursor out after it has been idle this many ms (0 = never)
 * @param {boolean} [options.verbose=false]
 * @param {boolean} [options.debugFrames=false]  return a per-frame timing log (result.frameLog) from finish()
 */
export async function createRecorder(options = {}) {
  const width = options.width ?? 1280;
  const height = options.height ?? 720;
  const dsf = options.deviceScaleFactor ?? 1.5;
  const fps = options.fps ?? 30;
  const outDir = path.resolve(options.outDir ?? 'out');
  const jpegQuality = options.jpegQuality ?? 92;
  const ffmpegPath = options.ffmpegPath ?? 'ffmpeg';
  const verbose = !!options.verbose;
  const debugFrames = !!options.debugFrames;
  const brand = resolveBrand(options.brand);
  const log = verbose ? (...a) => console.log('[recorder]', ...a) : () => {};
  const warn = (...a) => console.warn('[recorder]', ...a);
  const frameW = even(Math.round(width * dsf));
  const frameH = even(Math.round(height * dsf));
  const slotMs = 1000 / fps;
  await fsp.mkdir(outDir, { recursive: true });

  const cfg = {
    v: OVERLAY_VERSION,
    css: buildCss({ scale: width / 1280, brand }),
    cursorSvg: CURSOR_SVG,
    cursorStart: { x: Math.round(width * 0.64), y: Math.round(height * 0.72) },
    brand: { primary: brand.primary, accent: brand.accent },
  };

  const browser = await chromium.launch({ channel: options.channel ?? 'msedge', headless: options.headless ?? true, ...(options.launchOptions || {}) });
  let context;
  let page;
  let cdp;
  try {
    context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dsf, bypassCSP: true, ...(options.contextOptions || {}) });
    page = await context.newPage();
    await page.addInitScript(overlayInit, cfg);
    await page.evaluate(overlayInit, cfg).catch(() => {});
    cdp = await context.newCDPSession(page);
    await cdp.send('Page.enable');
  } catch (e) {
    await browser.close().catch(() => {});
    throw e;
  }

  /* ---------------- overlay state (Node is the source of truth) ---------------- */
  const state = { cursor: { x: cfg.cursorStart.x, y: cfg.cursorStart.y, visible: false }, caption: null, title: null };
  let bootId = null;
  let bootChain = Promise.resolve();
  function updateBoot() {
    const source = `window.__demoBoot=${JSON.stringify(state)};try{window.__demo&&window.__demo.boot(window.__demoBoot)}catch(e){}`;
    bootChain = bootChain.then(async () => {
      const { identifier } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source });
      if (bootId) await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: bootId }).catch(() => {});
      bootId = identifier;
    }).catch(() => {});
    return bootChain;
  }
  updateBoot();

  /** Call an in-page overlay method; reinstalls the runtime / retries across navigations. */
  async function ov(method, ...args) {
    let lastErr;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const r = await page.evaluate(({ m, a }) => {
          const d = window.__demo;
          if (!d) return '__demo_missing__';
          d.ensure();
          return d[m](...a);
        }, { m: method, a: args });
        if (r === '__demo_missing__') { await page.evaluate(overlayInit, cfg); await page.evaluate((s) => window.__demo.sync(s), state); continue; }
        return r;
      } catch (e) {
        lastErr = e;
        if (!isNavigationError(e) || page.isClosed()) throw e;
        await page.waitForLoadState('domcontentloaded').catch(() => {});
        await sleep(50);
      }
    }
    throw lastErr;
  }
  async function resync() {
    try { await page.evaluate((s) => window.__demo && window.__demo.sync(s), state); } catch (e) { /* navigating */ }
  }
  page.on('domcontentloaded', () => { resync().then(() => { if (cap.running) ov('nudge', 200).catch(() => {}); }); });

  /* ---------------- capture ---------------- */
  const cap = {
    running: false, t0: 0, stopAt: Infinity, dir: null, pending: null, entries: [], nextSlot: 0, fileSeq: 0,
    discardBefore: -Infinity, writes: new Set(), received: 0, lastT: -Infinity, pauses: [], lastArrival: 0,
    restarting: false, tsSkews: 0, log: [],
  };
  const captions = [];
  const titles = [];
  const markers = [];
  let posterAt = null;
  let closed = false; // browser closed: background caption/highlight timers must not touch the page
  let activeCaption = null;
  let seq = 0;
  let titleSeq = 0;

  function toVideoMs(t) {
    let v = t - cap.t0;
    for (const p of cap.pauses) {
      const end = p.end ?? Infinity;
      if (t >= end) v -= end - p.start;
      else if (t > p.start) v -= t - p.start;
    }
    return Math.max(0, v);
  }
  function writeEntry(frame, slots) {
    const file = `f${String(cap.fileSeq++).padStart(6, '0')}.jpg`;
    cap.entries.push({ file, slots, v: frame.v });
    const p = fsp.writeFile(path.join(cap.dir, file), frame.buf);
    cap.writes.add(p);
    p.then(() => cap.writes.delete(p), (e) => { cap.writeError = e; cap.writes.delete(p); });
  }
  /** Sample-and-hold onto the output grid: the pending frame owns every slot k with v_pending <= k*slot < v_new. */
  function pushFrame(buf, t) {
    const v = toVideoMs(t);
    if (cap.pending) {
      const endSlot = Math.max(cap.nextSlot, Math.ceil(v / slotMs - 1e-6));
      const count = endSlot - cap.nextSlot;
      if (count > 0) { writeEntry(cap.pending, count); cap.nextSlot = endSlot; }
    }
    cap.pending = { buf, t, v };
  }
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    if (!cap.running) return;
    const arrival = now();
    cap.lastArrival = arrival;
    cap.received++;
    // metadata.timestamp = frame time in epoch seconds (same wall clock as Node) -> map to performance.now()
    let t = arrival;
    if (typeof metadata?.timestamp === 'number') {
      const ts = metadata.timestamp * 1000 - performance.timeOrigin;
      if (ts <= arrival + 40 && ts >= arrival - 1500) t = ts;
      else cap.tsSkews++;
    }
    if (t < cap.lastT) t = cap.lastT;
    cap.lastT = t;
    if (debugFrames) cap.log.push({ arrival: +(arrival - cap.t0).toFixed(1), t: +(t - cap.t0).toFixed(1), kept: t >= cap.discardBefore });
    if (t < cap.discardBefore) return; // rendered before a timeline restart (opening title card)
    if (t < cap.t0) t = cap.t0;
    if (t > cap.stopAt) return;
    pushFrame(Buffer.from(data, 'base64'), t);
  });
  /** Restart the video timeline now, dropping everything captured so far (used for an opening title card). */
  function restartTimeline() {
    if (debugFrames) cap.log.push({ restartAt: +(now() - cap.t0).toFixed(1) });
    cap.t0 = now();
    cap.discardBefore = cap.t0;
    cap.pending = null;
    cap.entries = [];
    cap.nextSlot = 0;
    cap.pauses = [];
    for (const m of markers) m.t = Math.max(m.t, cap.t0);
  }

  // optional auto-hide of the fake cursor after it has been idle for `cursorIdleHide` ms
  const cursorIdleHide = options.cursorIdleHide ?? 0;
  let idleTimer = null;
  let busy = 0;
  function cursorBusy() { busy++; if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } }
  function cursorDone() {
    busy = Math.max(0, busy - 1);
    if (busy || !(cursorIdleHide > 0)) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (!busy && state.cursor.visible && cap.running) rec.hideCursor().catch(() => {});
    }, cursorIdleHide);
  }

  async function startScreencast() {
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: jpegQuality, maxWidth: frameW, maxHeight: frameH, everyNthFrame: 1 });
  }
  /** Make sure frames still flow (e.g. after a navigation); restarts the screencast if they don't. */
  async function ensureCapturing() {
    if (!cap.running || cap.restarting) return;
    const before = cap.received;
    await ov('nudge', 250).catch(() => {});
    const until = now() + 900;
    while (now() < until) { if (cap.received > before) return; await sleep(30); }
    if (!cap.running) return;
    cap.restarting = true;
    warn('no screencast frames - restarting screencast');
    try { await cdp.send('Page.stopScreencast').catch(() => {}); await startScreencast(); await ov('nudge', 250).catch(() => {}); } finally { cap.restarting = false; }
  }
  page.on('framenavigated', (f) => { if (f === page.mainFrame() && cap.running) setTimeout(() => { ensureCapturing().catch(() => {}); }, 400); });

  /* ---------------- target resolution ---------------- */
  async function toHandle(target, timeout = 10000) {
    if (typeof target === 'string') {
      const loc = page.locator(target).first();
      await loc.waitFor({ state: 'visible', timeout });
      return loc.elementHandle({ timeout });
    }
    if (isLocator(target)) {
      await target.waitFor({ state: 'visible', timeout });
      return target.elementHandle({ timeout });
    }
    if (isElementHandle(target)) return target;
    throw new Error(`Unsupported target: ${String(target)}`);
  }
  async function boxOf(handle) {
    const b = await handle.boundingBox();
    if (!b) throw new Error('Target element is not visible (no bounding box)');
    return b;
  }
  function inView(b, margin = 24) {
    return b.y >= margin && b.y + b.height <= height - margin && b.x >= 0 && b.x + b.width <= width;
  }
  /** Is the element (or a descendant) the topmost hit-test target at viewport point p? (e.g. not under a sticky header) */
  async function hittable(handle, p) {
    return handle.evaluate((el, q) => {
      const h = document.elementFromPoint(q.x, q.y);
      return !!h && (h === el || el.contains(h) || h.contains(el));
    }, p).catch(() => true);
  }
  const pointIn = (b, position) => ({ x: b.x + (position ? position.x : b.width / 2), y: b.y + (position ? position.y : b.height / 2) });
  /** Resolve a target to a viewport point, smoothly scrolling it into view first if needed. Returns { x, y, handle }. */
  async function resolvePoint(target, { position, scroll = true, timeout } = {}) {
    if (isPoint(target)) return { x: target.x, y: target.y, handle: null };
    const handle = await toHandle(target, timeout);
    let b = await boxOf(handle);
    let p = pointIn(b, position);
    if (scroll) {
      const offscreen = !inView(b) && (p.y < 60 || p.y > height - 60 || b.height <= height - 120);
      if (offscreen || !(await hittable(handle, p))) {
        await ov('scroll', { block: 'center' }, handle, null, null);
        b = await boxOf(handle);
        p = pointIn(b, position);
      }
    }
    return { x: p.x, y: p.y, handle };
  }

  /* ---------------- public API ---------------- */
  const rec = {
    browser, context, page, cdp, options: { width, height, deviceScaleFactor: dsf, fps, outDir, brand },

    /**
     * Start capturing; the video timeline starts when the first frame is in (t = 0).
     * warmup (default true): render every overlay type once, off the record, so the browser's one-off
     * raster/shader warm-up jank does not land in the video. Skipped while a title card/caption is showing.
     */
    async start({ warmup = true } = {}) {
      if (cap.running) return;
      if (warmup && !state.title && !state.caption) {
        const w0 = now();
        await ov('warmup').catch((e) => warn('warm-up failed:', e.message));
        await resync();
        log(`overlay warm-up ${(now() - w0).toFixed(0)} ms`);
      }
      cap.dir = path.join(outDir, `.frames-${Date.now().toString(36)}`);
      await fsp.mkdir(cap.dir, { recursive: true });
      Object.assign(cap, { log: [], t0: now(), stopAt: Infinity, discardBefore: -Infinity, pending: null, entries: [], nextSlot: 0, received: 0, lastT: -Infinity, pauses: [] });
      cap.running = true;
      cap.wallStart = Date.now();
      await startScreencast();
      await ov('nudge', 250).catch(() => {});
      const until = now() + 1500;
      while (!cap.received && now() < until) await sleep(15);
      if (!cap.received) warn('no frame received within 1.5 s of start()');
      // t = 0 is now, showing the most recent frame (screencast start-up latency is not part of the video)
      cap.t0 = now();
      cap.entries = [];
      cap.nextSlot = 0;
      if (cap.pending) { cap.pending.t = cap.t0; cap.pending.v = 0; }
      log(`capture started (${frameW}x${frameH} jpeg q${jpegQuality})`);
    },

    /** Current position on the video timeline in seconds. */
    elapsed() { return cap.running ? toVideoMs(now()) / 1000 : 0; },

    /** Cut the following stretch out of the video (e.g. while waiting for a slow API). */
    pause() {
      if (!cap.running) return;
      const last = cap.pauses[cap.pauses.length - 1];
      if (last && last.end == null) return;
      cap.pauses.push({ start: now(), end: null });
    },
    async resume() {
      const last = cap.pauses[cap.pauses.length - 1];
      if (!last || last.end != null) return;
      last.end = now();
      await ov('nudge', 250).catch(() => {});
    },

    /** Add a named marker (returned by finish() with its video time). */
    mark(name) { markers.push({ name, t: now() }); },
    /** Use the current moment as the poster frame. */
    markPoster() { posterAt = now(); },

    wait: (ms) => sleep(ms),

    /**
     * Lower-third caption. Resolves after `duration` + fade-out (or immediately with wait:false).
     * Text supports **emphasis** and \n. duration: ms | 'auto' (reading time: 1 s + 50 ms/char, 2.2-7 s)
     * | 0 / Infinity (stays until hideCaption() or the next caption).
     */
    async caption(text, { duration = 'auto', position = 'bottom', wait = true, html = false } = {}) {
      const id = ++seq;
      const markup = html ? String(text) : richText(text);
      const plain = plainText(text);
      if (duration === 'auto') duration = clamp(1000 + plain.length * 50, 2200, 7000);
      const t = now();
      if (activeCaption) activeCaption.rec.end = t;
      const entry = { id, rec: { text: plain, start: t, end: null } };
      captions.push(entry.rec);
      activeCaption = entry;
      state.caption = { id, html: markup, position: position === 'top' ? 'top' : 'bottom' };
      updateBoot();
      await ov('captionShow', id, markup, state.caption.position, false);
      if (!(duration > 0) || duration === Infinity) return;
      const p = (async () => {
        await sleep(duration);
        if (activeCaption === entry && !closed) await rec.hideCaption();
      })();
      if (wait) await p; else p.catch((e) => { if (!closed) warn('caption error:', e.message); });
    },
    async hideCaption() {
      const entry = activeCaption;
      if (!entry) return;
      activeCaption = null;
      entry.rec.end = now();
      state.caption = null;
      updateBoot();
      await ov('captionHide', entry.id);
    },

    /**
     * Full-screen title card. `duration` = time from fade-in start to fade-out start.
     * fadeOut:false keeps it up (e.g. closing card) until hideTitleCard() / finish().
     * Opening card: when called right after start() (< 0.6 s, nothing else shown yet) the card appears
     * instantly and the video timeline restarts on it, so the video opens on the card (override: opening:false).
     */
    async titleCard({ kicker, title, subtitle, footer, duration = 3500, theme = 'brand', align = 'center', fadeOut = true, wait = true,
      decor = true, fadeIn, opening, titleSize } = {}) {
      const isOpening = opening ?? (cap.running && toVideoMs(now()) < 600 && !captions.length && !titles.length);
      const key = ++titleSeq;
      state.title = {
        key, kicker, titleHtml: title ? richText(title) : '', titleText: plainText(title), subtitleHtml: subtitle ? richText(subtitle) : '',
        footer, theme, align, duration, decor, titleSize, fadeIn: fadeIn ?? !isOpening,
      };
      updateBoot();
      const rec0 = { key, title: plainText(title), start: now(), duration, end: null };
      titles.push(rec0);
      await ov('titleShow', state.title, false);
      if (isOpening && cap.running) { restartTimeline(); rec0.start = cap.t0; }
      const p = (async () => {
        await sleep(duration);
        if (fadeOut && !closed && state.title && state.title.key === key) await rec.hideTitleCard();
      })();
      if (wait) await p; else p.catch((e) => { if (!closed) warn('titleCard error:', e.message); });
    },
    async hideTitleCard({ duration = 700 } = {}) {
      if (!state.title) return;
      const tc = titles.find((x) => x.key === state.title.key);
      if (tc) tc.end = now();
      state.title = null;
      updateBoot();
      await ov('titleHide', duration);
    },

    /** Show the fake cursor (optionally at a point) / hide it. */
    async showCursor(at) {
      if (at) { const p = await resolvePoint(at, { scroll: false }); state.cursor.x = p.x; state.cursor.y = p.y; }
      if (state.cursor.visible) return;
      state.cursor.visible = true;
      updateBoot();
      await ov('cursorShow', { x: state.cursor.x, y: state.cursor.y }, 260);
    },
    async hideCursor() {
      state.cursor.visible = false;
      updateBoot();
      await ov('cursorHide', 260);
    },

    /**
     * Glide the fake cursor to a target (selector | Locator | ElementHandle | {x,y}); also moves the real
     * mouse there at the end so :hover styles apply. Returns the viewport point.
     */
    async moveTo(target, { duration, position, scroll = true, timeout } = {}) {
      cursorBusy();
      try {
        const { handle, ...first } = await resolvePoint(target, { position, scroll, timeout });
        let pt = first;
        const glide = async (to, ms) => {
          const dist = Math.hypot(to.x - state.cursor.x, to.y - state.cursor.y);
          const d = ms ?? clamp(450 + dist * 0.45, 600, 900);
          const p = ov('cursorMove', to, dist < 0.5 ? 0 : d);
          state.cursor = { x: to.x, y: to.y, visible: true };
          updateBoot();
          await Promise.race([p, sleep(d + 1500)]);
        };
        await glide(pt, duration);
        if (handle) { // the target moved while we were gliding (layout shift / animation)? follow it
          const b = await handle.boundingBox().catch(() => null);
          const now2 = b && pointIn(b, position);
          if (now2 && Math.hypot(now2.x - pt.x, now2.y - pt.y) > 3) { pt = now2; await glide(pt, 220); }
        }
        await page.mouse.move(pt.x, pt.y);
        return pt;
      } finally { cursorDone(); }
    },
    async hover(target, { dwell = 0, ...o } = {}) {
      cursorBusy();
      try {
        const pt = await rec.moveTo(target, o);
        if (dwell) await sleep(dwell);
        return pt;
      } finally { cursorDone(); }
    },
    /** moveTo + ripple + a real mouse click at the element centre (the app really reacts). */
    async click(target, { button = 'left', clickCount = 1, pause = 140, after = 120, ...o } = {}) {
      cursorBusy();
      try {
        const pt = await rec.moveTo(target, o);
        await sleep(pause);
        await ov('clickFx', pt).catch(() => {});
        await page.mouse.click(pt.x, pt.y, { button, clickCount, delay: 70 });
        await sleep(after);
        return pt;
      } finally { cursorDone(); }
    },
    /** Click a field, then type real key strokes with a slightly human rhythm. */
    async type(target, text, { delay = 75, jitter = 0.35, clear = false, ...o } = {}) {
      cursorBusy();
      try {
        await rec.click(target, o);
        if (clear) { await page.keyboard.press('Control+A'); await page.keyboard.press('Backspace'); }
        let seed = 1234567;
        const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
        for (const ch of String(text)) {
          await page.keyboard.type(ch);
          await sleep(delay * (1 + (rnd() * 2 - 1) * jitter));
        }
      } finally { cursorDone(); }
    },
    async press(key, { after = 150 } = {}) {
      await page.keyboard.press(key, { delay: 40 });
      await sleep(after);
    },

    /** Glowing rounded ring around an element (optional label / spotlight dim). */
    async highlight(target, { duration = 2200, label, padding = 8, color, spotlight = false, wait = true, scroll = true, pulse = true, timeout } = {}) {
      let t = target;
      if (!(t && typeof t === 'object' && Number.isFinite(t.width) && !isLocator(t) && !isElementHandle(t))) {
        t = await toHandle(target, timeout);
        if (scroll) {
          const b = await boxOf(t);
          const tall = b.height > height - 160;
          const probe = { x: b.x + b.width / 2, y: tall ? b.y + 40 : b.y + b.height / 2 };
          if (!inView(b) || !(await hittable(t, probe))) await ov('scroll', { block: tall ? 'start' : 'center', offset: tall ? 90 : 0 }, t, null, null);
        }
      } else {
        t = { left: t.x, top: t.y, width: t.width, height: t.height };
      }
      const c = color || brand.accent;
      const id = ++seq;
      await ov('highlightShow', id, t, { padding, label: label || '', color: c, ink: inkFor(c), spotlight, pulse });
      const p = (async () => { await sleep(duration); if (!closed) await ov('highlightHide', id); })();
      if (wait) await p; else p.catch((e) => { if (!closed) warn('highlight error:', e.message); });
    },
    async clearHighlights() { await ov('highlightHide', null); },

    /**
     * Smooth, eased scroll. target: selector | Locator | ElementHandle (scrolls every scroll container in its
     * chain so it ends up at `block`), a number (absolute y), or { y } / { by }. `container` limits it to one scroller.
     */
    async scrollTo(target, { duration, block = 'center', offset = 0, container, timeout } = {}) {
      const cont = container ? await toHandle(container, timeout) : null;
      if (typeof target === 'number') return ov('scroll', { y: target }, null, cont, duration ?? null);
      if (target && typeof target === 'object' && !isLocator(target) && !isElementHandle(target) && ('y' in target || 'by' in target)) {
        return ov('scroll', { y: target.y, by: target.by }, null, cont, duration ?? null);
      }
      const h = await toHandle(target, timeout);
      return ov('scroll', { block, offset }, h, cont, duration ?? null);
    },
    scrollBy(dy, o = {}) { return rec.scrollTo({ by: dy }, o); },

    /**
     * Stop capture and encode. Returns { duration, frames, mp4Path, srtPath, posterPath, ... }.
     * @param {object} [o]
     * @param {string} [o.mp4Path]   default <outDir>/demo.mp4
     * @param {string} [o.srtPath]   default next to the mp4 (pass false to skip)
     * @param {string} [o.posterPath] default <mp4>-poster.png (pass false to skip)
     * @param {number} [o.posterTime] seconds; default: markPoster() time, else first title card fully shown, else 0
     * @param {boolean} [o.keepFrames=false] keep the temp JPEG frames + ffconcat list
     * @param {number} [o.crf=18] @param {string} [o.preset='slow'] @param {string} [o.tune]
     * @param {boolean} [o.close=true] close the browser afterwards (also on error)
     * @param {boolean} [o.titlesInSrt=false] also write title-card titles as SRT cues
     * Returns { duration, frames, uniqueFrames, capturedFrames, mp4Path, srtPath, posterPath, posterTime,
     *           captions:[{index,start,end,text}], markers:[{name,time}], recordSeconds, encodeSeconds, framesDir }.
     * If ffmpeg fails the temp frames are kept (path in the warning) so the encode can be retried by hand.
     */
    async finish({ mp4Path, srtPath, posterPath, posterTime, keepFrames = false, crf = 18, preset = 'slow', tune, close = true, titlesInSrt = false } = {}) {
      if (!cap.running) throw new Error('finish() called but capture was never started (call rec.start())');
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      const tEnd = now();
      if (cap.pauses.length && cap.pauses[cap.pauses.length - 1].end == null) cap.pauses[cap.pauses.length - 1].end = tEnd;
      if (activeCaption) { activeCaption.rec.end = tEnd; activeCaption = null; }
      for (const t of titles) if (t.end == null) t.end = tEnd;
      cap.stopAt = tEnd;
      await sleep(160); // let in-flight frames (timestamped <= tEnd) arrive
      cap.running = false;
      await cdp.send('Page.stopScreencast').catch(() => {});
      try {
        return await encode({ tEnd, mp4Path, srtPath, posterPath, posterTime, keepFrames, crf, preset, tune, titlesInSrt });
      } catch (e) {
        warn(`encoding failed - frames kept in ${cap.dir}`);
        throw e;
      } finally {
        if (close) { closed = true; await browser.close().catch(() => {}); }
      }
    },

    /** Abort without encoding. */
    async close() {
      cap.running = false;
      closed = true;
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      await cdp.send('Page.stopScreencast').catch(() => {});
      await browser.close().catch(() => {});
      if (cap.dir) await fsp.rm(cap.dir, { recursive: true, force: true }).catch(() => {});
    },

    /** Low-level: call an overlay method directly (debugging). */
    overlay: ov,
  };

  async function encode({ tEnd, mp4Path, srtPath, posterPath, posterTime, keepFrames, crf, preset, tune, titlesInSrt }) {
    const recordMs = tEnd - cap.t0;
    const vEnd = toVideoMs(tEnd);
    const N = Math.max(1, Math.round(vEnd / slotMs));
    if (cap.pending) {
      const count = N - cap.nextSlot;
      if (count > 0 || !cap.entries.length) writeEntry(cap.pending, Math.max(1, count));
      cap.pending = null;
    }
    if (!cap.entries.length) throw new Error('No frames were captured');
    // normalise to exactly N slots
    let total = cap.entries.reduce((a, e) => a + e.slots, 0);
    while (total > N && cap.entries.length) {
      const last = cap.entries[cap.entries.length - 1];
      const cut = Math.min(total - N, last.slots - (cap.entries.length === 1 ? 1 : 0));
      last.slots -= cut; total -= cut;
      if (last.slots <= 0) cap.entries.pop(); else if (cut === 0) break;
    }
    if (total < N) { cap.entries[cap.entries.length - 1].slots += N - total; total = N; }
    await Promise.all([...cap.writes]);
    if (cap.writeError) throw cap.writeError;

    mp4Path = path.resolve(mp4Path || path.join(outDir, 'demo.mp4'));
    const base = mp4Path.replace(/\.mp4$/i, '');
    if (srtPath !== false) srtPath = path.resolve(srtPath || `${base}.srt`);
    if (posterPath !== false) posterPath = path.resolve(posterPath || `${base}-poster.png`);
    await fsp.mkdir(path.dirname(mp4Path), { recursive: true });

    const list = ['ffconcat version 1.0'];
    for (const e of cap.entries) list.push(`file '${e.file}'`, `duration ${(e.slots / fps).toFixed(6)}`);
    list.push(`file '${cap.entries[cap.entries.length - 1].file}'`);
    const listPath = path.join(cap.dir, 'frames.ffconcat');
    await fsp.writeFile(listPath, `${list.join('\n')}\n`);

    const vf = [
      `fps=${fps}`,
      `scale=${frameW}:${frameH}:flags=lanczos+accurate_rnd+full_chroma_int:in_range=full:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709`,
      'format=yuv420p',
      'setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709',
      'setsar=1',
    ].join(',');
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listPath,
      '-vf', vf, '-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-profile:v', 'high', '-level:v', '4.1', '-pix_fmt', 'yuv420p',
      '-g', String(fps * 2), '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
      '-r', String(fps), '-frames:v', String(N), '-movflags', '+faststart', '-an'];
    if (tune) args.push('-tune', tune);
    args.push(mp4Path);
    const encStart = now();
    log(`encoding ${N} frames (${cap.entries.length} unique) -> ${mp4Path}`);
    await run(ffmpegPath, args);
    const encodeMs = now() - encStart;

    // captions -> SRT (video timeline)
    const durMs = (N / fps) * 1000;
    const cues = captions
      .map((c) => ({ start: toVideoMs(c.start), end: toVideoMs(c.end ?? tEnd), text: c.text }))
      .concat(titlesInSrt ? titles.map((t) => ({ start: toVideoMs(t.start), end: toVideoMs(t.end ?? tEnd), text: t.title })) : [])
      .map((c) => ({ ...c, start: clamp(c.start, 0, durMs), end: clamp(c.end, 0, durMs) }))
      .filter((c) => c.end - c.start >= 40 && c.text)
      .sort((a, b) => a.start - b.start);
    if (srtPath) await fsp.writeFile(srtPath, buildSrt(cues), 'utf8');

    // poster
    let posterMs;
    if (posterTime != null) posterMs = posterTime * 1000;
    else if (posterAt != null) posterMs = toVideoMs(posterAt);
    else if (titles.length) posterMs = toVideoMs(titles[0].start) + Math.min(1900, Math.max(0, (titles[0].duration || 2000) - 150));
    else posterMs = 0;
    posterMs = clamp(posterMs, 0, durMs - 1);
    if (posterPath) {
      let acc = 0;
      let pick = cap.entries[cap.entries.length - 1];
      for (const e of cap.entries) { if ((acc + e.slots) * slotMs > posterMs) { pick = e; break; } acc += e.slots; }
      await run(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error', '-i', path.join(cap.dir, pick.file), '-frames:v', '1', '-update', '1', posterPath]);
    }

    if (!keepFrames) await fsp.rm(cap.dir, { recursive: true, force: true }).catch(() => {});
    const result = {
      duration: N / fps,
      frames: N,
      uniqueFrames: cap.entries.length,
      capturedFrames: cap.received,
      mp4Path,
      srtPath: srtPath || null,
      posterPath: posterPath || null,
      posterTime: posterMs / 1000,
      captions: cues.map((c, i) => ({ index: i + 1, start: c.start / 1000, end: c.end / 1000, text: c.text })),
      markers: markers.map((m) => ({ name: m.name, time: toVideoMs(m.t) / 1000 })),
      recordSeconds: recordMs / 1000,
      encodeSeconds: encodeMs / 1000,
      framesDir: keepFrames ? cap.dir : null,
      ...(debugFrames ? { frameLog: cap.log } : {}),
    };
    log(`done: ${result.duration.toFixed(2)} s, ${N} frames (${cap.received} captured), encode ${result.encodeSeconds.toFixed(1)} s`);
    return result;
  }
  return rec;
}

/* ------------------------------------------------------------------------------------------------ */
/* ffprobe / concat helpers                                                                          */
/* ------------------------------------------------------------------------------------------------ */

/** ffprobe a video: { width, height, fps, duration, frames, codec, pixFmt, hasAudio }. */
export async function probeVideo(file, { ffprobePath = 'ffprobe' } = {}) {
  const { stdout } = await run(ffprobePath, ['-v', 'error', '-count_frames', '-show_entries',
    'stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,nb_read_frames,pix_fmt,duration:format=duration',
    '-of', 'json', file]);
  const j = JSON.parse(stdout);
  const v = (j.streams || []).find((s) => s.codec_type === 'video') || {};
  const [n, d] = String(v.r_frame_rate || '0/1').split('/').map(Number);
  return {
    width: v.width, height: v.height, fps: d ? n / d : 0, codec: v.codec_name, pixFmt: v.pix_fmt,
    duration: Number(j.format?.duration ?? v.duration ?? 0), frames: Number(v.nb_read_frames ?? 0),
    hasAudio: (j.streams || []).some((s) => s.codec_type === 'audio'),
  };
}

/**
 * Concatenate separately recorded clips into one MP4 (re-encoded, H.264/yuv420p, constant fps).
 * inputs: array of paths or { path, srt } objects. Options:
 *   fps (30), crf (18), preset ('slow'), width/height (default: first input),
 *   transition: 'none' | 'fade' | any ffmpeg xfade name (e.g. 'fadeblack', 'smoothleft'), transitionDuration (0.5 s),
 *   srtPath: write merged captions (from inputs' srt files) re-timed to the output.
 * Returns { output, duration, srtPath }.
 */
export async function concatVideos(inputs, output, opts = {}) {
  const { fps = 30, crf = 18, preset = 'slow', transition = 'none', transitionDuration = 0.5, ffmpegPath = 'ffmpeg', ffprobePath = 'ffprobe' } = opts;
  const items = inputs.map((x) => (typeof x === 'string' ? { path: x } : x));
  if (!items.length) throw new Error('concatVideos: no inputs');
  const probes = [];
  for (const it of items) probes.push(await probeVideo(it.path, { ffprobePath }));
  const W = even(opts.width || probes[0].width);
  const H = even(opts.height || probes[0].height);
  const useX = transition && transition !== 'none' && items.length > 1;
  const td = useX ? Math.min(transitionDuration, ...probes.map((p) => p.duration / 2 - 0.05)) : 0;
  const allAudio = probes.every((p) => p.hasAudio);
  const args = ['-y', '-hide_banner', '-loglevel', 'error'];
  items.forEach((it) => args.push('-i', it.path));
  const f = [];
  items.forEach((_, i) => {
    f.push(`[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,`
      + `setsar=1,fps=${fps},format=yuv420p,settb=AVTB,setpts=PTS-STARTPTS[v${i}]`);
    if (allAudio) f.push(`[${i}:a]aresample=48000,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS[a${i}]`);
  });
  const offsets = [0];
  let vOut;
  let aOut = null;
  if (useX) {
    let prev = 'v0';
    let acc = probes[0].duration;
    for (let i = 1; i < items.length; i++) {
      const off = acc - td;
      offsets.push(off);
      const label = i === items.length - 1 ? 'vout' : `x${i}`;
      f.push(`[${prev}][v${i}]xfade=transition=${transition}:duration=${td.toFixed(3)}:offset=${off.toFixed(3)}[${label}]`);
      prev = label;
      acc = off + probes[i].duration;
    }
    vOut = 'vout';
    if (allAudio) {
      let pa = 'a0';
      for (let i = 1; i < items.length; i++) {
        const label = i === items.length - 1 ? 'aout' : `ax${i}`;
        f.push(`[${pa}][a${i}]acrossfade=d=${td.toFixed(3)}[${label}]`);
        pa = label;
      }
      aOut = 'aout';
    }
  } else {
    let acc = 0;
    for (let i = 1; i < items.length; i++) { acc += probes[i - 1].duration; offsets.push(acc); }
    const ins = items.map((_, i) => (allAudio ? `[v${i}][a${i}]` : `[v${i}]`)).join('');
    f.push(`${ins}concat=n=${items.length}:v=1:a=${allAudio ? 1 : 0}[vout]${allAudio ? '[aout]' : ''}`);
    vOut = 'vout';
    if (allAudio) aOut = 'aout';
  }
  args.push('-filter_complex', f.join(';'), '-map', `[${vOut}]`);
  if (aOut) args.push('-map', `[${aOut}]`, '-c:a', 'aac', '-b:a', '192k');
  else args.push('-an');
  args.push('-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-profile:v', 'high', '-pix_fmt', 'yuv420p',
    '-g', String(fps * 2), '-r', String(fps), '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-color_range', 'tv', '-movflags', '+faststart', path.resolve(output));
  await fsp.mkdir(path.dirname(path.resolve(output)), { recursive: true });
  await run(ffmpegPath, args);

  let srtOut = null;
  if (opts.srtPath) {
    const cues = [];
    for (let i = 0; i < items.length; i++) {
      if (!items[i].srt) continue;
      const txt = await fsp.readFile(items[i].srt, 'utf8').catch(() => '');
      for (const block of txt.replace(/\r/g, '').split(/\n\n+/)) {
        const lines = block.trim().split('\n');
        const ti = lines.findIndex((l) => l.includes('-->'));
        if (ti < 0) continue;
        const [a, b] = lines[ti].split('-->');
        cues.push({ start: parseSrtTime(a) + offsets[i] * 1000, end: parseSrtTime(b) + offsets[i] * 1000, text: lines.slice(ti + 1).join('\n') });
      }
    }
    cues.sort((x, y) => x.start - y.start);
    srtOut = path.resolve(opts.srtPath);
    await fsp.writeFile(srtOut, buildSrt(cues), 'utf8');
  }
  const p = await probeVideo(path.resolve(output), { ffprobePath });
  return { output: path.resolve(output), duration: p.duration, srtPath: srtOut };
}
