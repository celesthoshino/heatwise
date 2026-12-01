import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  IMPERIAL_COUNTRIES, MISSING, resolveUnits, localParts, makeFormatter, shiftDateKey, isValidTimeZone,
} from '../js/format.js';

const LA = 'America/Los_Angeles';
const H = 3600 * 1000;

// Monday 28 June 2021, 16:00 in Los Angeles (PDT, UTC−7) = 23:00 UTC.
const MON_4PM_LA = Date.UTC(2021, 5, 28, 23);

test('IMPERIAL_COUNTRIES lists the °F countries', () => {
  for (const code of ['US', 'PR', 'LR', 'MM', 'BS', 'KY']) assert.ok(IMPERIAL_COUNTRIES.includes(code), code);
  assert.ok(!IMPERIAL_COUNTRIES.includes('GB'));
  assert.ok(!IMPERIAL_COUNTRIES.includes('CA'));
});

test('resolveUnits: explicit setting wins, auto follows the country', () => {
  assert.equal(resolveUnits('auto', 'US'), 'imperial');
  assert.equal(resolveUnits('auto', 'us'), 'imperial');
  assert.equal(resolveUnits('auto', 'GB'), 'metric');
  assert.equal(resolveUnits('auto', 'IN'), 'metric');
  assert.equal(resolveUnits('auto', null), 'metric');
  assert.equal(resolveUnits(undefined, 'US'), 'imperial');
  assert.equal(resolveUnits('metric', 'US'), 'metric');
  assert.equal(resolveUnits('imperial', 'DE'), 'imperial');
});

test('localParts gives wall-clock parts in the requested zone', () => {
  assert.deepEqual(localParts(MON_4PM_LA, LA), {
    year: 2021, month: 6, day: 28, hour: 16, minute: 0, weekday: 1, dateKey: '2021-06-28',
  });
  assert.deepEqual(localParts(MON_4PM_LA, 'UTC'), {
    year: 2021, month: 6, day: 28, hour: 23, minute: 0, weekday: 1, dateKey: '2021-06-28',
  });
  const midnight = localParts(Date.UTC(2021, 5, 29, 7), LA);
  assert.equal(midnight.hour, 0, 'midnight is hour 0, never 24');
  assert.equal(midnight.dateKey, '2021-06-29');
  assert.equal(localParts(Date.UTC(2021, 5, 29, 2, 30), LA).minute, 30);
});

test('localParts is safe with bad input', () => {
  assert.equal(localParts(null, LA), null);
  assert.equal(localParts(NaN, LA), null);
  assert.equal(localParts(1e20, LA), null);
  assert.equal(localParts(MON_4PM_LA, 'Not/AZone').hour, 23, 'unknown zone falls back to UTC');
  assert.equal(localParts(MON_4PM_LA).hour, 23, 'default zone is UTC');
});

test('time zones: Europe/London spring-forward (last Sunday of March 2026)', () => {
  // 29 March 2026: 01:00 GMT becomes 02:00 BST.
  const zone = 'Europe/London';
  assert.equal(localParts(Date.UTC(2026, 2, 29, 0, 30), zone).hour, 0);
  assert.equal(localParts(Date.UTC(2026, 2, 29, 1, 0), zone).hour, 2, 'clocks jump from 01:00 to 02:00');
  assert.equal(localParts(Date.UTC(2026, 2, 28, 12), zone).hour, 12, 'GMT before');
  assert.equal(localParts(Date.UTC(2026, 2, 30, 12), zone).hour, 13, 'BST after');

  const fmt = makeFormatter({ timeZone: zone });
  assert.equal(fmt.time(Date.UTC(2026, 2, 29, 1)), '02:00');
  assert.equal(fmt.timeRange(Date.UTC(2026, 2, 29, 0), Date.UTC(2026, 2, 29, 3)), '00:00–04:00');

  let hoursOnDstDay = 0;
  for (let ts = Date.UTC(2026, 2, 28, 12); ts < Date.UTC(2026, 2, 30, 12); ts += H) {
    if (localParts(ts, zone).dateKey === '2026-03-29') hoursOnDstDay++;
  }
  assert.equal(hoursOnDstDay, 23, 'the spring-forward day has 23 hours');
});

