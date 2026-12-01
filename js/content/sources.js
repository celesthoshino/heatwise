/**
 * Where HeatWise's facts and data come from, what stays private, and the medical disclaimer.
 * Only these verified, sourced statistics are quoted anywhere in the app.
 */
import { html, icon } from '../ui.js';
import { ATTRIBUTION } from '../api.js';
import { externalLink } from './text.js';

/** Every outside source the app cites, keyed for reuse. */
export const SOURCES = Object.freeze({
  cdc: {
    label: 'CDC: Heat-related illnesses (signs, symptoms and first aid)',
    url: 'https://www.cdc.gov/extreme-heat/signs-symptoms/index.html',
  },
  whoHeat: {
    label: 'WHO: Climate change, heat and health (fact sheet)',
    url: 'https://www.who.int/news-room/fact-sheets/detail/climate-change-heat-and-health',
  },
  bcCoroners: {
    label: 'BC Coroners Service: Extreme heat death review panel report (2022)',
    url: 'https://www2.gov.bc.ca/assets/gov/birth-adoption-death-marriage-and-divorce/deaths/coroners-service/death-review-panel/extreme_heat_death_review_panel_report.pdf',
  },
  metOffice: {
    label: 'Met Office: Record high temperatures verified (2022)',
    url: 'https://www.metoffice.gov.uk/about-us/news-and-media/media-centre/weather-and-climate-news/2022/record-high-temperatures-verified',
  },
  airnow: {
    label: 'US EPA AirNow: AQI basics',
    url: 'https://www.airnow.gov/aqi/aqi-basics/',
  },
  whoUv: {
    label: 'WHO: The ultraviolet (UV) index',
    url: 'https://www.who.int/news-room/questions-and-answers/item/radiation-the-ultraviolet-(uv)-index',
  },
  nwsHeatIndex: {
    label: 'US National Weather Service: Heat index',
    url: 'https://www.weather.gov/safety/heat-index',
  },
  nwsHeatRisk: {
    label: 'US National Weather Service: HeatRisk',
    url: 'https://www.wpc.ncep.noaa.gov/heatrisk/',
  },
  openMeteo: {
    label: 'Open-Meteo: free weather and air-quality data',
    url: 'https://open-meteo.com/',
  },
});

/** Grouped for the Sources section. */
const SOURCE_GROUPS = [
  { title: 'Health guidance', icon: 'first-aid', keys: ['cdc', 'airnow', 'whoUv'] },
  { title: 'Facts and figures', icon: 'chart-bar', keys: ['whoHeat', 'bcCoroners', 'metOffice'] },
  { title: 'How risk is measured', icon: 'thermometer', keys: ['nwsHeatIndex', 'nwsHeatRisk'] },
  { title: 'Weather and air-quality data', icon: 'cloud-sun', keys: ['openMeteo'] },
];

/** What happens to your data, in plain words. */
export const PRIVACY_POINTS = Object.freeze([
  { icon: 'lock', text: 'No account, no sign-up, no ads and no tracking.' },
  { icon: 'home', text: 'Your profile, places, people and checklist are saved only in this browser, on this device.' },
  { icon: 'globe', text: 'To get a forecast, HeatWise sends only the place’s coordinates to Open-Meteo. A place search sends the name you type.' },
  { icon: 'locate', text: '“Use my location” rounds your position to about 1 km, then asks BigDataCloud for the town name.' },
]);

/**
 * The medical disclaimer.
 * @param {{ number: string }} input
 * @returns {string}
 */
export function disclaimerText({ number }) {
  return 'HeatWise gives general information to help you plan for hot and smoky days. It is not medical advice, '
    + 'and it can’t tell you whether someone is ill. Forecasts can be wrong. If you think someone has heat stroke, '
    + `or you are worried, call ${number}.`;
}

/**
 * Body of the "Sources & privacy" section.
 * @param {{ number: string }} input
 * @returns {import('../ui.js').SafeHTML}
 */
export function sourcesSection({ number }) {
  return html`<div class="lrn-columns lrn-columns--2">
      ${SOURCE_GROUPS.map((g) => html`<div class="lrn-group">
        <h3 class="lrn-group__title">${icon(g.icon, { size: 18 })}<span>${g.title}</span></h3>
        <ul class="lrn-links" role="list">
          ${g.keys.map((key) => html`<li>${externalLink(SOURCES[key].url, SOURCES[key].label)}</li>`)}
        </ul>
      </div>`)}
    </div>
    <p class="lrn-attribution">${ATTRIBUTION} Place search by Open-Meteo. Town names for “Use my location” by BigDataCloud.</p>
    <div class="lrn-columns lrn-columns--2">
      <div class="lrn-group" id="learn-privacy">
        <h3 class="lrn-group__title">${icon('shield-check', { size: 18 })}<span>Your privacy</span></h3>
        <ul class="lrn-plain-list" role="list">
          ${PRIVACY_POINTS.map((p) => html`<li>${icon(p.icon, { size: 16 })}<span>${p.text}</span></li>`)}
        </ul>
        <p class="lrn-text">You can delete everything at any time in <a href="#/settings/privacy">Settings → Privacy &amp; data</a>.</p>
      </div>
      <div class="lrn-group">
        <h3 class="lrn-group__title">${icon('first-aid', { size: 18 })}<span>Not medical advice</span></h3>
        <p class="lrn-text">${disclaimerText({ number })}</p>
        <p class="lrn-text">HeatWise is free and open source (MIT licence).</p>
      </div>
    </div>`;
}
