import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAdvice, headlineFor } from '../js/advice.js';
import { computeRisk, DEFAULT_PROFILE } from '../js/risk.js';
import { makeFormatter } from '../js/format.js';
import { makeBundle, diurnal, perDay, daylightBell, hourIndexOf, profileWith } from './helpers.js';

const RULE_IDS = [
  'avoid-peak', 'cool-place', 'fan-limit', 'heat-signs', 'alone', 'kids-car', 'air-limit', 'hydrate', 'best-time',
  'meds', 'condition', 'kids-care', 'pregnant', 'work-breaks', 'check-others', 'air-indoors', 'air-mask', 'uv-protect',
  'home-cool', 'clothes', 'acclimatize', 'air-lungs', 'all-clear', 'stay-ready',
];

// Daily shapes at 40 % humidity → peak feels-like for a standard adult:
const MILD = diurnal(15, 22); //  22 °C → Low
const WARM = diurnal(20, 30); //  29.7 °C → Caution
const HOT = diurnal(22, 34); //   35.4 °C → High
const VERY_HOT = diurnal(24, 37); // 41.2 °C → Very high
const F12 = makeFormatter({ hour12: true, timeZone: 'UTC' });

/** Build a bundle, its risk and advice with "now" at a local hour of a given day. */
function advise({
  days = 3, tempCurve = HOT, aqi = null, pollutant = 'pm2_5', uv = daylightBell(2), profile = DEFAULT_PROFILE,
  people = [], day = 0, hour = 9, fmt = F12, emergency = { number: '911' },
} = {}) {
  const bundle = makeBundle({ days, tempCurve, aqi, pollutant, uv });
  const now = bundle.hours[hourIndexOf(bundle, bundle.days[day].date, hour)].ts;
  const risk = computeRisk(bundle, profile, { now, fmt });
  const advice = buildAdvice({ bundle, risk, profile, people, emergency, fmt, now });
  return {
    bundle,
    risk,
    now,
    advice,
    ids: advice.actions.map((a) => a.id),
    item: (id) => advice.actions.find((a) => a.id === id),
  };
}

const has = (result, id) => result.ids.includes(id);

/* ------------------------------------------------------------------------------------------------
 * Heat rules
 * --------------------------------------------------------------------------------------------- */

test('avoid-peak: names the hottest stretch while it is still ahead', () => {
  const morning = advise({ tempCurve: HOT, hour: 9 });
  const peak = morning.risk.days[0].peakWindow;
  const item = morning.item('avoid-peak');
  assert.ok(item);
  assert.equal(item.priority, 1);
  assert.equal(item.title, `Avoid going out ${F12.timeRange(peak.startTs, peak.endTs)}`);
  assert.match(item.detail, /feels like up to 35°C/);

  const during = advise({ tempCurve: HOT, hour: 15 }).item('avoid-peak');
  assert.equal(during.title, `Avoid going out until ${F12.time(peak.endTs)}`);

  assert.ok(!has(advise({ tempCurve: HOT, hour: 22 }), 'avoid-peak'), 'peak already over');
  assert.ok(!has(advise({ tempCurve: WARM }), 'avoid-peak'), 'only from High');

  // Hot around the clock (like Delhi in May 2024): no "until 12 am", no "before or after".
  const allDay = advise({ tempCurve: 34, hour: 9 }).item('avoid-peak');
  assert.equal(allDay.title, 'Avoid going out for the rest of today');
  assert.match(allDay.detail, /^It stays dangerously hot until late tonight/);
});

test('cool-place: for High heat without air-conditioning', () => {
  const item = advise({ profile: profileWith({ homeCooling: 'fan' }) }).item('cool-place');
  assert.ok(item);
  assert.equal(item.priority, 1);
  assert.equal(item.link, '#/plan');
  assert.ok(!has(advise({ profile: DEFAULT_PROFILE }), 'cool-place'));
  assert.ok(!has(advise({ tempCurve: WARM, profile: profileWith({ homeCooling: 'none' }) }), 'cool-place'));
});

