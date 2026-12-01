#!/usr/bin/env node
/**
 * Zero-dependency static file server for local development.
 *
 *   node tools/serve.mjs [port=8080] [basePath=/]
 *
 * Serves the project root with correct MIME types and `Cache-Control: no-store`, maps directories
 * to index.html and returns 404 for missing files. Listens on 127.0.0.1 by default; set HOST=0.0.0.0
 * to test from a phone on the same network.
 *
 * basePath mimics GitHub Pages project sites: `node tools/serve.mjs 8080 heatwise` serves the app
 * at http://localhost:8080/heatwise/ and nothing else, so any root-absolute URL (/js/...) shows up
 * as a 404 instead of silently working. (Leave out the leading slash in Git Bash, which would
 * otherwise rewrite '/heatwise/' into a Windows path.)
 */
import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number.parseInt(process.argv[2] ?? process.env.PORT ?? '8080', 10);
const HOST = process.env.HOST || '127.0.0.1';
const BASE = normalizeBase(process.argv[3] ?? process.env.BASE_PATH ?? '/');

/** 'heatwise', '/heatwise' or '/heatwise/' → '/heatwise/'; '' or '/' → '/'. */
function normalizeBase(value) {
  const trimmed = String(value).trim().replace(/^\/+|\/+$/g, '');
  if (trimmed && !/^[\w.-]+(\/[\w.-]+)*$/.test(trimmed)) {
    console.error(`Invalid base path "${value}". Use something like: node tools/serve.mjs 8080 heatwise`);
    process.exit(1);
  }
  return trimmed ? `/${trimmed}/` : '/';
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.ics': 'text/calendar; charset=utf-8',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

/** Send a small plain-text response. */
function sendText(res, status, message, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(`${message}\n`);
}

/** Resolve a URL path to a file inside ROOT, or null if it escapes the root. */
function resolveSafe(urlPath) {
  const filePath = path.resolve(ROOT, `.${urlPath}`);
  return filePath === ROOT || filePath.startsWith(ROOT + path.sep) ? filePath : null;
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendText(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    let sitePath = url.pathname;
    if (BASE !== '/') {
      // Like GitHub Pages: '/' and '/heatwise' lead to '/heatwise/'; nothing outside the base exists.
      if (sitePath === '/' || `${sitePath}/` === BASE) {
        res.writeHead(301, { Location: `${BASE}${url.search}`, 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      if (!sitePath.startsWith(BASE)) {
        sendText(res, 404, `Not found: ${url.pathname} (this server only serves ${BASE})`);
        return;
      }
      sitePath = `/${sitePath.slice(BASE.length)}`;
    }
    let urlPath;
    try {
      urlPath = decodeURIComponent(sitePath);
    } catch {
      sendText(res, 400, 'Bad request');
      return;
    }
    let filePath = urlPath.includes('\0') ? null : resolveSafe(urlPath);
    if (!filePath) {
      sendText(res, 403, 'Forbidden');
      return;
    }

    let info = await stat(filePath).catch(() => null);
    if (info?.isDirectory()) {
      if (!url.pathname.endsWith('/')) {
        res.writeHead(301, { Location: `${url.pathname}/${url.search}`, 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      filePath = path.join(filePath, 'index.html');
      info = await stat(filePath).catch(() => null);
    }
    if (!info?.isFile()) {
      sendText(res, 404, `Not found: ${url.pathname}`);
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      // Extensionless files (LICENSE, .nojekyll) are plain text
      'Content-Type': MIME_TYPES[ext] ?? (ext ? 'application/octet-stream' : 'text/plain; charset=utf-8'),
      'Content-Length': info.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) sendText(res, 500, 'Server error');
    else res.destroy();
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use. Try: node tools/serve.mjs ${PORT + 1}`);
  else console.error(err);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const shown = HOST === '127.0.0.1' || HOST === '0.0.0.0' ? 'localhost' : HOST;
  console.log(`HeatWise is running at http://${shown}:${PORT}${BASE}  (press Ctrl+C to stop)`);
});

// Exit cleanly on Ctrl+C / when a test harness stops the server.
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
