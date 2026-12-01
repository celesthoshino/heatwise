/**
 * Service worker precache checks (sw.js).
 *
 * HeatWise works offline because sw.js downloads every app file when it installs. If a file is
 * renamed or added without updating PRECACHE_URLS, the app silently breaks offline, so these tests:
 *   1. check that every precached path exists on disk, and
 *   2. check that every shipped app file (html, css, js, json, icons, manifest) is precached.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Folders and top-level files that are deployed to GitHub Pages and used by the app. */
const SHIPPED_DIRS = ['css', 'js', 'data', 'assets'];
const SHIPPED_TOP_FILES = ['index.html', 'manifest.webmanifest'];
const SHIPPED_EXTENSIONS = new Set(['.html', '.css', '.js', '.json', '.svg', '.png', '.webp', '.ico', '.webmanifest']);

/**
 * Files that are deployed but deliberately NOT precached: the 1200×630 social-preview image is only
 * fetched by link-preview crawlers (og:image), so making every visitor download it would waste data.
 */
const NOT_PRECACHED = new Set(['./assets/og-image.png']);

/**
 * Run sw.js in a sandbox (with a fake `self`) and read its VERSION and PRECACHE_URLS.
 * @returns {{ VERSION: string, PRECACHE_URLS: string[], listeners: Record<string, Function> }}
 */
function loadServiceWorker() {
  const listeners = {};
  const sandbox = {
    self: {
      addEventListener: (type, handler) => { listeners[type] = handler; },
      registration: { scope: 'https://example.github.io/heatwise/' },
      location: { origin: 'https://example.github.io' },
    },
    URL,
  };
  vm.createContext(sandbox);
  const source = readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  // Top-level consts are visible to code appended to the same script.
  vm.runInContext(`${source}\n;globalThis.__sw = { VERSION, PRECACHE_URLS: [...PRECACHE_URLS] };`, sandbox, { filename: 'sw.js' });
  return { ...sandbox.__sw, listeners };
}

/** All files under a folder, as './relative/paths' with forward slashes. */
function listFiles(dir) {
  const out = [];
  for (const name of readdirSync(path.join(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    if (statSync(path.join(ROOT, rel)).isDirectory()) out.push(...listFiles(rel));
    else out.push(`./${rel}`);
  }
  return out;
}

/** Every file the deployed app ships (and so must work offline). */
function shippedFiles() {
  const files = [...SHIPPED_TOP_FILES.map((f) => `./${f}`), ...SHIPPED_DIRS.flatMap(listFiles)];
  return files
    .filter((file) => SHIPPED_EXTENSIONS.has(path.extname(file).toLowerCase()) && !NOT_PRECACHED.has(file))
    .sort();
}

const sw = loadServiceWorker();
const precached = new Set(sw.PRECACHE_URLS);

test('sw.js registers install, activate and fetch handlers and has a versioned cache name', () => {
  assert.equal(typeof sw.listeners.install, 'function');
  assert.equal(typeof sw.listeners.activate, 'function');
  assert.equal(typeof sw.listeners.fetch, 'function');
  assert.match(sw.VERSION, /^heatwise-v\d+\.\d+\.\d+/);
});

test('every precached path is relative, unique and exists on disk', () => {
  assert.ok(sw.PRECACHE_URLS.length > 0, 'PRECACHE_URLS is empty');
  assert.equal(precached.size, sw.PRECACHE_URLS.length, 'PRECACHE_URLS has duplicates');
  for (const url of sw.PRECACHE_URLS) {
    assert.ok(url.startsWith('./'), `${url} must start with ./ so it works under a GitHub Pages sub-path`);
    assert.ok(!url.includes('..'), `${url} must stay inside the app folder`);
    const file = url === './' ? 'index.html' : url.slice(2);
    assert.ok(existsSync(path.join(ROOT, file)) && statSync(path.join(ROOT, file)).isFile(), `precached file is missing: ${url}`);
  }
});

test('the app root and index.html are both precached (offline navigation fallback)', () => {
  assert.ok(precached.has('./'), './ is not precached');
  assert.ok(precached.has('./index.html'), './index.html is not precached');
});

test('every shipped app file (html, css, js, json, icons, manifest) is precached', () => {
  const missing = shippedFiles().filter((file) => !precached.has(file));
  assert.deepEqual(missing, [], `add these to PRECACHE_URLS in sw.js:\n  ${missing.join('\n  ')}`);
});

test('every local file referenced by index.html exists and is precached', () => {
  const htmlSource = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const refs = [...htmlSource.matchAll(/\s(?:href|src|content)="(\.\/[^"#?]+)"/g)].map((m) => m[1]);
  assert.ok(refs.length > 10, 'expected index.html to reference its scripts, styles and icons');
  for (const ref of refs) {
    assert.ok(!ref.startsWith('/'), `${ref} must be relative`);
    if (ref === './') continue;
    assert.ok(existsSync(path.join(ROOT, ref)), `index.html references a missing file: ${ref}`);
    if (NOT_PRECACHED.has(ref)) continue;
    assert.ok(precached.has(ref), `index.html uses ${ref} but sw.js does not precache it`);
  }
});

test('every icon in the web app manifest exists and is precached', () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, 'manifest.webmanifest'), 'utf8'));
  const sources = [...(manifest.icons ?? []), ...(manifest.shortcuts ?? []).flatMap((s) => s.icons ?? [])].map((i) => i.src);
  assert.ok(sources.length >= 4, 'manifest should list the PNG and SVG icons');
  for (const src of sources) {
    const rel = src.startsWith('./') ? src : `./${src}`;
    assert.ok(!src.startsWith('/'), `manifest icon ${src} must be relative`);
    assert.ok(existsSync(path.join(ROOT, rel)), `manifest icon is missing: ${src}`);
    assert.ok(precached.has(rel), `manifest icon ${src} is not precached`);
  }
});
