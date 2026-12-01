/**
 * HeatWise · advice.js — turns the risk numbers into a short, prioritised to-do list.
 *
 * Each rule below is one row of the advice table (METHODOLOGY.md, section 10): when it applies, how urgent it is
 * (priority 1 = do this first), and what to say. Rule ids are stable, so checklist ticks survive
 * re-renders and stay attached to the right item for the whole day.
 *
 * Inputs (all for the place's local "today", from now on):
 *   H  = highest heat level left today      Hn = heat level now
 *   A  = highest air level left today       UVmax = highest UV in the remaining daylight
 *   tonight = warm night ahead (low ≥ 24 °C and no air-conditioning)
 *   hw = a heatwave that starts after today
 *
 * Pure module (no DOM or storage). Every number goes through `fmt`, so °F users never see °C.
 */

import { LEVELS, normalizeProfile, vulnerability, hourIndexAt } from './risk.js';
import { findWindows } from './planner.js';
import { aqiCategory, uvCategory, POLLUTANT_LABELS } from './science.js';
import { localParts, makeFormatter, shiftDateKey } from './format.js';

const MAX_ACTIONS = 8;
const HOUR_MS = 3600 * 1000;
const WARM_NIGHT_C = 24; // matches the warm-night rule in risk.js
const FAN_LIMIT_C = 35; // above about this, fans stop preventing heat illness
const WATER_ML = 250; // per 15–20 minutes of outdoor work

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

/** Headlines by overall level now (0–4), for heat- and air-driven risk. */
const HEADLINES = {
  heat: [
    'Low risk right now',
    'Take care in the heat',
    'High heat risk for you',
    'Very high heat risk — limit time outside',
    'Extreme danger — stay somewhere cool',
  ],
  // Named after the person's own HeatWise level, like the heat headlines. Sensitive people reach each
  // level one AQI band early, so naming an EPA category here ("Very unhealthy") could be a band too high.
  air: [
    'Low risk right now',
    'Air quality needs care',
    'High air-quality risk for you',
    'Very high air-quality risk — stay inside if you can',
    'Extreme air-quality risk — stay indoors',
  ],
};

/**
 * What to do outside, by the worst US AQI category left today (EPA AirNow activity guidance, the same
 * wording as Learn → Air quality). `sensitive` is for EPA sensitive groups, `others` for everyone else.
 */
const AIR_ACTIONS = {
  moderate: {
    sensitive: 'Consider shorter, lighter activity outside, and watch for coughing or shortness of breath.',
    others: 'Air quality is acceptable for most people.',
  },
  usg: {
    sensitive: 'Make long or intense activity outside shorter and lighter, and take more breaks.',
    others: 'Most people are fine. Take it easier if you cough or feel short of breath.',
  },
  unhealthy: {
    sensitive: 'Avoid long or intense activity outside, or move it indoors.',
    others: 'Cut back on long or intense activity outside and take more breaks.',
  },
  'very-unhealthy': {
    sensitive: 'Avoid all physical activity outdoors.',
    others: 'Avoid long or intense activity outside.',
  },
  hazardous: {
    sensitive: 'Avoid all physical activity outdoors. Stay inside with clean air.',
    others: 'Avoid all physical activity outdoors. Stay inside with clean air.',
  },
};

/** Pollutants a HEPA air purifier can filter: particles, not gases such as ozone. */
const PARTICLES = new Set(['pm2_5', 'pm10']);

/**
 * Headline for the current overall level.
 * @param {number} level 0–4
 * @param {'heat'|'air'|'none'} driver
 * @returns {string}
 */
export function headlineFor(level, driver) {
  const lvl = Math.min(4, Math.max(0, isNum(level) ? Math.round(level) : 0));
  return (driver === 'air' ? HEADLINES.air : HEADLINES.heat)[lvl];
}

/* ------------------------------------------------------------------------------------------------
 * Wording helpers
 * --------------------------------------------------------------------------------------------- */

/** 'Today'/'Tomorrow' read better in lower case mid-sentence; weekday names keep their capital. */
const dayWord = (label) => (label === 'Today' || label === 'Tomorrow' ? label.toLowerCase() : label);

