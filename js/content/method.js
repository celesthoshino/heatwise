/**
 * "How HeatWise works": the risk model (js/risk.js; full detail in METHODOLOGY.md) explained in plain words.
 *
 * Every threshold, band and point value on this page is read from js/risk.js at run time
 * (BASE_THRESHOLDS, vulnerability(), personalThresholds(), wbgtLevel(), airLevel(), uvLevel()),
 * so the explanation can never drift from what the engine actually does. The few rules that
 * risk.js keeps private (day adjustments, warm-night limit, time windows) are copied below with a
 * note pointing at the constant they mirror.
 */
import { html, icon, riskBadge } from '../ui.js';
import { BASE_THRESHOLDS, vulnerability, wbgtLevel, airLevel, uvLevel } from '../risk.js';
import { HEAT_INDEX_MIN_C } from '../science.js';
import { MODEL, THRESHOLD_ROWS, thresholdsTable, factorSummary } from './profile.js';
import { preciseTemp, preciseDelta, externalLink } from './text.js';
import { SOURCES } from './sources.js';

/** risk.js WARM_NIGHT_C: a night whose low stays at or above this gives little relief. */
const WARM_NIGHT_C = 24;
/** NWS: heat index values are for shade and light wind; full sunshine can add up to 15 °F (8.3 °C). */
const FULL_SUN_EXTRA_C = 15 / 1.8;
/** climate.js buildNormals default window (± days) and api.js loadNormals default years. */
const NORMALS_WINDOW_DAYS = 15;
const NORMALS_YEARS = 10;

/* ------------------------------------------------------------------------------------------------
 * Numbers read from the engine
 * ---------------------------------------------------------------------------------------------- */

/**
 * The smallest value (scanning upwards in `step`s) at which `levelOf(value)` is exactly `level`.
 * Used to read band edges straight out of the risk functions. A level the scale jumps over (for
 * example sensitive groups going straight from Low to High at AQI 101) has no start: null.
 * @returns {number|null}
 */
function bandStart(levelOf, level, { from, to, step }) {
  const steps = Math.round((to - from) / step);
  for (let i = 0; i <= steps; i++) {
    const value = Math.round((from + i * step) * 100) / 100;
    if (levelOf(value) === level) return value;
  }
  return null;
}

/** One example profile per vulnerability factor, strongest first. */
const FACTOR_EXAMPLES = [
  { ageGroup: 'senior' }, { ageGroup: 'baby' }, { ageGroup: 'older' }, { ageGroup: 'child' },
  { pregnant: true }, { conditions: ['other'] }, { medications: true }, { homeCooling: 'none' },
  { acclimatized: false }, { homeCooling: 'fan' }, { livesAlone: true },
];

let cachedBands = null;

/** Band edges and factor points, worked out once. */
function engineNumbers() {
  if (cachedBands) return cachedBands;
  const levels = [1, 2, 3, 4];
  const wbgt = (exertion) => levels.map((l) => bandStart((v) => wbgtLevel(v, exertion, 0), l, { from: 10, to: 45, step: 0.1 }));
  const air = (profile) => levels.map((l) => bandStart((v) => airLevel(v, profile), l, { from: 0, to: 500, step: 1 }));
  cachedBands = {
    factors: FACTOR_EXAMPLES.map((p) => vulnerability(p).factors[0]).filter(Boolean),
    wbgtModerate: wbgt('moderate'),
    wbgtHeavy: wbgt('heavy'),
    airGeneral: air({}),
    airSensitive: air({ ageGroup: 'older' }),
    airLung: air({ conditions: ['lung'] }),
    uv: levels.map((l) => bandStart(uvLevel, l, { from: 0, to: 15, step: 0.1 })),
  };
  return cachedBands;
}

/* ------------------------------------------------------------------------------------------------
 * Markup helpers
 * ---------------------------------------------------------------------------------------------- */

/** One numbered step of the explanation. */
function step(n, title, body) {
  return html`<li class="lrn-step">
    <span class="lrn-step__num" aria-hidden="true">${n}</span>
    <h3 class="lrn-step__title"><span class="visually-hidden">Step ${n}: </span>${title}</h3>
    <div class="lrn-step__body">${body}</div>
  </li>`;
}

/** A level badge row: [badge] from {value}. */
function levelScale(values, format) {
  return html`<ul class="lrn-scale" role="list">
    ${THRESHOLD_ROWS.map(({ level }, i) => html`<li class="lrn-scale__item">
      ${riskBadge(level, { size: 'sm' })}<span class="lrn-scale__value">from <strong>${format(values[i])}</strong></span>
    </li>`)}
  </ul>`;
}

/** An adjustment row with a +1 / −1 marker. */
function adjustment(effect, text) {
  const up = effect > 0;
  return html`<li class="lrn-adjust ${up ? 'lrn-adjust--up' : 'lrn-adjust--down'}">
    <span class="lrn-adjust__effect" aria-hidden="true">${up ? '+1' : '−1'}</span>
    <span><span class="visually-hidden">${up ? 'One level higher' : 'One level lower'}: </span>${text}</span>
  </li>`;
}

