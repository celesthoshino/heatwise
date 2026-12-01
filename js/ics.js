/**
 * HeatWise · ics.js — calendar files (.ics, RFC 5545) for planned activities and check-in reminders.
 *
 * Every calendar app (Google, Apple, Outlook) can import an .ics file, so HeatWise needs no account,
 * no server and no calendar permission: it builds the text and hands it to the user as a download.
 *
 * The rules that matter (RFC 5545):
 *  - Lines end with CRLF ("\r\n").
 *  - Times are written in UTC: 20261201T053000Z. Calendars convert them to the viewer's zone.
 *  - In text values, backslash, semicolon and comma are escaped, and line breaks become "\n".
 *  - Lines longer than 75 octets (bytes, not characters) are "folded": split, with each continuation
 *    line starting with one space. We never split a multi-byte UTF-8 character.
 *  - A VALARM inside the event asks the calendar to show a reminder before it starts.
 *
 * buildICS() is pure (it works in Node, see tests/ics.test.js); downloadICS() needs a browser.
 */
import { downloadFile } from './ui.js';

const CRLF = '\r\n';
const MAX_LINE_OCTETS = 75;
const DEFAULT_PRODID = '-//HeatWise//Heat safety planner//EN';
const DEFAULT_DURATION_MS = 60 * 60 * 1000;
const MAX_ALARM_MINUTES = 7 * 24 * 60; // a week before is the earliest reminder we write

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Format a timestamp as an RFC 5545 UTC date-time: 'YYYYMMDDTHHMMSSZ'.
 * @param {number} ts epoch milliseconds
 * @returns {string} e.g. '20261201T053000Z' ('' for an invalid timestamp)
 */
export function icsDate(ts) {
  const date = new Date(ts);
  if (!isNum(ts) || Number.isNaN(date.getTime())) return '';
  return `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}`
    + `T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}Z`;
}

/**
 * Escape a TEXT value: \ → \\, ; → \;, , → \, and any line break → \n.
 * Other control characters (which RFC 5545 does not allow in text) are removed.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeICSText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, ''); // control characters (tab is allowed)
}

/** Number of bytes a single code point takes in UTF-8. */
function utf8Length(char) {
  const cp = char.codePointAt(0);
  if (cp < 0x80) return 1;
  if (cp < 0x800) return 2;
  if (cp < 0x10000) return 3;
  return 4;
}

/**
 * Fold one content line so no physical line is longer than 75 octets (excluding the CRLF).
 * Continuation lines start with a single space, which counts towards their 75 octets.
 * Splits only between characters, so multi-byte UTF-8 sequences (°, –, emoji) stay whole.
 * @param {string} line an unfolded content line, e.g. 'DESCRIPTION:…'
 * @returns {string} the folded line (parts joined by CRLF + space)
 */
export function foldICSLine(line) {
  const parts = [];
  let current = '';
  let octets = 0;
  for (const char of String(line)) { // for…of walks whole code points (surrogate pairs stay together)
    const size = utf8Length(char);
    if (octets + size > MAX_LINE_OCTETS) {
      parts.push(current);
      current = ' ';
      octets = 1;
    }
    current += char;
    octets += size;
  }
  parts.push(current);
  return parts.join(CRLF); // continuation parts already begin with their single space
}

/** A UID made of safe characters only, unique-ish when the caller gives none. */
function cleanUid(uid, index, stamp) {
  const base = String(uid ?? '').trim().replace(/[^A-Za-z0-9@._-]+/g, '-').slice(0, 180);
  if (base) return base.includes('@') ? base : `${base}@heatwise`;
  return `event-${stamp}-${index}@heatwise`;
}

/** Whole minutes for an alarm, or null for "no alarm". */
function alarmMinutesOf(value) {
  if (value === null || value === undefined || value === '' || value === false) return null;
  const minutes = Math.round(Number(value));
  if (!Number.isFinite(minutes)) return null;
  return Math.min(MAX_ALARM_MINUTES, Math.max(0, minutes));
}

