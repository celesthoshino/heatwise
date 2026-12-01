/**
 * Heatwave Replay: real historical events, replayed hour by hour through the same risk engine.
 *
 * Each event is a ForecastBundle saved as JSON in data/replays/ (built by
 * tools/build-replays.mjs from Open-Meteo reanalysis, UV and air-quality history).
 * Climate normals are not stored ready-made. Each file carries compact `normalsInput`
 * (10 years of daily highs and lows). loadReplay() turns it into ClimateNormals with
 * buildNormals() from ./climate.js, so the app and the build share one implementation.
 */

import { normalsFromInput } from './api.js';
import { makeFormatter } from './format.js';

// ---- BEGIN GENERATED PRESETS (tools/build-replays.mjs). Do not edit by hand. ----
export const REPLAY_PRESETS = [
  {
    id: 'pnw-2021',
    title: 'Pacific Northwest heat dome',
    hazard: 'heat',
    place: {
      id: '45.52,-122.68',
      name: 'Portland',
      admin1: 'Oregon',
      country: 'United States',
      countryCode: 'US',
      latitude: 45.52,
      longitude: -122.68,
      timezone: 'America/Los_Angeles',
      source: 'replay',
    },
    dateLabel: 'June 25–30, 2021',
    blurb: 'A “heat dome” settled over the Pacific Northwest and sent Portland to its hottest temperature on record. Watch the danger build, hour by hour.',
    facts: [
      'Portland airport hit {dual:46.7|116} on {day:2021-06-28}, its all-time record, after {one:42.2|108} on the 26th and {one:44.4|112} on the 27th.',
      'Lytton, British Columbia reached {dual:49.6|121.3} on {day:2021-06-29}, Canada’s all-time record.',
      'Hundreds of people died across Oregon, Washington and British Columbia.',
      'In British Columbia, 619 people died from the heat between {md:2021-06-25} and {day:2021-07-01}. 98% died indoors, 56% lived alone and 67% were aged 70 or older. Most lacked adequate cooling (BC Coroners Service, 2022).',
      'Hottest hour in this replay: {t:46.0} at {time:1624921200000} on {date:1624921200000}. The model data averages over a wide area, so single weather stations can read higher.',
      'Peak feels-like temperature (NWS heat index): {t:44.2} at {time:1624917600000} on {date:1624917600000}. Dry air kept it a little below the air temperature.',
      'The feels-like temperature was {t:32.2} or more for 44 hours, including 18 hours at {t:39.4} or more.',
      'Warmest night: it only cooled to {t:26.2} on the night of {nights:2021-06-27|2021-06-28}.',
      'The hottest day’s high, {t:46.0}, beat every late-June day in 2011–2020 by {dt:10.1}.',
      'Open-Meteo has no air-quality model history for this area in 2021, so this replay shows heat only.',
    ],
    sources: [
      {
        label: 'BC Coroners Service: extreme heat death review (2022)',
        url: 'https://www2.gov.bc.ca/assets/gov/birth-adoption-death-marriage-and-divorce/deaths/coroners-service/death-review-panel/extreme_heat_death_review_panel_report.pdf',
      },
      {
        label: 'US National Weather Service: heat index',
        url: 'https://www.weather.gov/safety/heat-index',
      },
      { label: 'Weather and air-quality data: Open-Meteo', url: 'https://open-meteo.com/' },
    ],
    file: 'pnw-2021.json',
    stats: { peakTemp: 46, peakFeels: 44.2, peakAqi: null },
  },
  {
    id: 'uk-2022',
    title: "Britain's first 40°C day",
    hazard: 'heat',
    place: {
      id: '51.51,-0.13',
      name: 'London',
      admin1: 'England',
      country: 'United Kingdom',
      countryCode: 'GB',
      latitude: 51.51,
      longitude: -0.13,
      timezone: 'Europe/London',
      source: 'replay',
    },
    dateLabel: 'July 16–20, 2022',
    blurb: 'In July 2022 the UK passed 40°C for the first time on record. Follow London through the hottest days, hour by hour.',
    facts: [
      'On {day:2022-07-19}, Coningsby in Lincolnshire reached {dual:40.3|104.5}, the first time the UK had ever passed {dual:40|104}. The previous record was {dual:38.7|101.7}.',
      'Hottest hour in this replay: {t:37.9} at {time:1658232000000} on {date:1658232000000}. The model data averages over a wide area, so single weather stations can read higher.',
      'Peak feels-like temperature (NWS heat index): {t:35.9} at {time:1658232000000} on {date:1658232000000}. Dry air kept it a little below the air temperature.',
      'The feels-like temperature was {t:32.2} or more for 15 hours.',
      'Warmest night: it only cooled to {t:20.8} on the night of {nights:2022-07-18|2022-07-19}.',
      'The hottest day’s high, {t:37.9}, beat every mid-July day in 2012–2021 by {dt:2.7}.',
    ],
    sources: [
      {
        label: 'Met Office: record high temperatures verified',
        url: 'https://www.metoffice.gov.uk/about-us/news-and-media/media-centre/weather-and-climate-news/2022/record-high-temperatures-verified',
      },
      { label: 'Weather and air-quality data: Open-Meteo', url: 'https://open-meteo.com/' },
    ],
    file: 'uk-2022.json',
    stats: { peakTemp: 37.9, peakFeels: 35.9, peakAqi: 88 },
  },
  {
    id: 'nyc-2023',
    title: 'Wildfire smoke over New York',
    hazard: 'smoke',
    place: {
      id: '40.71,-74.01',
      name: 'New York',
      admin1: 'New York',
      country: 'United States',
      countryCode: 'US',
      latitude: 40.71,
      longitude: -74.01,
      timezone: 'America/New_York',
      source: 'replay',
    },
    dateLabel: 'June 5–9, 2023',
    blurb: 'Smoke from Canadian wildfires drifted over New York and gave the city its worst air on record. This time the danger is the air, not the heat.',
    facts: [
      'On {day:2023-06-07}, smoke from Canadian wildfires pushed New York City’s AQI to about 484, the city’s worst air on record (ground monitors).',
      'In this replay’s modelled data, air quality peaked at US AQI 161 (Unhealthy) at {time:1686222000000} on {date:1686222000000}.',
      'Fine particles (PM2.5) peaked at 100 µg/m³ at {time:1686182400000} on {date:1686182400000}.',
      'The AQI was above 100 (unhealthy for sensitive groups) for 65 hours, including 45 hours above 150 (Unhealthy).',
      'Modelled air quality (CAMS) is smoother than readings from ground monitors, so this replay’s peak is lower than the worst hours monitors recorded.',
      'It wasn’t a hot week: the highest temperature was {t:25.8}. The danger came from the air.',
    ],
    sources: [
      { label: 'AirNow: AQI basics', url: 'https://www.airnow.gov/aqi/aqi-basics/' },
      { label: 'Weather and air-quality data: Open-Meteo', url: 'https://open-meteo.com/' },
    ],
    file: 'nyc-2023.json',
    stats: { peakTemp: 25.8, peakFeels: 24.7, peakAqi: 161 },
  },
  {
    id: 'delhi-2024',
    title: 'North India heatwave',
    hazard: 'heat',
    place: {
      id: '28.61,77.21',
      name: 'New Delhi',
      admin1: 'Delhi',
      country: 'India',
      countryCode: 'IN',
      latitude: 28.61,
      longitude: 77.21,
      timezone: 'Asia/Kolkata',
      source: 'replay',
    },
    dateLabel: 'May 26–31, 2024',
    blurb: 'Late May 2024 brought days of extreme heat to northern India. Follow New Delhi through scorching afternoons and nights that stay hot.',
    facts: [
      'Hottest hour in this replay: {t:46.0} at {time:1716715800000} on {date:1716715800000}. The model data averages over a wide area, so single weather stations can read higher.',
      'Peak feels-like temperature (NWS heat index): {t:44.4} at {time:1716964200000} on {date:1716964200000}.',
      'The feels-like temperature was {t:32.2} or more for 100 hours, including 51 hours at {t:39.4} or more.',
      'Warmest night: it only cooled to {t:33.0} on the night of {nights:2024-05-29|2024-05-30}.',
      'The hottest day’s high, {t:46.0}, beat every late-May day in 2014–2023 by {dt:0.6}.',
      'The air was poor too: US AQI up to 228 (Very unhealthy), mostly from ozone.',
    ],
    sources: [
      {
        label: 'WHO: Climate change, heat and health',
        url: 'https://www.who.int/news-room/fact-sheets/detail/climate-change-heat-and-health',
      },
      {
        label: 'US National Weather Service: heat index',
        url: 'https://www.weather.gov/safety/heat-index',
      },
      { label: 'Weather and air-quality data: Open-Meteo', url: 'https://open-meteo.com/' },
    ],
    file: 'delhi-2024.json',
    stats: { peakTemp: 46, peakFeels: 44.4, peakAqi: 228 },
  },
];
// ---- END GENERATED PRESETS ----