test('time zones: Europe/London fall-back repeats 01:00 (last Sunday of October 2026)', () => {
  const zone = 'Europe/London';
  assert.equal(localParts(Date.UTC(2026, 9, 25, 0), zone).hour, 1, '01:00 BST');
  assert.equal(localParts(Date.UTC(2026, 9, 25, 1), zone).hour, 1, '01:00 GMT');
  let hours = 0;
  for (let ts = Date.UTC(2026, 9, 24, 12); ts < Date.UTC(2026, 9, 26, 12); ts += H) {
    if (localParts(ts, zone).dateKey === '2026-10-25') hours++;
  }
  assert.equal(hours, 25);
});

test('time zones: fixed offsets (Asia/Singapore, America/Phoenix)', () => {
  const sg = localParts(Date.UTC(2026, 0, 1, 16), 'Asia/Singapore');
  assert.equal(sg.dateKey, '2026-01-02', 'UTC+8 crosses midnight');
  assert.equal(sg.hour, 0);
  assert.equal(localParts(Date.UTC(2026, 6, 1, 4), 'Asia/Singapore').hour, 12, 'no DST in July');

  // Phoenix stays on UTC−7 all year, unlike Denver.
  assert.equal(localParts(Date.UTC(2026, 0, 15, 19), 'America/Phoenix').hour, 12);
  assert.equal(localParts(Date.UTC(2026, 6, 15, 19), 'America/Phoenix').hour, 12);
  assert.equal(localParts(Date.UTC(2026, 6, 15, 19), 'America/Denver').hour, 13);

  const fmt = makeFormatter({ timeZone: 'Asia/Singapore', hour12: true });
  assert.equal(fmt.time(Date.UTC(2026, 6, 1, 6)), '2 pm');
});

test('temperatures: units, rounding, no negative zero, missing values', () => {
  const metric = makeFormatter();
  const imperial = makeFormatter({ units: 'imperial' });
  assert.equal(metric.temp(34), '34°C');
  assert.equal(metric.temp(34.5), '35°C');
  assert.equal(metric.temp(34.56, { decimals: 1 }), '34.6°C');
  assert.equal(metric.temp(34, { unit: false }), '34°');
  assert.equal(metric.temp(-0.3), '0°C');
  assert.equal(metric.temp(-5), '-5°C');
  assert.equal(imperial.temp(34), '93°F');
  assert.equal(imperial.temp(-40), '-40°F');
  assert.equal(imperial.temp(0, { unit: false }), '32°');
  assert.equal(metric.tempUnit, '°C');
  assert.equal(imperial.tempUnit, '°F');
  assert.equal(metric.tempNumber(34.4), 34);
  assert.equal(imperial.tempNumber(34), 93);
  assert.equal(imperial.tempNumber(null), null);
  assert.equal(metric.tempNumber(NaN), null);
  assert.equal(metric.tempDelta(3), '3°C');
  assert.equal(imperial.tempDelta(3), '5°F');
  assert.equal(imperial.tempDelta(3, { decimals: 1 }), '5.4°F');
});

test('speed, percent, volume and number', () => {
  const metric = makeFormatter();
  const imperial = makeFormatter({ units: 'imperial' });
  assert.equal(metric.speed(10 / 3.6), '10 km/h');
  assert.equal(imperial.speed(3.129), '7 mph');
  assert.equal(metric.percent(45.4), '45%');
  assert.equal(metric.volume(250), '250 ml');
  assert.equal(imperial.volume(250), '8 oz');
  assert.equal(imperial.volume(500), '17 oz');
  assert.equal(metric.number(1234.5, 1), '1,234.5');
  assert.equal(metric.number(3.14159, 2), '3.14');
  assert.equal(metric.number(-0.0001), '0');
  assert.equal(metric.number(484), '484');
});