test('fan-limit: Very high heat with only a fan', () => {
  const metric = advise({ tempCurve: VERY_HOT, profile: profileWith({ homeCooling: 'fan' }) }).item('fan-limit');
  assert.ok(metric);
  assert.equal(metric.priority, 1);
  assert.match(metric.detail, /35°C/);
  const imperial = advise({ tempCurve: VERY_HOT, profile: profileWith({ homeCooling: 'fan' }), fmt: makeFormatter({ units: 'imperial' }) });
  assert.match(imperial.item('fan-limit').detail, /95°F/);
  assert.ok(!has(advise({ tempCurve: HOT, profile: profileWith({ homeCooling: 'fan' }) }), 'fan-limit'), 'High is not enough');
  assert.ok(!has(advise({ tempCurve: VERY_HOT, profile: profileWith({ homeCooling: 'none' }) }), 'fan-limit'));
});

test('heat-signs: Very high heat, with the local emergency number and a symptoms link', () => {
  const item = advise({ tempCurve: VERY_HOT, emergency: { number: '999' } }).item('heat-signs');
  assert.ok(item);
  assert.equal(item.priority, 1);
  assert.match(item.detail, /Call 999\./);
  // The same emergency signs as Learn, People and the printed plan: seizure and the CDC body temperature too.
  assert.match(item.detail, /confused, faints, has a seizure, has a body temperature of 39\.4°C or higher, or has hot skin/);
  assert.equal(item.link, '#/learn/symptoms');
  assert.ok(!has(advise({ tempCurve: HOT }), 'heat-signs'));
});

test('alone: High heat for someone living alone', () => {
  assert.equal(advise({ profile: profileWith({ livesAlone: true }) }).item('alone').priority, 1);
  assert.ok(!has(advise({ profile: DEFAULT_PROFILE }), 'alone'));
  assert.ok(!has(advise({ tempCurve: WARM, profile: profileWith({ livesAlone: true }) }), 'alone'));
});

test('kids-car: from Caution for young children; priority 1 from High', () => {
  const baby = profileWith({ ageGroup: 'baby' });
  const caution = advise({ tempCurve: diurnal(18, 27), profile: baby }); // feels 26.9 °C → Caution for a baby
  assert.equal(caution.risk.days[0].heatLevel, 1);
  assert.equal(caution.item('kids-car').priority, 2);
  assert.equal(advise({ tempCurve: HOT, profile: baby }).item('kids-car').priority, 1);
  assert.equal(advise({ tempCurve: HOT, profile: profileWith({ ageGroup: 'child' }) }).item('kids-car').priority, 1);
  assert.ok(!has(advise({ tempCurve: MILD, profile: baby }), 'kids-car'));
  assert.ok(!has(advise({ tempCurve: HOT, profile: DEFAULT_PROFILE }), 'kids-car'));
});

test('hydrate: from Caution', () => {
  assert.equal(advise({ tempCurve: WARM }).item('hydrate').priority, 2);
  assert.ok(!has(advise({ tempCurve: MILD }), 'hydrate'));
});

test('best-time: a safer 60-minute walk window today or tomorrow', () => {
  const result = advise({ tempCurve: HOT, hour: 9 });
  const item = result.item('best-time');
  assert.ok(item);
  assert.equal(item.priority, 2);
  assert.equal(item.link, '#/plan');
  assert.match(item.title, /^Safest time to go out: (today|tomorrow) /);
  assert.ok(!has(advise({ tempCurve: 40 }), 'best-time'), 'no hour is safer than the rest');
  assert.ok(!has(advise({ tempCurve: WARM }), 'best-time'), 'only from High');
});

