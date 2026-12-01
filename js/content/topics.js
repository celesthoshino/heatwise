/**
 * Learn topics: who is most at risk, keeping a home cool, air quality and smoke, and UV.
 *
 * Sources (see js/content/sources.js for the full list):
 *  - CDC extreme heat and heat-related illness guidance
 *  - US EPA AirNow: AQI basics, wildfire smoke guidance
 *  - WHO: the UV index
 *  - WHO heat fact sheet and the BC Coroners Service heat-dome review (statistics, quoted exactly)
 *
 * Each export returns the body of one Learn section as SafeHTML. Temperatures use the user's units.
 */
import { html, icon } from '../ui.js';
import { AQI_CATEGORIES, UV_CATEGORIES } from '../science.js';
import { preciseTemp, externalLink } from './text.js';
import { SOURCES } from './sources.js';

/** Above about this temperature a fan can't prevent heat illness (same value as advice.js). */
export const FAN_LIMIT_C = 35;

/* ------------------------------------------------------------------------------------------------
 * Who is most at risk
 * ---------------------------------------------------------------------------------------------- */

const RISK_GROUPS = [
  { icon: 'user', title: 'Older adults', text: 'Especially people over 75. Older bodies don’t adjust to sudden changes in temperature as well as younger ones.' },
  { icon: 'baby', title: 'Babies and young children', text: 'They rely on other people to keep them cool and give them enough to drink.' },
  { icon: 'activity', title: 'Long-term health conditions', text: 'Heart, lung or kidney disease, diabetes and mental health conditions can make heat harder to cope with.' },
  { icon: 'pill', title: 'Some medicines', text: 'Water pills, some blood pressure medicines, antidepressants, antipsychotics and antihistamines. Keep taking them, but ask a pharmacist or doctor.' },
  { icon: 'heart', title: 'Pregnancy', text: 'Heat can be harder on the body during pregnancy. Rest somewhere cool and drink often.' },
  { icon: 'home', title: 'Living alone', text: 'No one may notice if they start to feel unwell. On hot days, a call or visit at least twice a day helps.' },
  { icon: 'fan', title: 'Homes without air-conditioning', text: 'Homes can heat up during a heatwave and stay hot at night. A few hours somewhere air-conditioned helps the body recover.' },
  { icon: 'hardhat', title: 'Outdoor workers and athletes', text: 'Hard work in the heat builds up body heat. Take breaks in the shade and drink water often.' },
  { icon: 'thermometer', title: 'People not used to the heat', text: 'Visitors, and everyone at the start of a hot season. The body needs 1–2 weeks to adapt.' },
];

/** @returns {import('../ui.js').SafeHTML} */
export function riskSection() {
  return html`<p class="lrn-lead">Heat can make anyone ill. Some people are more likely to get sick, so they need extra care on hot days.</p>
    <ul class="lrn-tiles" role="list">
      ${RISK_GROUPS.map((g) => html`<li class="lrn-tile">
        <span class="icon-circle icon-circle--sm">${icon(g.icon, { size: 18 })}</span>
        <div class="lrn-tile__body"><h3 class="lrn-tile__title">${g.title}</h3><p class="lrn-tile__text">${g.text}</p></div>
      </li>`)}
    </ul>
    <div class="lrn-facts">
      <figure class="lrn-fact">
        <p class="lrn-fact__number">98%</p>
        <figcaption class="lrn-fact__text">of the 619 people who died from the heat in British Columbia during the 2021 heat dome died indoors. 56% lived alone and 67% were 70 or older.
          <span class="lrn-fact__source">${externalLink(SOURCES.bcCoroners.url, 'BC Coroners Service, 2022')}</span></figcaption>
      </figure>
      <figure class="lrn-fact">
        <p class="lrn-fact__number">489,000</p>
        <figcaption class="lrn-fact__text">heat-related deaths a year worldwide (2000–2019). 45% were in Asia and 36% in Europe.
          <span class="lrn-fact__source">${externalLink(SOURCES.whoHeat.url, 'WHO, 2024')}</span></figcaption>
      </figure>
    </div>
    <p class="lrn-cta">${icon('users', { size: 18 })}<span>Many heat deaths happen at home. <a href="#/people">Set up check-ins</a> for neighbours and family, and tell HeatWise about yourself in <a href="#/settings">Settings</a> so your warnings fit you.</span></p>`;
}

/* ------------------------------------------------------------------------------------------------
 * Keep your home cool
 * ---------------------------------------------------------------------------------------------- */

/**
 * @param {{ fmt: object }} input
 * @returns {import('../ui.js').SafeHTML}
 */