const loaded = new Map(); // preset id → Promise<ForecastBundle> (each file is fetched once)

/** Tokens that tools/build-replays.mjs writes into facts: {kind:value} or {kind:value|value}. */
const FACT_TOKEN = /\{(t|dt|dual|one|time|date|day|md|nights):([^}|]+)(?:\|([^}]+))?\}/g;
/** Calendar dates in facts ('2021-06-28') are not instants: format them at noon UTC. */
const CALENDAR = makeFormatter({ timeZone: 'UTC' });
const calendarTs = (dateKey) => {
  const [year, month, day] = String(dateKey).split('-').map(Number);
  return Date.UTC(year, month - 1, day, 12);
};

/**
 * A replay fact as this viewer should read it. Values become the viewer's units, 12/24-hour clock and
 * date style, with times in the event's own time zone (the formatter's):
 *   {t:46.0} → '46.0°C' | '115°F'        {dt:10.1} → '10.1°C' | '18.2°F' (a difference)
 *   {dual:46.7|116} → '46.7°C (116°F)' | '116°F (46.7°C)' (official figures, viewer's unit first)
 *   {one:42.2|108} → '42.2°C' | '108°F'  {time:ms} → '16:00' | '4 pm'    {date:ms} → 'Jun 28'
 *   {day:2021-06-28} → 'Jun 28, 2021'    {md:2021-06-28} → 'Jun 28'      {nights:a|b} → 'Jun 27–28'
 * Text without tokens is returned unchanged.
 * @param {string} text a fact from REPLAY_PRESETS
 * @param {object} [fmt] formatter from makeFormatter() (the event's time zone, the viewer's settings)
 * @returns {string}
 */