test('12 h and 24 h clock times in the place time zone', () => {
  const f12 = makeFormatter({ hour12: true, timeZone: LA });
  const f24 = makeFormatter({ hour12: false, timeZone: LA });
  assert.equal(f12.time(MON_4PM_LA), '4 pm');
  assert.equal(f24.time(MON_4PM_LA), '16:00');
  assert.equal(f12.time(Date.UTC(2021, 5, 28, 21, 30)), '2:30 pm');
  assert.equal(f24.time(Date.UTC(2021, 5, 28, 21, 30)), '14:30');
  assert.equal(f12.time(Date.UTC(2021, 5, 29, 7)), '12 am', 'midnight');
  assert.equal(f12.time(Date.UTC(2021, 5, 28, 19)), '12 pm', 'noon');
  assert.equal(f12.hourShort(Date.UTC(2021, 5, 28, 21)), '2p');
  assert.equal(f12.hourShort(Date.UTC(2021, 5, 29, 7)), '12a');
  assert.equal(f24.hourShort(Date.UTC(2021, 5, 28, 21)), '14');
  assert.equal(f24.hourShort(Date.UTC(2021, 5, 29, 9)), '02');
  assert.equal(f12.hour12, true);
  assert.equal(f24.timeZone, LA);
});

test('time ranges use an en dash and share am/pm when they can', () => {
  const f12 = makeFormatter({ hour12: true, timeZone: LA });
  const f24 = makeFormatter({ timeZone: LA });
  const at = (h, m = 0) => Date.UTC(2021, 5, 28, h + 7, m); // local hour on 28 June (PDT)
  assert.equal(f12.timeRange(at(14), at(17)), '2–5 pm');
  assert.equal(f12.timeRange(at(11), at(14)), '11 am–2 pm');
  assert.equal(f12.timeRange(at(14, 30), at(17)), '2:30–5 pm');
  assert.equal(f12.timeRange(at(6), at(9)), '6–9 am');
  assert.equal(f12.timeRange(at(20), at(24)), '8 pm–midnight');
  assert.equal(f12.timeRange(at(0), at(24)), '12 am–midnight', 'the whole day');
  assert.equal(f24.timeRange(at(14), at(17)), '14:00–17:00');
  assert.equal(f24.timeRange(at(20), at(24)), '20:00–24:00', 'end of day is 24:00, not 00:00');
  assert.equal(f24.timeRange(at(0), at(24)), '00:00–24:00');
  assert.equal(f24.timeRange(at(22), at(26)), '22:00–02:00', 'overnight spans are unchanged');
  assert.ok(f12.timeRange(at(14), at(17)).includes('–'), 'en dash');
  assert.equal(f12.timeRange(null, at(17)), MISSING);
});

test('weekday and date formats', () => {
  const f12 = makeFormatter({ hour12: true, timeZone: LA });
  const f24 = makeFormatter({ timeZone: LA });
  const wed = Date.UTC(2021, 5, 30, 19);
  assert.equal(f12.weekdayShort(wed), 'Wed');
  assert.equal(f12.weekdayLong(wed), 'Wednesday');
  assert.equal(f12.date(MON_4PM_LA), 'Jun 28, 2021');
  assert.equal(f12.dateShort(MON_4PM_LA), 'Jun 28');
  assert.equal(f12.dateTime(MON_4PM_LA), 'Mon, Jun 28 · 4 pm');
  assert.equal(f24.dateTime(MON_4PM_LA), 'Mon, Jun 28 · 16:00');
  assert.equal(f24.dateKey(MON_4PM_LA), '2021-06-28');
  assert.equal(f24.parts(MON_4PM_LA).hour, 16);
});