export function homeSection({ fmt }) {
  const groups = [
    {
      icon: 'sun', title: 'During the day',
      items: [
        'Close curtains and blinds on windows that get sun.',
        'Keep windows shut while it is hotter outside than inside.',
        'Avoid using the oven or stove in the hottest hours.',
        'Switch off lights and devices you don’t need. They add heat.',
      ],
    },
    {
      icon: 'moon', title: 'At night',
      items: [
        'Open windows when it is cooler outside, if it is safe to.',
        'Sleep in the coolest room, with light bedding.',
        'Take a cool shower before bed.',
      ],
    },
    {
      icon: 'droplet', title: 'Cool your body',
      items: [
        'Take cool showers or baths.',
        'Put cool, damp cloths on your skin.',
        'Drink water regularly, before you feel thirsty.',
        'Wear light, loose, light-coloured clothes.',
      ],
    },
  ];
  return html`<div class="lrn-columns">
      ${groups.map((g) => html`<div class="lrn-group">
        <h3 class="lrn-group__title">${icon(g.icon, { size: 18 })}<span>${g.title}</span></h3>
        <ul class="lrn-list">${g.items.map((item) => html`<li>${item}</li>`)}</ul>
      </div>`)}
    </div>
    <div class="note note--risk risk-2 lrn-callout">
      ${icon('fan', { size: 22 })}
      <div>
        <h3 class="lrn-callout__title">A fan isn’t enough in serious heat</h3>
        <p>Fans move air and can make you feel more comfortable. But when it is about ${preciseTemp(fmt, FAN_LIMIT_C)} or hotter, a fan can’t prevent heat illness. A cool shower or bath, or a few hours somewhere air-conditioned, cools you much better.</p>
      </div>
    </div>
    <div class="lrn-columns lrn-columns--2">
      <div class="lrn-group">
        <h3 class="lrn-group__title">${icon('map-pin', { size: 18 })}<span>Know where to cool off</span></h3>
        <p class="lrn-text">Libraries, shopping centres, community centres and official cooling centres are good places to spend the hottest hours. Save your nearby options in <a href="#/plan">Plan → Your cool places</a>, and check your local government’s list of cooling centres.</p>
      </div>
      <div class="lrn-group">
        <h3 class="lrn-group__title">${icon('calendar', { size: 18 })}<span>Before a heatwave</span></h3>
        <ul class="lrn-list">
          <li>Check that your fan or air-conditioner works.</li>
          <li>Stock up on drinking water.</li>
          <li>Plan where you will go to cool off.</li>
          <li>Arrange check-ins with family or neighbours.</li>
        </ul>
      </div>
    </div>`;
}

/* ------------------------------------------------------------------------------------------------
 * Air quality and smoke
 * ---------------------------------------------------------------------------------------------- */

/** What to do in each US AQI category (EPA AirNow activity guidance, in plain words). */
const AQI_ACTIONS = {
  good: 'A great day to be active outside.',
  moderate: 'People who are unusually sensitive to air pollution: consider shorter, lighter outdoor activity.',
  usg: 'Sensitive groups: make long or intense activity shorter and lighter, and take more breaks.',
  unhealthy: 'Everyone: cut back on long or intense activity. Sensitive groups: avoid it, or move it indoors.',
  'very-unhealthy': 'Everyone: avoid long or intense activity outside. Sensitive groups: avoid all physical activity outdoors.',
  hazardous: 'Everyone: avoid all physical activity outdoors. Stay inside with clean air.',
};

/** Swatch colour class per AQI category (the app's risk colours; Hazardous gets EPA's maroon). */
const AQI_SWATCH = ['risk-0', 'risk-1', 'risk-2', 'risk-3', 'risk-4', 'lrn-swatch--maroon'];

const range = (c) => (c.max == null ? `${c.min}+` : `${c.min}–${c.max}`);