/** 'Ann', 'Ann and Bob', 'Ann, Bob and Cy', 'Ann, Bob and 2 others'. */
function namesList(people) {
  const names = people
    .map((p) => (typeof p?.name === 'string' ? p.name.trim().split(/\s+/)[0] : ''))
    .filter(Boolean);
  if (!names.length) return 'your people';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} others`;
}

/** UV shown with at most one decimal, and its category worked out from the shown value so they agree. */
function uvText(uv, fmt) {
  const shown = Math.round(uv * 10) / 10;
  return { value: fmt.number(shown, Number.isInteger(shown) ? 0 : 1), label: uvCategory(shown).label, shown };
}

/* ------------------------------------------------------------------------------------------------
 * Rules (order = tie-break order within a priority)
 * --------------------------------------------------------------------------------------------- */

const ACTION_RULES = [
  {
    id: 'avoid-peak', category: 'heat', icon: 'clock', priority: () => 1,
    when: (c) => c.H >= 2 && Boolean(c.peak) && c.peak.endTs > c.now,
    title: (c) => {
      if (c.peak.startTs > c.now) return `Avoid going out ${c.f.timeRange(c.peak.startTs, c.peak.endTs)}`;
      return c.peakEndsAtMidnight ? 'Avoid going out for the rest of today' : `Avoid going out until ${c.f.time(c.peak.endTs)}`;
    },
    detail: (c) => (c.peakEndsAtMidnight && c.peak.startTs <= c.now
      ? `It stays dangerously hot until late tonight (feels like up to ${c.f.temp(c.today.feelsMax)}). `
        + 'Stay somewhere cool and keep activity light.'
      : `That's the hottest part of today (feels like up to ${c.f.temp(c.today.feelsMax)}). `
        + 'Do errands and exercise before or after.'),
  },
  {
    id: 'cool-place', category: 'home', icon: 'snowflake', priority: () => 1, link: '#/plan',
    when: (c) => c.H >= 2 && c.person.homeCooling !== 'ac',
    title: () => 'Spend the hottest hours somewhere cool',
    detail: () => 'Try a library, shopping centre, community centre or cooling centre. '
      + 'A few hours of air-conditioning helps your body recover.',
  },
  {
    id: 'fan-limit', category: 'home', icon: 'fan', priority: () => 1,
    when: (c) => c.H >= 3 && c.person.homeCooling === 'fan',
    title: () => "A fan isn't enough in this heat",
    detail: (c) => `Above about ${c.f.temp(FAN_LIMIT_C)}, a fan can't prevent heat illness. `
      + 'Take cool showers, use damp cloths, or go somewhere with air-conditioning.',
  },
  {
    id: 'heat-signs', category: 'health', icon: 'first-aid', priority: () => 1, link: '#/learn/symptoms',
    when: (c) => c.H >= 3,
    title: () => 'Know the signs of heat stroke',
    // The same signs as everywhere else in the app (emergencySigns() in js/content/health.js; CDC 103 °F).
    detail: (c) => 'It’s an emergency if someone is confused, faints, has a seizure, has a body temperature of '
      + `${c.f.units === 'imperial' ? c.f.temp(39.4) : c.f.temp(39.4, { decimals: 1 })} or higher, `
      + `or has hot skin and seems very unwell. Call ${c.emergencyNumber}.`,
  },
  {
    id: 'alone', category: 'community', icon: 'phone', priority: () => 1,
    when: (c) => c.H >= 2 && c.person.livesAlone,
    title: () => 'Ask someone to check on you',
    detail: () => "Arrange a call or visit at least twice a day while it's this hot.",
  },
  {
    id: 'kids-car', category: 'kids', icon: 'alert-triangle', priority: (c) => (c.H >= 2 ? 1 : 2),
    when: (c) => c.H >= 1 && c.isChild,
    title: () => 'Never leave a child in a parked car',
    detail: () => 'Cars heat up dangerously within minutes, even with the windows open a little.',
  },
  {
    id: 'air-limit', category: 'air', icon: 'air', priority: (c) => (c.A >= 2 ? 1 : 2),
    when: (c) => c.A >= 1 && Boolean(c.aqiWorst),
    title: (c) => `Air quality: ${aqiCategory(c.aqiWorst.aqi).label} (AQI ${Math.round(c.aqiWorst.aqi)})`,
    detail: (c) => {
      const actions = AIR_ACTIONS[aqiCategory(c.aqiWorst.aqi)?.key] ?? AIR_ACTIONS.usg;
      const advice = c.sensitiveAir ? actions.sensitive : actions.others;
      const pollutant = POLLUTANT_LABELS[c.aqiWorst.pollutant];
      return pollutant ? `${advice} Main pollutant: ${pollutant}.` : advice;
    },
  },
  {
    id: 'hydrate', category: 'health', icon: 'bottle', priority: () => 2,
    when: (c) => c.H >= 1,
    // Babies under 6 months should not be given water (NHS, AAP): extra milk feeds instead.
    title: (c) => (c.person.ageGroup === 'baby' ? 'Offer drinks and feeds often' : 'Drink water regularly'),
    detail: (c) => (c.person.ageGroup === 'baby'
      ? "Don't wait until they're thirsty. Babies under 6 months: give extra breast milk or formula feeds rather than water."
      : "Don't wait until you're thirsty. If a doctor limits your fluids, ask how much to drink in hot weather."),
  },
  {
    id: 'best-time', category: 'heat', icon: 'walk', priority: () => 2, link: '#/plan',
    when: (c) => c.H >= 2 && Boolean(c.bestWindow),
    title: (c) => `Safest time to go out: ${dayWord(c.f.dayLabel(c.bestWindow.startTs, c.now))} `
      + c.f.timeRange(c.bestWindow.startTs, c.bestWindow.endTs),
    detail: (c) => `Feels like up to ${c.f.temp(c.bestWindow.maxFeels)} then. See more options in Plan.`,
  },
  {
    id: 'meds', category: 'health', icon: 'pill', priority: () => 2,
    when: (c) => c.H >= 2 && c.person.medications,
    title: () => 'Check your medicines',
    detail: () => 'Water pills, some blood pressure medicines, antidepressants, antipsychotics and antihistamines '
      + 'can make heat harder to handle. Keep taking them, but ask a pharmacist or doctor. '
      + 'Store medicines somewhere cool.',
  },
  {
    id: 'condition', category: 'health', icon: 'heart', priority: () => 2,
    when: (c) => c.H >= 2 && c.person.conditions.length > 0,
    title: () => 'Watch your health closely',
    detail: () => 'Heat strains the heart and kidneys and can change blood sugar. '
      + 'Follow your care plan and call your doctor if you feel unwell.',
  },
  {
    id: 'kids-care', category: 'kids', icon: 'child', priority: () => 2,
    when: (c) => c.H >= 2 && c.isChild,
    iconFor: (c) => (c.person.ageGroup === 'baby' ? 'baby' : 'child'),
    title: () => 'Keep little ones cool',
    detail: (c) => (c.person.ageGroup === 'baby'
      ? 'Dress them in light, loose clothes, keep them in the shade and offer drinks often. '
        + 'Babies under 6 months: give extra breast milk or formula feeds rather than water, and keep them out of direct sun.'
      : 'Dress them in light, loose clothes, offer drinks often, and keep them in the shade.'),
  },
  {
    id: 'pregnant', category: 'health', icon: 'heart', priority: () => 2,
    when: (c) => c.H >= 2 && c.person.pregnant,
    title: () => 'Take extra care in the heat',
    detail: () => 'Rest somewhere cool and drink often. '
      + 'Get care for dizziness, fainting, contractions or less movement from your baby.',
  },
  {
    id: 'work-breaks', category: 'work', icon: 'hardhat', priority: () => 2,
    when: (c) => c.H >= 2 && c.person.outdoorWork,
    title: () => 'Take breaks in the shade',
    detail: (c) => `Drink about ${c.f.volume(WATER_ML)} of water every 15–20 minutes while working. `
      + 'Watch co-workers for signs of heat illness.',
  },
  {
    id: 'check-others', category: 'community', icon: 'users', priority: () => 2, link: '#/people',
    when: (c) => (c.H >= 2 && c.people.length > 0) || (c.H >= 3 && c.people.length === 0),
    title: (c) => (c.people.length ? `Check on ${namesList(c.people)}` : 'Check on older neighbours'),
    detail: (c) => (c.people.length
      ? 'Call or visit, especially anyone older or living alone.'
      : 'Many heat deaths happen at home, often among people who live alone.'),
  },
  {
    id: 'air-indoors', category: 'air', icon: 'home', priority: () => 2,
    when: (c) => c.A >= 2,
    title: () => 'Keep outdoor air out',
    detail: (c) => {
      let text = 'Close windows and doors.';
      // HEPA filters remove particles (smoke, dust), not gases such as ozone.
      if (PARTICLES.has(c.aqiWorst?.pollutant)) text += ' Run an air purifier with a HEPA filter if you have one.';
      // A shut-up home without A/C can get dangerously hot (EPA smoke guidance): cool, clean air comes first.
      if (c.H >= 2 && c.person.homeCooling !== 'ac') {
        text += ' If it gets too hot inside, go somewhere air-conditioned with cleaner air, such as a library or shopping centre.';
      }
      return text;
    },
  },
  {
    // Masks and respirators must never be used on children under 2 (CDC), and N95s are not made to fit
    // young children: for them the advice is clean indoor air instead.
    id: 'air-mask', category: 'air', icon: 'shield', priority: () => 2,
    when: (c) => c.A >= 2 && c.aqiWorst?.pollutant === 'pm2_5',
    title: (c) => {
      if (c.person.ageGroup === 'baby') return 'Keep your child indoors in clean air';
      if (c.person.ageGroup === 'child') return 'Masks only if they fit';
      return 'Wear a well-fitted N95 or FFP2 mask outside';
    },
    detail: (c) => {
      if (c.person.ageGroup === 'baby') {
        return 'Never put a mask on a child under 2. Masks rarely fit young children, so keep them inside in your cleanest room.';
      }
      if (c.person.ageGroup === 'child') {
        return 'A well-fitted N95 or FFP2 mask can help an older child if it seals well and an adult is nearby. Otherwise keep them indoors.';
      }
      const doctor = c.person.conditions.includes('heart') || c.person.conditions.includes('lung')
        ? ' With a heart or lung condition, ask your doctor before using one.'
        : '';
      return `It filters smoke and fine particles. Cloth and surgical masks don't.${doctor}`;
    },
  },
  {
    id: 'uv-protect', category: 'uv', icon: 'uv', priority: (c) => (c.uv.shown >= 8 ? 1 : 2),
    when: (c) => Boolean(c.uv) && c.uv.shown >= 3,
    title: (c) => `Protect your skin — UV ${c.uv.value} (${c.uv.label})`,
    detail: (c) => {
      // Babies under 6 months are kept out of direct sun rather than given sunscreen.
      const tail = c.person.ageGroup === 'baby'
        ? 'seek shade and cover up with a hat and light clothes. Keep babies under 6 months out of direct sun, '
          + 'and use SPF 30+ sunscreen on older children.'
        : 'seek shade, and use SPF 30+ sunscreen, a hat and sunglasses.';
      if (!c.uvSpan) return `Where you can, ${tail}`;
      const when = c.uvSpan.startsNow
        ? `until ${c.f.time(c.uvSpan.endTs)}`
        : c.f.timeRange(c.uvSpan.startTs, c.uvSpan.endTs);
      return `Protection needed ${when}: ${tail}`;
    },
  },
  {
    id: 'home-cool', category: 'home', icon: 'home', priority: () => 3,
    when: (c) => c.H >= 2,
    title: () => 'Keep heat out of your home',
    // While the air is polluted, opening windows at night would let the smoke or smog in.
    detail: (c) => (c.A >= 2
      ? 'Close curtains on sunny windows during the day and avoid using the oven. '
        + 'While the air is polluted, keep windows closed at night too.'
      : 'Close curtains on sunny windows during the day. '
        + "Open windows at night if it's cooler outside. Avoid using the oven."),
  },
  {
    id: 'clothes', category: 'heat', icon: 'shirt', priority: () => 3,
    when: (c) => c.H >= 2,
    title: () => 'Wear light, loose clothing',
    detail: () => 'Choose light colours and breathable fabric, and a wide-brimmed hat outdoors.',
  },
  {
    id: 'acclimatize', category: 'health', icon: 'thermometer', priority: () => 3,
    when: (c) => c.H >= 2 && !c.person.acclimatized,
    title: () => 'Ease into the heat',
    detail: () => 'Your body needs 1–2 weeks to adapt. Start with shorter, lighter activity.',
  },
  {
    id: 'air-lungs', category: 'health', icon: 'lungs', priority: () => 3,
    when: (c) => c.A >= 1 && c.person.conditions.includes('lung'),
    title: () => 'Keep your inhaler or medicines handy',
    detail: () => 'Follow your asthma or COPD action plan.',
  },
  {
    id: 'all-clear', category: 'heat', icon: 'check-circle', priority: () => 3,
    when: (c) => c.levelNow === 0 && c.H === 0 && (c.A ?? 0) === 0 && (c.uv?.shown ?? 0) < 3,
    // "Low", not "no" risk, and it covers the rest of today. Without air data, say nothing about the air.
    title: (c) => (c.A === null ? 'Low heat risk today' : 'Low heat and air-quality risk today'),
    detail: () => 'Enjoy your day. HeatWise will flag any risky hours ahead.',
  },
  {
    id: 'stay-ready', category: 'prepare', icon: 'shield', priority: () => 3, link: '#/people',
    when: (c) => c.H === 0 && !c.hw,
    title: () => 'Be ready for hot days',
    detail: () => 'Set up check-ins and learn the signs of heat illness.',
  },
];