/** The lines of one VEVENT (unfolded), or [] when the event has no valid start time. */
function eventLines(event, index, stampText, stampMs) {
  const start = Number(event?.startTs);
  if (!isNum(start) || !icsDate(start)) return [];
  const endRaw = Number(event?.endTs);
  const end = isNum(endRaw) && endRaw > start ? endRaw : start + DEFAULT_DURATION_MS;
  const title = String(event.title ?? '').trim() || 'HeatWise reminder';

  const lines = [
    'BEGIN:VEVENT',
    `UID:${cleanUid(event.uid, index, stampMs)}`,
    `DTSTAMP:${stampText}`,
    `DTSTART:${icsDate(start)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${escapeICSText(title)}`,
  ];
  if (event.description) lines.push(`DESCRIPTION:${escapeICSText(event.description)}`);
  if (event.location) lines.push(`LOCATION:${escapeICSText(event.location)}`);
  if (event.url && /^https?:\/\//i.test(String(event.url))) lines.push(`URL:${String(event.url).replace(/[\r\n]/g, '')}`);
  // Reminders should not show the person as busy; planned activities should.
  lines.push(`TRANSP:${event.transparent ? 'TRANSPARENT' : 'OPAQUE'}`);

  const alarm = alarmMinutesOf(event.alarmMinutes);
  if (alarm !== null) {
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escapeICSText(title)}`,
      `TRIGGER:${alarm === 0 ? 'PT0M' : `-PT${alarm}M`}`,
      'END:VALARM',
    );
  }
  lines.push('END:VEVENT');
  return lines;
}

/**
 * Build an iCalendar (.ics) file.
 *
 * @param {Array<{ uid?: string, title: string, description?: string, startTs: number, endTs?: number,
 *   location?: string, alarmMinutes?: number|null, url?: string, transparent?: boolean }>} events
 *   startTs/endTs are epoch ms. A missing or earlier endTs means one hour. alarmMinutes adds a reminder
 *   that many minutes before the start (0 = at the start; null/undefined = no reminder).
 *   Events without a valid startTs are skipped.
 * @param {{ now?: number, prodId?: string }} [options] now sets DTSTAMP (handy for tests)
 * @returns {string} the calendar text, CRLF line endings, folded at 75 octets
 */
export function buildICS(events, { now = Date.now(), prodId = DEFAULT_PRODID } = {}) {
  const stampMs = isNum(now) ? now : Date.now();
  const stampText = icsDate(stampMs);
  const list = Array.isArray(events) ? events : [];
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${String(prodId).replace(/[\r\n]/g, '')}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
  ];
  list.forEach((event, index) => lines.push(...eventLines(event, index, stampText, stampMs)));
  lines.push('END:VCALENDAR');
  return lines.map(foldICSLine).join(CRLF) + CRLF;
}

/**
 * A safe file name for a download: lower case, letters/digits/dashes, ending in .ics.
 * @param {string} name e.g. 'HeatWise walk Tue 6 am'
 * @returns {string} e.g. 'heatwise-walk-tue-6-am.ics'
 */
export function icsFilename(name) {
  const base = String(name ?? '')
    .toLowerCase()
    .replace(/\.ics$/, '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `${base || 'heatwise'}.ics`;
}

/**
 * Build an .ics file and offer it as a download (the user's calendar app opens or imports it).
 * @param {string} filename e.g. 'heatwise-walk.ics' (cleaned with icsFilename)
 * @param {Array<object>} events see buildICS
 * @param {{ now?: number, prodId?: string }} [options]
 * @returns {boolean} true when the download started
 */
export function downloadICS(filename, events, options = {}) {
  try {
    const text = buildICS(events, options);
    return downloadFile(icsFilename(filename), text, 'text/calendar');
  } catch (err) {
    console.warn('HeatWise: could not create the calendar file', err);
    return false;
  }
}