test('dayLabel is relative to now in the place time zone', () => {
  const fmt = makeFormatter({ timeZone: LA });
  const now = Date.UTC(2021, 5, 28, 17); // Mon 28 June, 10:00 PDT
  const local = (day, hour) => Date.UTC(2021, 5, day, hour + 7); // PDT wall clock in June/July 2021
  assert.equal(fmt.dayLabel(local(28, 23), now), 'Today', '23:00 PDT is already 29 June in UTC');
  assert.equal(fmt.dayLabel(local(29, 8), now), 'Tomorrow');
  assert.equal(fmt.dayLabel(local(27, 12), now), 'Yesterday');
  assert.equal(fmt.dayLabel(local(30, 12), now), 'Wednesday');
  assert.equal(fmt.dayLabel(local(34, 12), now), 'Sunday', 'Jul 4 is 6 days ahead');
  assert.equal(fmt.dayLabel(local(35, 12), now), 'Jul 5', '7 days ahead → date');
  assert.equal(fmt.dayLabel(local(25, 12), now), 'Jun 25', 'past → date');
  // The same instant in UTC: 23:00 PDT on the 28th is the 29th, so it is "Tomorrow" there.
  assert.equal(makeFormatter({ timeZone: 'UTC' }).dayLabel(local(28, 23), now), 'Tomorrow');
});

test('relative time', () => {
  const fmt = makeFormatter();
  const now = Date.UTC(2026, 11, 1, 12);
  assert.equal(fmt.relative(now - 30 * 1000, now), 'just now');
  assert.equal(fmt.relative(now - 5 * 60 * 1000, now), '5 min ago');
  assert.equal(fmt.relative(now - 59 * 60 * 1000, now), '59 min ago');
  assert.equal(fmt.relative(now - 2 * H, now), '2 h ago');
  assert.equal(fmt.relative(now - 23 * H, now), '23 h ago');
  assert.equal(fmt.relative(now - 24 * H, now), '1 day ago');
  assert.equal(fmt.relative(now - 3 * 24 * H, now), '3 days ago');
  assert.equal(fmt.relative(now + 2 * H, now), 'in 2 h');
  assert.equal(fmt.relative(null, now), MISSING);
});

test('every formatter returns an en dash for null, undefined and NaN', () => {
  const formatters = [makeFormatter(), makeFormatter({ units: 'imperial', hour12: true, timeZone: LA })];
  const members = ['temp', 'tempDelta', 'speed', 'percent', 'time', 'hourShort', 'weekdayShort', 'weekdayLong',
    'date', 'dateShort', 'dateTime', 'volume', 'number'];
  for (const fmt of formatters) {
    for (const name of members) {
      for (const bad of [null, undefined, NaN]) assert.equal(fmt[name](bad), '–', `${name}(${bad})`);
    }
    assert.equal(fmt.timeRange(null, null), '–');
    assert.equal(fmt.dayLabel(null, Date.now()), '–');
    assert.equal(fmt.dayLabel(Date.now(), NaN), '–');
    assert.equal(fmt.relative(NaN, Date.now()), '–');
    assert.equal(fmt.tempNumber(undefined), null);
  }
  assert.equal(MISSING, '–');
});

test('makeFormatter falls back to UTC for an unknown zone', () => {
  const fmt = makeFormatter({ timeZone: 'Mars/Olympus_Mons' });
  assert.equal(fmt.timeZone, 'UTC');
  assert.equal(fmt.time(Date.UTC(2026, 0, 1, 9)), '09:00');
  assert.equal(isValidTimeZone('Europe/London'), true);
  assert.equal(isValidTimeZone('Mars/Olympus_Mons'), false);
  assert.equal(isValidTimeZone(null), false);
});

test('shiftDateKey moves by calendar days, including leap days and year ends', () => {
  assert.equal(shiftDateKey('2024-02-28', 1), '2024-02-29');
  assert.equal(shiftDateKey('2023-02-28', 1), '2023-03-01');
  assert.equal(shiftDateKey('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDateKey('2026-03-01', -1), '2026-02-28');
  assert.equal(shiftDateKey('not a date', 1), null);
});