const TONIGHT_RULE = {
  id: 'night-warm', category: 'home', icon: 'moon', priority: () => 2,
  when: (c) => c.warmNight,
  title: (c) => `Warm night ahead (low ${c.f.temp(c.tonightMin)})`,
  detail: () => 'Take a cool shower before bed, use light bedding and sleep in the coolest room.',
};

const PREPARE_RULES = [
  {
    id: 'heatwave-prepare', category: 'prepare', icon: 'calendar', priority: () => 2, link: '#/people',
    when: (c) => Boolean(c.hw),
    title: (c) => `Heatwave from ${dayWord(c.f.dayLabel(c.hw.startTs, c.now))}: get ready`,
    detail: () => 'Stock up on water, check your fan or A/C, plan where to cool off, and set up check-ins.',
  },
];

/** Build one AdviceItem from a rule. */
function makeItem(rule, c) {
  const item = {
    id: rule.id,
    priority: rule.priority(c),
    category: rule.category,
    title: rule.title(c),
    detail: rule.detail(c),
    icon: rule.iconFor ? rule.iconFor(c) : rule.icon,
  };
  if (rule.link) item.link = rule.link;
  return item;
}

/* ------------------------------------------------------------------------------------------------
 * Context: everything the rules need, worked out once
 * --------------------------------------------------------------------------------------------- */

