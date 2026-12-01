/**
 * Tests for js/ics.js — RFC 5545 calendar files (run with `node --test`).
 * Covers: CRLF line endings, UTC date-times, text escaping, folding at 75 octets (including
 * multi-byte characters), VALARM reminders, UIDs and invalid input.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildICS, icsDate, escapeICSText, foldICSLine, icsFilename } from '../js/ics.js';

const NOW = Date.UTC(2026, 11, 1, 5, 30, 0); // 2026-12-01 05:30:00 UTC
const HOUR = 3600 * 1000;

const sampleEvent = (extra = {}) => ({
  uid: 'walk-2026-12-01',
  title: 'Walk',
  description: 'Safest time for a walk.',
  startTs: Date.UTC(2026, 11, 1, 20, 30),
  endTs: Date.UTC(2026, 11, 1, 21, 30),
  location: 'Alice Springs',
  ...extra,
});

/** Physical lines of a calendar (without the final empty string after the last CRLF). */
const physicalLines = (text) => text.split('\r\n').slice(0, -1);

/** Undo folding (RFC 5545 §3.1): remove every CRLF followed by one space. */
const unfold = (text) => text.replace(/\r\n /g, '');

/** Content lines after unfolding. */
const contentLines = (text) => physicalLines(unfold(text));

test('icsDate writes UTC date-times as YYYYMMDDTHHMMSSZ', () => {
  assert.equal(icsDate(NOW), '20261201T053000Z');
  assert.equal(icsDate(Date.UTC(2021, 5, 28, 23, 0, 7)), '20210628T230007Z');
  assert.equal(icsDate(Date.UTC(1999, 0, 2, 3, 4, 5)), '19990102T030405Z');
  assert.equal(icsDate(NaN), '');
  assert.equal(icsDate(null), '');
  assert.equal(icsDate(8.65e15), ''); // beyond what a Date can hold
});

test('every line ends with CRLF and there are no bare line feeds or carriage returns', () => {
  const text = buildICS([sampleEvent({ description: 'Line one\nLine two\r\nLine three\rLine four' })], { now: NOW });
  assert.ok(text.endsWith('\r\n'), 'file ends with CRLF');
  assert.equal(text.replace(/\r\n/g, '').includes('\n'), false, 'no bare LF');
  assert.equal(text.replace(/\r\n/g, '').includes('\r'), false, 'no bare CR');
  assert.equal(text.split('\r\n').at(-1), '', 'nothing after the last CRLF');
});

test('calendar structure: VCALENDAR wrapper with version, product id and one VEVENT per event', () => {
  const text = buildICS([sampleEvent(), sampleEvent({ uid: 'second' })], { now: NOW });
  const lines = contentLines(text);
  assert.equal(lines[0], 'BEGIN:VCALENDAR');
  assert.equal(lines.at(-1), 'END:VCALENDAR');
  assert.ok(lines.includes('VERSION:2.0'));
  assert.ok(lines.some((l) => l.startsWith('PRODID:')));
  assert.ok(lines.includes('CALSCALE:GREGORIAN'));
  assert.ok(lines.includes('METHOD:PUBLISH'));
  assert.equal(lines.filter((l) => l === 'BEGIN:VEVENT').length, 2);
  assert.equal(lines.filter((l) => l === 'END:VEVENT').length, 2);
});

test('event times are UTC, DTSTAMP comes from options.now', () => {
  const lines = contentLines(buildICS([sampleEvent()], { now: NOW }));
  assert.ok(lines.includes('DTSTART:20261201T203000Z'));
  assert.ok(lines.includes('DTEND:20261201T213000Z'));
  assert.ok(lines.includes('DTSTAMP:20261201T053000Z'));
  for (const line of lines.filter((l) => /^(DTSTART|DTEND|DTSTAMP):/.test(l))) {
    assert.match(line, /:\d{8}T\d{6}Z$/, `${line} is a UTC date-time`);
  }
});

test('a missing or earlier end time becomes one hour after the start', () => {
  const start = Date.UTC(2026, 11, 3, 0, 0);
  for (const endTs of [undefined, null, start, start - HOUR]) {
    const lines = contentLines(buildICS([{ title: 'x', startTs: start, endTs }], { now: NOW }));
    assert.ok(lines.includes('DTSTART:20261203T000000Z'));
    assert.ok(lines.includes('DTEND:20261203T010000Z'), `endTs=${endTs}`);
  }
});