test('profile rules: medicines, health conditions, children, pregnancy, outdoor work, acclimatisation', () => {
  const cases = [
    ['meds', { medications: true }, 2],
    ['condition', { conditions: ['diabetes'] }, 2],
    ['kids-care', { ageGroup: 'child' }, 2],
    ['pregnant', { pregnant: true }, 2],
    ['work-breaks', { outdoorWork: true }, 2],
    ['acclimatize', { acclimatized: false }, 3],
  ];
  for (const [id, overrides, priority] of cases) {
    const item = advise({ tempCurve: HOT, profile: profileWith(overrides) }).item(id);
    assert.ok(item, `${id} triggers on a High day`);
    assert.equal(item.priority, priority, id);
    assert.ok(!has(advise({ tempCurve: HOT, profile: DEFAULT_PROFILE }), id), `${id} needs the profile flag`);
    assert.ok(!has(advise({ tempCurve: MILD, profile: profileWith(overrides) }), id), `${id} needs High heat`);
  }
  assert.equal(advise({ profile: profileWith({ ageGroup: 'baby' }) }).item('kids-care').icon, 'baby');
  assert.equal(advise({ profile: profileWith({ ageGroup: 'child' }) }).item('kids-care').icon, 'child');
  assert.match(advise({ profile: profileWith({ outdoorWork: true }) }).item('work-breaks').detail, /250 ml/);
});

test('check-others: names people on hot days; older neighbours when Very high', () => {
  const people = [{ name: 'Ann Lee' }, { name: 'Bob' }];
  const item = advise({ tempCurve: HOT, people }).item('check-others');
  assert.equal(item.title, 'Check on Ann and Bob');
  assert.equal(item.link, '#/people');
  const many = advise({ tempCurve: HOT, people: [...people, { name: 'Cy' }, { name: 'Di' }] }).item('check-others');
  assert.equal(many.title, 'Check on Ann, Bob and 2 others');
  const neighbours = advise({ tempCurve: VERY_HOT }).item('check-others');
  assert.equal(neighbours.title, 'Check on older neighbours');
  assert.equal(neighbours.detail, 'Many heat deaths happen at home, often among people who live alone.');
  assert.ok(!has(advise({ tempCurve: HOT }), 'check-others'), 'High with nobody to check on');
  assert.ok(!has(advise({ tempCurve: WARM, people }), 'check-others'));
});

test('home-cool and clothes: from High, priority 3', () => {
  const hot = advise({ tempCurve: HOT });
  assert.equal(hot.item('home-cool').priority, 3);
  assert.equal(hot.item('clothes').priority, 3);
  const warm = advise({ tempCurve: WARM });
  assert.ok(!has(warm, 'home-cool') && !has(warm, 'clothes'));
});

/* ------------------------------------------------------------------------------------------------
 * Air and UV rules
 * --------------------------------------------------------------------------------------------- */

test('air-limit: from air level 1, priority 1 from level 2, wording for sensitive groups', () => {
  const general = advise({ tempCurve: MILD, aqi: 120 }).item('air-limit');
  assert.equal(general.title, 'Air quality: Unhealthy for sensitive groups (AQI 120)');
  assert.equal(general.priority, 2);
  assert.equal(general.detail, 'Most people are fine. Take it easier if you cough or feel short of breath. '
    + 'Main pollutant: fine particles (PM2.5).');
  assert.equal(advise({ tempCurve: MILD, aqi: 160 }).item('air-limit').priority, 1);
  const sensitive = advise({ tempCurve: MILD, aqi: 120, profile: profileWith({ ageGroup: 'older' }) }).item('air-limit');
  assert.equal(sensitive.priority, 1);
  assert.match(sensitive.detail, /^Make long or intense activity outside shorter and lighter, and take more breaks\./);
  assert.ok(!has(advise({ tempCurve: MILD, aqi: 60 }), 'air-limit'));
  assert.ok(!has(advise({ tempCurve: MILD, aqi: null }), 'air-limit'));
});