function buildContext({ bundle, risk, profile, people, emergency, fmt, now }) {
  const hours = bundle.hours;
  const hourRisks = risk.hours;
  const n = Math.min(hours.length, hourRisks.length);
  const timeZone = bundle.timezone || bundle.place?.timezone || 'UTC';
  const f = fmt || makeFormatter({ timeZone });
  const person = normalizeProfile(profile);
  const idx = Math.min(hourIndexAt(hours, now), n - 1);
  const parts = (i) => localParts(hours[i]?.ts, timeZone);

  // Index ranges for the rest of today and for tomorrow (local calendar days).
  const todayKey = parts(idx)?.dateKey ?? null;
  const tomorrowKey = shiftDateKey(todayKey, 1);
  let endToday = idx;
  while (endToday + 1 < n && parts(endToday + 1)?.dateKey === todayKey) endToday++;
  let endTomorrow = endToday;
  while (endTomorrow + 1 < n && parts(endTomorrow + 1)?.dateKey === tomorrowKey) endTomorrow++;

  // Scan the rest of today.
  let H = 0;
  let A = null;
  let aqiWorst = null;
  let uvMax = null;
  let peakLater = null;
  let uvSpan = null; // first stretch from now with UV ≥ 3 (when skin protection is needed)
  let uvSpanOpen = false;
  for (let i = idx; i <= endToday; i++) {
    const hr = hourRisks[i];
    const hp = hours[i] || {};
    H = Math.max(H, isNum(hr?.heatLevel) ? hr.heatLevel : 0);
    if (isNum(hr?.airLevel)) A = Math.max(A ?? 0, hr.airLevel);
    if (isNum(hp.aqi) && (!aqiWorst || hp.aqi > aqiWorst.aqi)) {
      aqiWorst = { aqi: hp.aqi, ts: hp.ts, pollutant: hp.aqiPollutant ?? null };
    }
    if (isNum(hp.uv) && hp.isDay !== false) uvMax = Math.max(uvMax ?? 0, hp.uv);
    if (i > idx && isNum(hr?.feelsLike) && (!peakLater || hr.feelsLike > peakLater.feels)) {
      peakLater = { feels: hr.feelsLike, ts: hr.ts };
    }
    const strongUv = isNum(hp.uv) && hp.uv >= 3;
    if (strongUv && !uvSpan) {
      uvSpan = { startTs: hp.ts, endTs: hp.ts + HOUR_MS, startsNow: i === idx };
      uvSpanOpen = true;
    } else if (strongUv && uvSpanOpen) {
      uvSpan.endTs = hp.ts + HOUR_MS;
    } else if (!strongUv) {
      uvSpanOpen = false;
    }
  }

  // Tonight: 21:00 today → 07:00 tomorrow (the same window risk.js uses for warm nights).
  let tonightMin = null;
  for (let i = idx; i <= endTomorrow; i++) {
    const p = parts(i);
    const inNight = (p?.dateKey === todayKey && p.hour >= 21) || (p?.dateKey === tomorrowKey && p.hour <= 7);
    const t = hours[i]?.temp;
    if (inNight && isNum(t)) tonightMin = tonightMin == null ? t : Math.min(tonightMin, t);
  }

  const nowRisk = hourRisks[idx] || {};
  const today = risk.days?.[nowRisk.dayIndex] ?? null;
  const peak = today?.peakWindow ?? null;
  const heatwave = risk.heatwave ?? null;
  // Does the hottest stretch run to the end of the day? (Then "until 12 am" would read oddly.)
  const peakEnd = peak ? localParts(peak.endTs, timeZone) : null;
  const peakEndsAtMidnight = Boolean(peakEnd) && peakEnd.hour === 0 && peakEnd.minute === 0;
  const c = {
    f,
    now,
    person,
    people: Array.isArray(people) ? people.filter((p) => p && typeof p === 'object') : [],
    emergencyNumber: emergency?.number || '112',
    sensitiveAir: vulnerability(person).sensitiveAir,
    isChild: person.ageGroup === 'baby' || person.ageGroup === 'child',
    levelNow: isNum(nowRisk.level) ? nowRisk.level : 0,
    driverNow: nowRisk.driver || 'none',
    heatNow: isNum(nowRisk.heatLevel) ? nowRisk.heatLevel : 0,
    feelsNow: isNum(nowRisk.feelsLike) ? nowRisk.feelsLike : null,
    aqiNow: isNum(hours[idx]?.aqi) ? hours[idx].aqi : null,
    H,
    A,
    aqiWorst,
    uv: isNum(uvMax) ? uvText(uvMax, f) : null,
    uvSpan,
    peakLater,
    today,
    peak,
    peakEndsAtMidnight,
    tonightMin,
    warmNight: isNum(tonightMin) && tonightMin >= WARM_NIGHT_C && person.homeCooling !== 'ac',
    hw: heatwave && !heatwave.ongoing && todayKey && heatwave.startDate > todayKey ? heatwave : null,
    bestWindow: null,
  };

  // Safest 60-minute walk today or tomorrow (only worth suggesting when it's hot).
  if (H >= 2) {
    const plan = findWindows(bundle, risk, person, {
      activityId: 'walk', durationMinutes: 60, fromIndex: idx, horizonHours: endTomorrow - idx + 1,
      maxResults: 1, fmt: f, now,
    });
    const best = plan.windows[0];
    if (best && best.level < H) c.bestWindow = best;
  }
  return c;
}