export function formatReplayFact(text, fmt = makeFormatter()) {
  if (typeof text !== 'string') return '';
  const imperial = fmt.units === 'imperial';
  return text.replace(FACT_TOKEN, (token, kind, a, b) => {
    switch (kind) {
      case 't': return fmt.temp(Number(a), { decimals: imperial ? 0 : 1 });
      case 'dt': return fmt.tempDelta(Number(a), { decimals: 1 });
      case 'dual': return b ? (imperial ? `${b}°F (${a}°C)` : `${a}°C (${b}°F)`) : token;
      case 'one': return b ? (imperial ? `${b}°F` : `${a}°C`) : token;
      case 'time': return fmt.time(Number(a));
      case 'date': return fmt.dateShort(Number(a));
      case 'day': return CALENDAR.date(calendarTs(a));
      case 'md': return CALENDAR.dateShort(calendarTs(a));
      case 'nights': {
        if (!b) return token;
        const [first, second] = [calendarTs(a), calendarTs(b)];
        const sameMonth = CALENDAR.parts(first)?.month === CALENDAR.parts(second)?.month;
        return sameMonth
          ? `${CALENDAR.dateShort(first)}–${CALENDAR.parts(second)?.day}`
          : `${CALENDAR.dateShort(first)} – ${CALENDAR.dateShort(second)}`;
      }
      default: return token;
    }
  });
}

/**
 * Look up a replay preset by id.
 * @param {string} id
 * @returns {object|null}
 */
export function getReplayPreset(id) {
  return REPLAY_PRESETS.find((preset) => preset.id === id) ?? null;
}

/**
 * Load a replay as a ForecastBundle (kind 'replay', source 'file') with climate normals.
 * Each call returns a fresh copy, so callers may change it freely.
 * @param {string} id preset id, e.g. 'pnw-2021'
 * @returns {Promise<object>} ForecastBundle
 * @throws {Error} code 'unknown-replay' | 'network' | 'bad-response'
 */
export async function loadReplay(id) {
  const preset = getReplayPreset(id);
  if (!preset) throw replayError('unknown-replay', `There is no replay called "${id}".`);
  if (!loaded.has(id)) {
    const pending = fetchReplay(preset).catch((error) => {
      loaded.delete(id); // let the next attempt try again
      throw error;
    });
    loaded.set(id, pending);
  }
  return copy(await loaded.get(id));
}

async function fetchReplay(preset) {
  const url = new URL(`../data/replays/${preset.file}`, import.meta.url);
  let response;
  try {
    response = await fetch(url);
  } catch (error) {
    throw replayError('network', "Couldn't load this replay. Check your connection and try again.", error);
  }
  if (!response.ok) {
    throw replayError('network', `Couldn't load this replay (error ${response.status}).`);
  }

  let bundle;
  try {
    bundle = await response.json();
  } catch (error) {
    throw replayError('bad-response', 'This replay file is damaged.', error);
  }
  if (!Array.isArray(bundle?.hours) || bundle.hours.length === 0 || !bundle.replay) {
    throw replayError('bad-response', 'This replay file is incomplete.');
  }

  const { normalsInput, ...rest } = bundle;
  return {
    ...rest,
    kind: 'replay',
    source: 'file',
    stale: false,
    normals: await normalsFromInput(normalsInput), // null if climate.js is unavailable
  };
}

function replayError(code, message, cause) {
  const error = cause === undefined ? new Error(message) : new Error(message, { cause });
  error.name = 'ReplayError';
  error.code = code;
  return error;
}

function copy(value) {
  return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}