const aqiText = (v) => (v == null ? '–' : `AQI ${v}+`);

/** Sensitive groups skip Caution and go straight to High, except people with a lung condition. */
function sensitiveAirCell(n, i) {
  if (n.airSensitive[i] != null) return aqiText(n.airSensitive[i]);
  if (i === 0 && n.airLung[0] != null) return html`${aqiText(n.airLung[0])}<span class="lrn-cell-note">with a lung condition; others go straight to High</span>`;
  return '–';
}

/* ------------------------------------------------------------------------------------------------
 * The section
 * ---------------------------------------------------------------------------------------------- */

/**
 * Body of Learn → "How HeatWise works".
 * @param {{ fmt: object, profile: object, bundle?: object|null, place?: object|null }} input
 * @returns {import('../ui.js').SafeHTML}
 */
export function methodSection({ fmt, profile, bundle = null, place = null }) {
  const n = engineNumbers();
  const t = (c) => preciseTemp(fmt, c);
  const base = THRESHOLD_ROWS.map(({ key }) => BASE_THRESHOLDS[key]);
  const workHours = fmt.hour12 ? '7 am to 7 pm' : '07:00 to 19:00';
  const nightHours = fmt.hour12 ? '9 pm to 7 am' : '21:00 to 07:00';
  const baseline = Array.isArray(bundle?.normals?.baseline) ? bundle.normals.baseline : null;
  const placeName = bundle?.place?.name ?? place?.name ?? null;

  const steps = [
    step(1, 'Start with the feels-like temperature', html`
      <p>From ${t(HEAT_INDEX_MIN_C)} up, HeatWise uses the US National Weather Service <strong>heat index</strong>, which combines air temperature and humidity. Below that it uses the forecast’s “apparent temperature”, which also counts wind. The number we show is the number we judge.</p>
      <p>The heat index is for shade with a light breeze. In full sun it can feel up to ${preciseDelta(fmt, FULL_SUN_EXTRA_C)} hotter. For work and exercise outside, HeatWise also estimates heat stress in the sun (step 4).</p>
      <p>The standard levels are the National Weather Service heat-index bands:</p>
      ${levelScale(base, t)}`),

    step(2, 'Lower the levels for people who are more at risk', html`
      <p>Each risk factor adds points. Each point lowers all four levels by <strong>${preciseDelta(fmt, MODEL.perPoint)}</strong>, up to ${MODEL.maxPoints} points (${preciseDelta(fmt, MODEL.maxShift)}). Caution never starts below ${t(MODEL.cautionFloor)}.</p>
      <div class="lrn-split">
        <div class="table-wrap lrn-table lrn-table--points">
          <table class="table">
            <caption>Risk factor points</caption>
            <thead><tr><th scope="col">Risk factor</th><th scope="col" class="num">Points</th></tr></thead>
            <tbody>${n.factors.map((f) => html`<tr><th scope="row">${f.label}</th><td class="num">${f.points}</td></tr>`)}</tbody>
          </table>
        </div>
        <div class="lrn-yours">
          <h4 class="lrn-yours__title">Your levels</h4>
          ${thresholdsTable(profile, fmt, { caption: 'Your levels compared with the standard levels', compact: true })}
          ${factorSummary(profile, fmt)}
          <p class="lrn-text"><a href="#/settings/profile">Change your profile in Settings</a></p>
        </div>
      </div>`),

    step(3, 'Compare with what is normal for your place', html`
      <p>The same heat is more dangerous where it is rare, and when it lasts for days. Like the National Weather Service’s HeatRisk, HeatWise compares each day’s forecast high with the last ${NORMALS_YEARS} years of highs at your place for the same time of year (± ${NORMALS_WINDOW_DAYS} days)${baseline ? ` (${placeName ? `${placeName}: ` : ''}${baseline[0]}–${baseline[1]})` : ''}. Then it adjusts every hour that is already at Caution or above:</p>
      <ul class="lrn-adjusts" role="list">
        ${adjustment(-1, 'A typical day for this place and season (not in the hottest 25% of local days), if you are used to the heat and have fewer than 2 points.')}
        ${adjustment(1, 'An unusually hot day: hotter than 95% of local days for the date.')}
        ${adjustment(1, 'The 3rd day or more in a row at High or above. Heat stress builds up.')}
        ${adjustment(1, html`A warm night before the day (low of ${t(WARM_NIGHT_C)} or more, ${nightHours}) without air-conditioning. The body gets little relief.`)}
      </ul>
      <p class="lrn-muted">The total change is kept between one level lower and two levels higher.</p>`),

    step(4, 'Check heat stress for work and exercise', html`
      <p>Hard physical work makes heat more dangerous. HeatWise estimates the <strong>wet-bulb globe temperature (WBGT)</strong>, a heat-stress measure that adds sunshine and wind to heat and humidity. It is worked out from the forecast, so treat it as an <strong>estimate</strong>.</p>
      <p>If you work or exercise outdoors, your level from ${workHours} is at least the WBGT level for moderate effort. The Plan page also uses these bands for active plans, with the heavy-effort bands for runs, sports and work shifts. Each band is lowered by half of your personal shift.</p>
      <div class="table-wrap lrn-table">
        <table class="table">
          <caption>WBGT where each level starts</caption>
          <thead><tr><th scope="col">Level</th><th scope="col" class="num">Moderate effort</th><th scope="col" class="num">Heavy effort</th></tr></thead>
          <tbody>${THRESHOLD_ROWS.map(({ level }, i) => html`<tr>
            <th scope="row">${riskBadge(level, { size: 'sm' })}</th>
            <td class="num">${t(n.wbgtModerate[i])}</td>
            <td class="num">${t(n.wbgtHeavy[i])}</td>
          </tr>`)}</tbody>
        </table>
      </div>
      <p class="lrn-muted">Bands adapted from the Japan Sport Association’s heat-illness guidance for sport, in line with American College of Sports Medicine ranges.</p>`),

    step(5, 'Add air quality', html`
      <p>Air quality uses the US AQI. People in sensitive groups (children, teens, older adults, pregnancy, heart or lung conditions, and outdoor workers) reach each level one band earlier.</p>
      <div class="table-wrap lrn-table">
        <table class="table">
          <caption>US AQI where each level starts</caption>
          <thead><tr><th scope="col">Level</th><th scope="col" class="num">Most people</th><th scope="col" class="num">Sensitive groups</th></tr></thead>
          <tbody>${THRESHOLD_ROWS.map(({ level }, i) => html`<tr>
            <th scope="row">${riskBadge(level, { size: 'sm' })}</th>
            <td class="num">${aqiText(n.airGeneral[i])}</td>
            <td class="num">${sensitiveAirCell(n, i)}</td>
          </tr>`)}</tbody>
        </table>
      </div>`),

    step(6, 'Show UV, but don’t score it', html`
      <p>The UV index (WHO categories: moderate from ${n.uv[0]}, high from ${n.uv[1]}, very high from ${n.uv[2]}, extreme from ${n.uv[3]}) is shown with advice on when to protect your skin. It doesn’t change your level, because shade and sunscreen deal with it.</p>`),

    step(7, 'Put it together', html`
      <ul class="lrn-list">
        <li>Each hour’s level is the <strong>higher</strong> of its heat level and its air level. A day’s level is its worst hour.</li>
        <li>A <strong>heatwave</strong> is flagged when, for a typical adult, there are 3 or more days in a row at High or above that are not typical for your place (in the hottest 25% of local days for the date, when local history is available), or 2 or more days in a row hotter than 95% of local days (and at Caution or above).</li>
        <li><strong>Safest times</strong> on the Plan page are the hours with the lowest level for your activity. For moderate and hard effort the WBGT bands count too (step 4), and air above AQI 100 counts one level higher, because you breathe harder. Among hours at the same level, HeatWise weighs up heat stress, UV, air quality and how soon they start. Heat stress only counts once it is above a comfortable level, so on a cold day it picks a milder hour, not the coldest.</li>
      </ul>`),
  ];

  const limits = [
    'Forecasts can be wrong, and they are less certain several days ahead.',
    'Weather models average over an area. A city street, a top-floor flat or a parked car can be much hotter than the forecast.',
    `Feels-like temperatures are for the shade. In direct sun it can feel up to ${preciseDelta(fmt, FULL_SUN_EXTRA_C)} hotter.`,
    'HeatWise can’t measure the temperature inside your home.',
    'WBGT is an estimate, not a measurement.',
    'Air-quality forecasts only cover about the next 5 days.',
    'Everyone is different. People can get ill below these levels, so listen to your body.',
  ];

  return html`<p class="lrn-lead">HeatWise turns the forecast for each hour into one of five levels, for you. Here is exactly how, in seven steps. The full model is in the open-source code (<code>js/risk.js</code>).</p>
    <ol class="lrn-steps" role="list">${steps}</ol>
    <div class="lrn-limits">
      <h3 class="lrn-group__title">${icon('alert-triangle', { size: 18 })}<span>Limits to keep in mind</span></h3>
      <ul class="lrn-list">${limits.map((x) => html`<li>${x}</li>`)}</ul>
    </div>
    <p class="lrn-muted">References: ${externalLink(SOURCES.nwsHeatIndex.url, 'NWS heat index')}, ${externalLink(SOURCES.nwsHeatRisk.url, 'NWS HeatRisk')}, ${externalLink(SOURCES.airnow.url, 'EPA AirNow AQI')}, ${externalLink(SOURCES.whoUv.url, 'WHO UV index')}.</p>`;
}