/** One or two plain sentences: feels-like now and later, tonight if warm, then air quality. */
function buildSummary(c) {
  const { f } = c;
  const sentences = [];
  if (c.feelsNow == null) {
    sentences.push('No temperature data for this hour.');
  } else {
    let heat = `Feels like ${f.temp(c.feelsNow)} now`;
    if (c.peakLater && c.peakLater.feels - c.feelsNow >= 1) {
      heat += `, up to ${f.temp(c.peakLater.feels)} around ${f.time(c.peakLater.ts)}`;
    }
    if (c.warmNight) heat += `, and it stays warm tonight (low ${f.temp(c.tonightMin)})`;
    sentences.push(`${heat}.`);
  }

  const nowCat = aqiCategory(c.aqiNow);
  const worstCat = c.aqiWorst ? aqiCategory(c.aqiWorst.aqi) : null;
  if (nowCat && worstCat && worstCat.index > nowCat.index) {
    sentences.push(`Air quality is ${nowCat.label.toLowerCase()} now, `
      + `${worstCat.label.toLowerCase()} later (AQI ${Math.round(c.aqiWorst.aqi)}).`);
  } else if (nowCat) {
    sentences.push(`Air quality is ${nowCat.label.toLowerCase()} (AQI ${Math.round(c.aqiNow)}).`);
  } else if (worstCat) {
    sentences.push(`Air quality later today: ${worstCat.label.toLowerCase()} (AQI ${Math.round(c.aqiWorst.aqi)}).`);
  }
  return sentences.join(' ');
}