test('air-limit: the action follows the EPA category, so Very unhealthy and Hazardous air say to avoid activity', () => {
  const detail = (aqi, profile = DEFAULT_PROFILE) => advise({ tempCurve: MILD, aqi, pollutant: 'ozone', profile })
    .item('air-limit').detail.replace(/ Main pollutant: .*$/, '');
  const older = profileWith({ ageGroup: 'older' });
  assert.equal(detail(170), 'Cut back on long or intense activity outside and take more breaks.');
  assert.equal(detail(170, older), 'Avoid long or intense activity outside, or move it indoors.');
  assert.equal(detail(228), 'Avoid long or intense activity outside.');
  assert.equal(detail(228, older), 'Avoid all physical activity outdoors.');
  assert.equal(detail(340), 'Avoid all physical activity outdoors. Stay inside with clean air.');
  assert.equal(detail(340, older), 'Avoid all physical activity outdoors. Stay inside with clean air.');
  // A lung condition reaches level 1 at Moderate air (AQI 51–100).
  assert.equal(detail(70, profileWith({ conditions: ['lung'] })),
    'Consider shorter, lighter activity outside, and watch for coughing or shortness of breath.');
});

test('air-indoors and air-mask: from air level 2; masks only for fine particles', () => {
  const smoke = advise({ tempCurve: MILD, aqi: 160 });
  assert.ok(has(smoke, 'air-indoors'));
  assert.ok(has(smoke, 'air-mask'));
  const ozone = advise({ tempCurve: MILD, aqi: 160, pollutant: 'ozone' });
  assert.ok(has(ozone, 'air-indoors'));
  assert.ok(!has(ozone, 'air-mask'), 'masks do not filter ozone');
  const moderate = advise({ tempCurve: MILD, aqi: 120 });
  assert.ok(!has(moderate, 'air-indoors') && !has(moderate, 'air-mask'));
});

test('air-mask: never a mask for babies, only a well-fitting one for children', () => {
  const mask = (profile) => advise({ tempCurve: MILD, aqi: 160, profile }).item('air-mask');
  const baby = mask(profileWith({ ageGroup: 'baby' }));
  assert.equal(baby.title, 'Keep your child indoors in clean air');
  assert.match(baby.detail, /^Never put a mask on a child under 2\./);
  assert.ok(!/N95|FFP2/.test(baby.title + baby.detail), 'no respirator advice for babies');
  const child = mask(profileWith({ ageGroup: 'child' }));
  assert.equal(child.title, 'Masks only if they fit');
  assert.match(child.detail, /seals well and an adult is nearby\. Otherwise keep them indoors\.$/);
  const adult = mask(DEFAULT_PROFILE);
  assert.equal(adult.title, 'Wear a well-fitted N95 or FFP2 mask outside');
  assert.equal(adult.detail, "It filters smoke and fine particles. Cloth and surgical masks don't.");
  assert.match(mask(profileWith({ conditions: ['lung'] })).detail, /ask your doctor before using one\.$/);
});