/** @returns {import('../ui.js').SafeHTML} */
export function airSection() {
  return html`<p class="lrn-lead">The Air Quality Index (AQI) runs from 0 to 500. The higher the number, the more polluted the air. HeatWise uses the US AQI.</p>
    <div class="table-wrap lrn-table">
      <table class="table">
        <caption>US Air Quality Index: what each level means and what to do</caption>
        <thead><tr><th scope="col">Air quality</th><th scope="col">What to do</th></tr></thead>
        <tbody>
          ${AQI_CATEGORIES.map((c, i) => html`<tr>
            <th scope="row" class="lrn-table__level">
              <span class="lrn-table__name"><span class="lrn-swatch ${AQI_SWATCH[i]}" aria-hidden="true"></span>${c.label}</span>
              <span class="lrn-table__range">AQI ${range(c)}</span>
            </th>
            <td>${AQI_ACTIONS[c.key] ?? ''}</td>
          </tr>`)}
        </tbody>
      </table>
    </div>
    <p class="lrn-text"><strong>Sensitive groups</strong> are children and teenagers, older adults, pregnant people, people with heart or lung disease (such as asthma), and people who are active or work outdoors.</p>
    <div class="lrn-columns">
      <div class="lrn-group">
        <h3 class="lrn-group__title">${icon('air', { size: 18 })}<span>Wildfire smoke</span></h3>
        <p class="lrn-text">Smoke is full of tiny particles (PM2.5) that can get deep into your lungs.</p>
        <ul class="lrn-list">
          <li>Stay inside with windows and doors closed.</li>
          <li>Set your air-conditioner to recirculate, if you have one.</li>
          <li>Don’t add pollution indoors: avoid smoking, burning candles and frying food.</li>
          <li>If it is too hot to keep the windows shut, go somewhere cooler with cleaner air, such as a library or shopping centre.</li>
        </ul>
      </div>
      <div class="lrn-group">
        <h3 class="lrn-group__title">${icon('shield', { size: 18 })}<span>Masks</span></h3>
        <ul class="lrn-list">
          <li>A well-fitted <strong>N95 or FFP2</strong> mask filters smoke particles. Cloth and surgical masks don’t.</li>
          <li>It only works if it seals around your nose and mouth.</li>
          <li>These masks may not fit children well.</li>
          <li>If you have a heart or lung condition, ask your doctor before using one.</li>
        </ul>
      </div>
      <div class="lrn-group">
        <h3 class="lrn-group__title">${icon('home', { size: 18 })}<span>Clean the air indoors</span></h3>
        <p class="lrn-text">A portable air cleaner with a <strong>HEPA filter</strong> can clean the air in one room. Make that your “clean room” and spend most of your time there while it is smoky.</p>
      </div>
    </div>`;
}

/* ------------------------------------------------------------------------------------------------
 * UV
 * ---------------------------------------------------------------------------------------------- */

/** WHO protection advice by UV category key. */
const UV_ADVICE = {
  low: 'You can safely stay outside.',
  moderate: 'Seek shade during midday hours. Cover up, and wear a hat, sunglasses and sunscreen.',
  high: 'Seek shade during midday hours. Cover up, and wear a hat, sunglasses and sunscreen.',
  'very-high': 'Avoid being outside during midday hours and seek shade. A shirt, sunscreen and a hat are a must.',
  extreme: 'Avoid being outside during midday hours and seek shade. A shirt, sunscreen and a hat are a must.',
};

const UV_SWATCH = ['risk-0', 'risk-1', 'risk-2', 'risk-3', 'risk-4'];

/** UV index range label, e.g. '3–5' or '11+'. */
function uvRange(i) {
  const c = UV_CATEGORIES[i];
  const next = UV_CATEGORIES[i + 1];
  return next ? `${c.min}–${next.min - 1}` : `${c.min}+`;
}

/** @returns {import('../ui.js').SafeHTML} */
export function uvSection() {
  const tips = [
    { icon: 'umbrella', text: 'Stay in the shade, especially around the middle of the day.' },
    { icon: 'shirt', text: 'Wear clothes that cover your arms and legs.' },
    { icon: 'sun', text: 'Wear a wide-brimmed hat.' },
    { icon: 'glasses', text: 'Wear sunglasses that block UV.' },
    { icon: 'droplet', text: 'Use SPF 30+ sunscreen. Put more on every 2 hours, and after swimming or sweating.' },
  ];
  return html`<p class="lrn-lead">The UV index tells you how strong the sun’s ultraviolet rays are. The higher it is, the faster they can harm your skin and eyes. UV can be strong even on cool or cloudy days.</p>
    <ol class="lrn-uv-scale" role="list" aria-label="UV index scale">
      ${UV_CATEGORIES.map((c, i) => html`<li class="lrn-uv-scale__step ${UV_SWATCH[i]}">
        <span class="lrn-uv-scale__range">${uvRange(i)}</span><span class="lrn-uv-scale__label">${c.label}</span>
      </li>`)}
    </ol>
    <div class="table-wrap lrn-table">
      <table class="table">
        <caption>UV index: how to protect yourself (WHO)</caption>
        <thead><tr><th scope="col">UV level</th><th scope="col">Protection</th></tr></thead>
        <tbody>
          ${UV_CATEGORIES.map((c, i) => html`<tr>
            <th scope="row" class="lrn-table__level">
              <span class="lrn-table__name"><span class="lrn-swatch ${UV_SWATCH[i]}" aria-hidden="true"></span>${c.label}</span>
              <span class="lrn-table__range">UV index ${uvRange(i)}</span>
            </th>
            <td>${UV_ADVICE[c.key] ?? ''}</td>
          </tr>`)}
        </tbody>
      </table>
    </div>
    <ul class="lrn-tips" role="list">
      ${tips.map((t) => html`<li class="lrn-tips__item"><span class="icon-circle icon-circle--sm">${icon(t.icon, { size: 18 })}</span><span>${t.text}</span></li>`)}
    </ul>
    <p class="lrn-note">${icon('info', { size: 16 })}<span>HeatWise shows the UV index and tells you when to protect your skin, but UV doesn’t change your heat level. Shade and sunscreen deal with it.</span></p>`;
}