test('text escaping: backslash, semicolon, comma and line breaks', () => {
  assert.equal(escapeICSText('a\\b'), 'a\\\\b');
  assert.equal(escapeICSText('a;b'), 'a\\;b');
  assert.equal(escapeICSText('a,b'), 'a\\,b');
  assert.equal(escapeICSText('a\nb'), 'a\\nb');
  assert.equal(escapeICSText('a\r\nb'), 'a\\nb', 'CRLF becomes a single \\n');
  assert.equal(escapeICSText('a\rb'), 'a\\nb');
  assert.equal(escapeICSText('Time: 6:00'), 'Time: 6:00', 'colons need no escaping');
  assert.equal(escapeICSText('tab\there'), 'tab\there', 'tabs are allowed');
  assert.equal(escapeICSText('bell\u0007'), 'bell', 'other control characters are dropped');
  assert.equal(escapeICSText(null), '');
  // Backslashes are escaped first, so an escape sequence is never escaped twice.
  assert.equal(escapeICSText('\\n'), '\\\\n');

  const lines = contentLines(buildICS([sampleEvent({
    title: 'Walk, then rest; drink water \\ stay cool',
    description: 'Line 1\nLine 2',
    location: 'Library, 12 Main St; level 2',
  })], { now: NOW }));
  assert.ok(lines.includes('SUMMARY:Walk\\, then rest\\; drink water \\\\ stay cool'));
  assert.ok(lines.includes('DESCRIPTION:Line 1\\nLine 2'));
  assert.ok(lines.includes('LOCATION:Library\\, 12 Main St\\; level 2'));
});

test('lines longer than 75 octets are folded with CRLF + one space, and unfold to the original', () => {
  const description = 'Best time for a walk in Alice Springs. '.repeat(12).trim();
  const text = buildICS([sampleEvent({ description })], { now: NOW });
  for (const line of physicalLines(text)) {
    assert.ok(Buffer.byteLength(line, 'utf8') <= 75, `line too long (${Buffer.byteLength(line, 'utf8')}): ${line}`);
  }
  const folded = physicalLines(text).filter((l) => l.startsWith(' '));
  assert.ok(folded.length >= 5, 'the long description was folded');
  assert.ok(contentLines(text).includes(`DESCRIPTION:${escapeICSText(description)}`), 'unfolds to the original');
});

test('folding boundary: exactly 75 octets stays on one line, 76 octets folds', () => {
  const line75 = `X:${'a'.repeat(73)}`;
  assert.equal(Buffer.byteLength(line75), 75);
  assert.equal(foldICSLine(line75), line75);
  const line76 = `X:${'a'.repeat(74)}`;
  assert.equal(foldICSLine(line76), `X:${'a'.repeat(73)}\r\n a`);
  // Continuation lines hold 74 octets of content after their leading space.
  const long = `X:${'b'.repeat(73 + 74 + 5)}`;
  const parts = foldICSLine(long).split('\r\n');
  assert.deepEqual(parts.map((p) => Buffer.byteLength(p)), [75, 75, 6]);
  assert.ok(parts.slice(1).every((p) => p.startsWith(' ') && !p.startsWith('  ')));
});

test('folding never splits a multi-byte UTF-8 character', () => {
  // ° and – are 2 and 3 bytes; the emoji is 4 bytes (a surrogate pair in JavaScript).
  const description = 'Feels like 41°C – stay cool ☀️ 🥵 '.repeat(10);
  const text = buildICS([sampleEvent({ title: '🌡️ Heat check – 41°C', description })], { now: NOW });
  const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  for (const line of physicalLines(text)) {
    assert.ok(Buffer.byteLength(line, 'utf8') <= 75, `too long: ${line}`);
    assert.equal(loneSurrogate.test(line), false, `split surrogate pair in: ${line}`);
    // Encoding then decoding a line must give it back unchanged (no broken sequences).
    assert.equal(Buffer.from(line, 'utf8').toString('utf8'), line);
  }
  assert.ok(contentLines(text).includes(`DESCRIPTION:${escapeICSText(description)}`));
  assert.ok(contentLines(text).includes('SUMMARY:🌡️ Heat check – 41°C'));
});

test('folding works on characters that end exactly at the boundary', () => {
  // 'X:' (2 bytes) + 24 × '€' (3 bytes each = 72) = 74 bytes; one more '€' would make 77.
  const line = `X:${'€'.repeat(25)}`;
  const parts = foldICSLine(line).split('\r\n');
  assert.equal(parts[0], `X:${'€'.repeat(24)}`);
  assert.equal(parts[1], ' €');
  assert.ok(parts.every((p) => Buffer.byteLength(p) <= 75));
});