test('air-indoors: HEPA only for particles, and a way out when the closed-up home gets too hot', () => {
  const indoors = (options) => advise({ aqi: 160, ...options }).item('air-indoors').detail;
  assert.equal(indoors({ tempCurve: MILD }), 'Close windows and doors. Run an air purifier with a HEPA filter if you have one.');
  assert.equal(indoors({ tempCurve: MILD, pollutant: 'ozone' }), 'Close windows and doors.', 'HEPA does not remove ozone');
  const hotFan = indoors({ tempCurve: HOT, pollutant: 'ozone', profile: profileWith({ homeCooling: 'fan' }) });
  assert.match(hotFan, /^Close windows and doors\. If it gets too hot inside, go somewhere air-conditioned with cleaner air/);
  assert.ok(!indoors({ tempCurve: HOT }).includes('too hot inside'), 'not needed with air-conditioning');

  // Keeping the windows shut while the air is polluted: no "open windows at night" in the same list.
  const smoggy = advise({ tempCurve: HOT, aqi: 160, pollutant: 'ozone', profile: profileWith({ homeCooling: 'fan' }) });
  assert.match(smoggy.item('home-cool').detail, /While the air is polluted, keep windows closed at night too\.$/);
  assert.match(advise({ tempCurve: HOT }).item('home-cool').detail, /Open windows at night if it's cooler outside\./);
});

test('babies: feeds rather than water, and shade rather than sunscreen under 6 months', () => {
  const baby = profileWith({ ageGroup: 'baby' });
  const result = advise({ tempCurve: HOT, uv: daylightBell(9), hour: 7, profile: baby });
  assert.equal(result.item('hydrate').title, 'Offer drinks and feeds often');
  assert.match(result.item('hydrate').detail, /Babies under 6 months: give extra breast milk or formula feeds rather than water\./);
  assert.match(result.item('kids-care').detail, /rather than water, and keep them out of direct sun\.$/);
  assert.match(result.item('uv-protect').detail,
    /Keep babies under 6 months out of direct sun, and use SPF 30\+ sunscreen on older children\.$/);
  const child = advise({ tempCurve: HOT, uv: daylightBell(9), hour: 7, profile: profileWith({ ageGroup: 'child' }) });
  assert.equal(child.item('hydrate').title, 'Drink water regularly');
  assert.ok(!child.item('kids-care').detail.includes('6 months'));
});

test('air-lungs: any air level for people with a lung condition', () => {
  const lung = advise({ tempCurve: MILD, aqi: 60, profile: profileWith({ conditions: ['lung'] }) });
  assert.equal(lung.item('air-lungs').priority, 3);
  assert.ok(has(lung, 'air-limit'), 'AQI 60 is level 1 for lung conditions');
  assert.ok(!has(advise({ tempCurve: MILD, aqi: 60 }), 'air-lungs'));
});

test('uv-protect: UV 3+ with the hours protection is needed; priority 1 from UV 8', () => {
  const strong = advise({ tempCurve: MILD, uv: daylightBell(9), hour: 7 });
  const item = strong.item('uv-protect');
  assert.equal(item.title, 'Protect your skin — UV 8.9 (Very high)');
  assert.equal(item.priority, 1);
  assert.equal(item.detail, 'Protection needed 8 am–6 pm: seek shade, and use SPF 30+ sunscreen, a hat and sunglasses.');
  assert.match(advise({ tempCurve: MILD, uv: daylightBell(9), hour: 10 }).item('uv-protect').detail, /^Protection needed until 6 pm/);
  const moderate = advise({ tempCurve: MILD, uv: daylightBell(5) }).item('uv-protect');
  assert.equal(moderate.priority, 2);
  assert.match(moderate.title, /\(Moderate\)$/);
  assert.ok(!has(advise({ tempCurve: MILD, uv: daylightBell(2) }), 'uv-protect'));
  assert.ok(!has(advise({ tempCurve: MILD, uv: null }), 'uv-protect'));
});

/* ------------------------------------------------------------------------------------------------
 * Tonight, prepare, calm days
 * --------------------------------------------------------------------------------------------- */

test('night-warm: returned as `tonight` when the night stays ≥ 24 °C without A/C', () => {
  const fan = advise({ tempCurve: diurnal(26, 34), profile: profileWith({ homeCooling: 'fan' }) });
  assert.equal(fan.advice.tonight.id, 'night-warm');
  assert.equal(fan.advice.tonight.title, 'Warm night ahead (low 26°C)');
  assert.equal(fan.advice.tonight.priority, 2);
  assert.ok(!fan.ids.includes('night-warm'), 'not repeated in actions');
  assert.match(fan.advice.summary, /stays warm tonight \(low 26°C\)/);
  assert.equal(advise({ tempCurve: diurnal(26, 34), profile: DEFAULT_PROFILE }).advice.tonight, null, 'A/C gives relief');
  assert.equal(advise({ tempCurve: HOT, profile: profileWith({ homeCooling: 'fan' }) }).advice.tonight, null, 'cool night');
});

test('heatwave-prepare: in `prepare` when a heatwave starts after today', () => {
  const hot = diurnal(24, 35);
  const tempCurve = perDay([MILD, MILD, hot, hot, hot]);
  const ahead = advise({ days: 5, tempCurve, day: 0 });
  assert.equal(ahead.advice.prepare.length, 1);
  const item = ahead.advice.prepare[0];
  assert.equal(item.id, 'heatwave-prepare');
  assert.equal(item.title, 'Heatwave from Thursday: get ready');
  assert.equal(item.link, '#/people');
  assert.ok(!has(ahead, 'stay-ready'), 'no generic "be ready" while a heatwave is coming');
  assert.ok(has(ahead, 'all-clear'), 'today itself is calm');

  const tomorrow = advise({ days: 5, tempCurve, day: 1 });
  assert.equal(tomorrow.advice.prepare[0].title, 'Heatwave from tomorrow: get ready');
  assert.deepEqual(advise({ days: 5, tempCurve, day: 3 }).advice.prepare, [], 'already ongoing');
});

test('all-clear and stay-ready on calm days', () => {
  const calm = advise({ tempCurve: MILD, aqi: 20 });
  assert.equal(calm.item('all-clear').priority, 3);
  assert.equal(calm.item('all-clear').title, 'Low heat and air-quality risk today', '"Low" risk (never "no" risk), for the rest of today');
  assert.equal(advise({ tempCurve: MILD }).item('all-clear').title, 'Low heat risk today', 'without air data, nothing is said about the air');
  assert.equal(calm.item('stay-ready').link, '#/people');
  assert.deepEqual(calm.ids, ['all-clear', 'stay-ready']);
  assert.equal(calm.advice.headline, 'Low risk right now');
  assert.ok(!has(advise({ tempCurve: MILD, uv: daylightBell(5) }), 'all-clear'), 'UV needs care');
  assert.ok(!has(advise({ tempCurve: MILD, aqi: 120 }), 'all-clear'), 'air needs care');
  assert.ok(!has(advise({ tempCurve: WARM }), 'all-clear'));
  assert.ok(!has(advise({ tempCurve: WARM }), 'stay-ready'));
});

/* ------------------------------------------------------------------------------------------------
 * List behaviour, units, headline, summary
 * --------------------------------------------------------------------------------------------- */

const EVERYTHING = profileWith({
  ageGroup: 'senior', homeCooling: 'fan', livesAlone: true, medications: true, conditions: ['heart', 'lung'],
  outdoorWork: true, acclimatized: false,
});

test('actions are sorted by priority, capped at 8, with unique, stable rule ids', () => {
  const busy = advise({ tempCurve: VERY_HOT, aqi: 160, uv: daylightBell(9), profile: EVERYTHING, people: [{ name: 'Ann' }] });
  assert.equal(busy.advice.actions.length, 8);
  const priorities = busy.advice.actions.map((a) => a.priority);
  assert.deepEqual(priorities, [...priorities].sort((a, b) => a - b), 'priority 1 first');
  assert.equal(new Set(busy.ids).size, busy.ids.length, 'no duplicate ids');
  for (const id of ['avoid-peak', 'cool-place', 'fan-limit', 'heat-signs', 'alone', 'air-limit', 'uv-protect']) {
    assert.ok(busy.ids.includes(id), `priority-1 item ${id} kept`);
  }
  for (const a of busy.advice.actions) {
    assert.ok(RULE_IDS.includes(a.id), a.id);
    assert.ok([1, 2, 3].includes(a.priority));
    assert.ok(['heat', 'air', 'uv', 'home', 'health', 'community', 'work', 'kids', 'prepare'].includes(a.category));
    assert.ok(a.title && a.detail && a.icon, `${a.id} has text and an icon`);
  }

  // Same day, an hour later: ids do not change (so checklist ticks stay attached).
  const later = advise({ tempCurve: VERY_HOT, aqi: 160, uv: daylightBell(9), profile: EVERYTHING, people: [{ name: 'Ann' }], hour: 10 });
  assert.deepEqual(later.ids, busy.ids);
});

test('imperial formatter: no °C or ml anywhere in the advice', () => {
  const fmt = makeFormatter({ units: 'imperial', hour12: true, timeZone: 'UTC' });
  const { advice } = advise({ tempCurve: diurnal(26, 37), aqi: 160, uv: daylightBell(9), profile: EVERYTHING, fmt });
  const items = [...advice.actions, advice.tonight, ...advice.prepare].filter(Boolean);
  const text = [advice.headline, advice.summary, ...items.flatMap((i) => [i.title, i.detail])].join('\n');
  assert.ok(!text.includes('°C'), text);
  assert.ok(!/\d ml\b/.test(text), text);
  assert.ok(text.includes('°F'));
  assert.equal(advice.tonight.title, 'Warm night ahead (low 79°F)');
});

test('headline by overall level and driver', () => {
  assert.deepEqual([0, 1, 2, 3, 4].map((l) => headlineFor(l, 'heat')), [
    'Low risk right now', 'Take care in the heat', 'High heat risk for you',
    'Very high heat risk — limit time outside', 'Extreme danger — stay somewhere cool',
  ]);
  // Air headlines name the person's level, not an EPA category (sensitive people reach each level a band early).
  assert.deepEqual([0, 1, 2, 3, 4].map((l) => headlineFor(l, 'air')), [
    'Low risk right now', 'Air quality needs care', 'High air-quality risk for you',
    'Very high air-quality risk — stay inside if you can', 'Extreme air-quality risk — stay indoors',
  ]);

  const hot = advise({ tempCurve: HOT, hour: 15 });
  assert.equal(hot.advice.level, hot.risk.hours[hot.risk.nowIndex].level);
  assert.deepEqual([hot.advice.level, hot.advice.driver, hot.advice.headline], [2, 'heat', 'High heat risk for you']);
  const smoke = advise({ tempCurve: MILD, aqi: 160 });
  assert.deepEqual([smoke.advice.level, smoke.advice.driver, smoke.advice.headline], [2, 'air', 'High air-quality risk for you']);
  assert.equal(advise({ tempCurve: MILD, aqi: 320 }).advice.headline, 'Extreme air-quality risk — stay indoors');
  // AQI 161 is "Unhealthy" (EPA), which is level 3 for a young child: no "Very unhealthy" headline above it.
  const child = advise({ tempCurve: MILD, aqi: 161, profile: profileWith({ ageGroup: 'baby' }) }).advice;
  assert.equal(child.headline, 'Very high air-quality risk — stay inside if you can');
  assert.equal(advise({ tempCurve: 46 }).advice.headline, 'Extreme danger — stay somewhere cool');
});

test('summary: feels-like now and later, then air quality', () => {
  const { advice } = advise({ tempCurve: HOT, aqi: 40, hour: 9 });
  assert.match(advice.summary, /^Feels like \d+°C now, up to 35°C around 3 pm\. Air quality is good \(AQI 40\)\.$/);
  const worsening = advise({ tempCurve: MILD, aqi: ({ hour }) => (hour < 12 ? 40 : 160), hour: 9 }).advice.summary;
  assert.match(worsening, /Air quality is good now, unhealthy later \(AQI 160\)\./);
});

test('buildAdvice is safe without data', () => {
  for (const input of [{}, { bundle: null, risk: null }, { bundle: { hours: [] }, risk: { hours: [] } }, undefined]) {
    const advice = buildAdvice(input);
    assert.equal(advice.level, 0);
    assert.deepEqual(advice.actions, []);
    assert.equal(advice.tonight, null);
    assert.deepEqual(advice.prepare, []);
    assert.equal(typeof advice.headline, 'string');
  }
});