/* ------------------------------------------------------------------------------------------------
 * Public API
 * --------------------------------------------------------------------------------------------- */

/**
 * Personal advice for "today" at the place, from `now` on.
 * @param {object} input
 * @param {object} input.bundle ForecastBundle.
 * @param {object} input.risk RiskResult from computeRisk() for this bundle and profile.
 * @param {object} input.profile The person's profile.
 * @param {object[]} [input.people=[]] People the user checks on (Person objects with a `name`).
 * @param {{number:string}} [input.emergency={number:'112'}] Local emergency number.
 * @param {object} [input.fmt] Formatter (units, clock, place time zone).
 * @param {number} [input.now=Date.now()] Epoch ms ("now" is the replay clock during a replay).
 * @returns {{level:number, driver:string, headline:string, summary:string, actions:object[], tonight:object|null,
 *   prepare:object[], context:object|null}}
 *   actions: AdviceItems sorted by priority (1 first), at most 8, unique ids. `context` (extra) holds the
 *   rule inputs (H, A, uvMax, tonightMin, heatwave) for views that want to show them.
 */
export function buildAdvice({ bundle, risk, profile, people = [], emergency = { number: '112' }, fmt, now = Date.now() } = {}) {
  const hasData = Array.isArray(bundle?.hours) && bundle.hours.length > 0
    && Array.isArray(risk?.hours) && risk.hours.length > 0;
  if (!hasData) {
    return {
      level: 0,
      driver: 'none',
      headline: 'No forecast yet',
      summary: 'Choose a place to see your heat and air-quality advice.',
      actions: [],
      tonight: null,
      prepare: [],
      context: null,
    };
  }

  const c = buildContext({ bundle, risk, profile, people, emergency, fmt, now: isNum(now) ? now : Date.now() });

  const seen = new Set();
  const actions = ACTION_RULES
    .filter((rule) => rule.when(c))
    .map((rule) => makeItem(rule, c))
    .sort((a, b) => a.priority - b.priority) // stable sort: table order breaks ties
    .filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    })
    .slice(0, MAX_ACTIONS);

  const level = c.levelNow;
  const driver = level === 0 ? 'none' : c.driverNow;
  return {
    level,
    driver,
    headline: headlineFor(level, driver),
    summary: buildSummary(c),
    actions,
    tonight: TONIGHT_RULE.when(c) ? makeItem(TONIGHT_RULE, c) : null,
    prepare: PREPARE_RULES.filter((rule) => rule.when(c)).map((rule) => makeItem(rule, c)),
    context: {
      heatNow: c.heatNow,
      heatMax: c.H,
      airMax: c.A,
      uvMax: c.uv ? c.uv.shown : null,
      tonightMin: c.tonightMin,
      warmNight: c.warmNight,
      levelLabel: LEVELS[level].label,
      heatwave: c.hw,
    },
  };
}