test('VALARM: added for alarmMinutes, with ACTION, DESCRIPTION and a negative TRIGGER', () => {
  const lines = contentLines(buildICS([sampleEvent({ alarmMinutes: 15 })], { now: NOW }));
  const begin = lines.indexOf('BEGIN:VALARM');
  const end = lines.indexOf('END:VALARM');
  assert.ok(begin > lines.indexOf('BEGIN:VEVENT') && end < lines.indexOf('END:VEVENT'), 'alarm sits inside the event');
  const alarm = lines.slice(begin, end + 1);
  assert.ok(alarm.includes('ACTION:DISPLAY'));
  assert.ok(alarm.includes('TRIGGER:-PT15M'));
  assert.ok(alarm.includes('DESCRIPTION:Walk'));
});

test('VALARM: 0 minutes alarms at the start; missing or invalid values add no alarm', () => {
  const at = contentLines(buildICS([sampleEvent({ alarmMinutes: 0 })], { now: NOW }));
  assert.ok(at.includes('TRIGGER:PT0M'));
  const early = contentLines(buildICS([sampleEvent({ alarmMinutes: 90 })], { now: NOW }));
  assert.ok(early.includes('TRIGGER:-PT90M'));
  for (const alarmMinutes of [undefined, null, '', 'soon', NaN, false]) {
    const text = buildICS([sampleEvent({ alarmMinutes })], { now: NOW });
    assert.equal(text.includes('BEGIN:VALARM'), false, `alarmMinutes=${String(alarmMinutes)}`);
  }
  const negative = contentLines(buildICS([sampleEvent({ alarmMinutes: -10 })], { now: NOW }));
  assert.ok(negative.includes('TRIGGER:PT0M'), 'a negative value is clamped to the start time');
});

test('UIDs are kept, made safe and unique', () => {
  const lines = contentLines(buildICS([
    sampleEvent({ uid: 'checkin-p1-2026-12-01-1000' }),
    sampleEvent({ uid: 'odd uid; with, spaces\nand lines' }),
    sampleEvent({ uid: 'already@example.org' }),
    sampleEvent({ uid: '' }),
    sampleEvent({ uid: undefined }),
  ], { now: NOW }));
  const uids = lines.filter((l) => l.startsWith('UID:')).map((l) => l.slice(4));
  assert.equal(uids[0], 'checkin-p1-2026-12-01-1000@heatwise');
  assert.match(uids[1], /^[A-Za-z0-9@._-]+$/);
  assert.equal(uids[2], 'already@example.org');
  assert.equal(new Set(uids).size, uids.length, 'all UIDs differ');
});

test('optional fields: location, URL (http/https only) and TRANSP', () => {
  const lines = contentLines(buildICS([
    sampleEvent({ url: 'https://example.org/heatwise/#/plan', transparent: true }),
    sampleEvent({ uid: 'b', url: 'javascript:alert(1)', location: '' }),
  ], { now: NOW }));
  assert.ok(lines.includes('URL:https://example.org/heatwise/#/plan'));
  assert.equal(lines.filter((l) => l.startsWith('URL:')).length, 1, 'non-web URLs are dropped');
  assert.ok(lines.includes('TRANSP:TRANSPARENT'));
  assert.ok(lines.includes('TRANSP:OPAQUE'));
  assert.equal(lines.filter((l) => l.startsWith('LOCATION:')).length, 1, 'empty location is omitted');
});

test('invalid events are skipped and an empty list still makes a valid calendar', () => {
  const text = buildICS([null, {}, { title: 'no start' }, { title: 'bad', startTs: 'tomorrow' }, sampleEvent()], { now: NOW });
  assert.equal(contentLines(text).filter((l) => l === 'BEGIN:VEVENT').length, 1);
  const empty = buildICS([], { now: NOW });
  assert.equal(empty, 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//HeatWise//Heat safety planner//EN\r\nCALSCALE:GREGORIAN\r\nMETHOD:PUBLISH\r\nEND:VCALENDAR\r\n');
  assert.equal(buildICS(undefined, { now: NOW }), empty);
  const untitled = contentLines(buildICS([{ startTs: NOW }], { now: NOW }));
  assert.ok(untitled.includes('SUMMARY:HeatWise reminder'));
});

test('icsFilename makes a safe .ics file name', () => {
  assert.equal(icsFilename('HeatWise walk Tue 6 am'), 'heatwise-walk-tue-6-am.ics');
  assert.equal(icsFilename('Check-ins: Zoë & José'), 'check-ins-zoe-jose.ics');
  assert.equal(icsFilename('plan.ics'), 'plan.ics');
  assert.equal(icsFilename(''), 'heatwise.ics');
  assert.equal(icsFilename('../../etc/passwd'), 'etc-passwd.ics');
});
