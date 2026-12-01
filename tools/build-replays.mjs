#!/usr/bin/env node
/**
 * Build the Heatwave Replay data (and, on request, capture the test fixtures).
 *
 *   node tools/build-replays.mjs             build data/replays/*.json and refresh REPLAY_PRESETS in js/replay.js
 *   node tools/build-replays.mjs --refresh   ignore the local download cache and fetch everything again
 *   node tools/build-replays.mjs --fixtures  capture raw API responses for tests/fixtures/ (Alice Springs)
 *
 * Data (Open-Meteo, CC BY 4.0, no API key):
 *   - Historical Weather API (reanalysis): hourly weather, daily sunrise/sunset, and 10 years of
 *     daily highs/lows before the event, used for the "normal for this place" baseline
 *   - Historical Forecast API: hourly UV index (the reanalysis has no UV)
 *   - Air Quality API (CAMS): hourly US AQI and pollutants (null where the model has no history)
 *
 * Zero dependencies (Node 22+, global fetch). Requests run one at a time with a short pause, and
 * responses are cached in the OS temp folder, so re-running the build is fast and polite.
 */

import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import {
  AIR_HOURLY, ATTRIBUTION, ENDPOINTS, FORECAST_HOURLY,
  airQualityUrl, archiveDailyUrl, consecutiveDates, forecastUrl, localMidnight,
  normalizeForecast, normalsInputFromArchive, zoneOffsetSeconds, zonedParts,
} from '../js/api.js';
import { geocodingUrl, makePlaceId } from '../js/geo.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'data', 'replays');
const FIXTURE_DIR = path.join(ROOT, 'tests', 'fixtures');
const REPLAY_MODULE = path.join(ROOT, 'js', 'replay.js');
const CACHE_DIR = path.join(os.tmpdir(), 'heatwise-build-cache');
const HISTORICAL_FORECAST = 'https://historical-forecast-api.open-meteo.com/v1/forecast';
const COMMON_PARAMS = { timezone: 'auto', timeformat: 'unixtime', wind_speed_unit: 'ms' };
const HOUR_MS = 3600 * 1000;
const PAUSE_MS = 1200;   // between network requests
const BASELINE_YEARS = 10;

const args = new Set(process.argv.slice(2));
const REFRESH = args.has('--refresh');

// Node's "happy eyeballs" gives each address only 250 ms. On slow links that fails for
// dual-stack hosts (IPv4 too slow, IPv6 unreachable), so allow more time per attempt.
net.setDefaultAutoSelectFamilyAttemptTimeout?.(2500);

/* ------------------------------------------------------------------------------------------ */
/* Sources and verified facts. Only add statistics from a cited, reliable source.             */
/*                                                                                            */
/* Facts carry tokens that the app formats in the viewer's units, clock and date style        */
/* (formatReplayFact() in js/replay.js): {dual:°C|°F} an official figure in both units, the   */
/* viewer's first; {one:°C|°F} the same in the viewer's unit only; {day:YYYY-MM-DD}           */
/* 'Jun 28, 2021'; {md:YYYY-MM-DD} 'Jun 28'. Computed facts also use {t:°C}, {dt:°C}           */
/* (a difference), {time:ms}, {date:ms} and {nights:YYYY-MM-DD|YYYY-MM-DD}.                   */
/* ------------------------------------------------------------------------------------------ */

const SOURCES = {
  bcCoroners: {
    label: 'BC Coroners Service: extreme heat death review (2022)',
    url: 'https://www2.gov.bc.ca/assets/gov/birth-adoption-death-marriage-and-divorce/deaths/coroners-service/death-review-panel/extreme_heat_death_review_panel_report.pdf',
  },
  metOffice: {
    label: 'Met Office: record high temperatures verified',
    url: 'https://www.metoffice.gov.uk/about-us/news-and-media/media-centre/weather-and-climate-news/2022/record-high-temperatures-verified',
  },
  airNow: { label: 'AirNow: AQI basics', url: 'https://www.airnow.gov/aqi/aqi-basics/' },
  whoHeat: {
    label: 'WHO: Climate change, heat and health',
    url: 'https://www.who.int/news-room/fact-sheets/detail/climate-change-heat-and-health',
  },
  nwsHeatIndex: { label: 'US National Weather Service: heat index', url: 'https://www.weather.gov/safety/heat-index' },
  openMeteo: { label: 'Weather and air-quality data: Open-Meteo', url: 'https://open-meteo.com/' },
};

const EVENTS = [
  {
    id: 'pnw-2021',
    title: 'Pacific Northwest heat dome',
    hazard: 'heat',
    place: { name: 'Portland', admin1: 'Oregon', country: 'United States', countryCode: 'US', latitude: 45.52, longitude: -122.68 },
    expectedTimezone: 'America/Los_Angeles',
    from: '2021-06-25',
    to: '2021-06-30',
    start: { date: '2021-06-26', hour: 6 },
    dateLabel: 'June 25–30, 2021',
    blurb: 'A “heat dome” settled over the Pacific Northwest and sent Portland to its hottest temperature on record. Watch the danger build, hour by hour.',
    verifiedFacts: [
      'Portland airport hit {dual:46.7|116} on {day:2021-06-28}, its all-time record, after {one:42.2|108} on the 26th and {one:44.4|112} on the 27th.',
      'Lytton, British Columbia reached {dual:49.6|121.3} on {day:2021-06-29}, Canada’s all-time record.',
      'Hundreds of people died across Oregon, Washington and British Columbia.',
      'In British Columbia, 619 people died from the heat between {md:2021-06-25} and {day:2021-07-01}. 98% died indoors, 56% lived alone and 67% were aged 70 or older. Most lacked adequate cooling (BC Coroners Service, 2022).',
    ],
    sources: [SOURCES.bcCoroners, SOURCES.nwsHeatIndex, SOURCES.openMeteo],
  },
  {
    id: 'uk-2022',
    title: "Britain's first 40°C day",
    hazard: 'heat',
    place: { name: 'London', admin1: 'England', country: 'United Kingdom', countryCode: 'GB', latitude: 51.51, longitude: -0.13 },
    expectedTimezone: 'Europe/London',
    from: '2022-07-16',
    to: '2022-07-20',
    start: { date: '2022-07-17', hour: 6 },
    dateLabel: 'July 16–20, 2022',
    blurb: 'In July 2022 the UK passed 40°C for the first time on record. Follow London through the hottest days, hour by hour.',
    verifiedFacts: [
      'On {day:2022-07-19}, Coningsby in Lincolnshire reached {dual:40.3|104.5}, the first time the UK had ever passed {dual:40|104}. The previous record was {dual:38.7|101.7}.',
    ],
    sources: [SOURCES.metOffice, SOURCES.openMeteo],
  },
  {
    id: 'nyc-2023',
    title: 'Wildfire smoke over New York',
    hazard: 'smoke',
    place: { name: 'New York', admin1: 'New York', country: 'United States', countryCode: 'US', latitude: 40.71, longitude: -74.01 },
    expectedTimezone: 'America/New_York',
    from: '2023-06-05',
    to: '2023-06-09',
    start: { date: '2023-06-06', hour: 6 },
    dateLabel: 'June 5–9, 2023',
    blurb: 'Smoke from Canadian wildfires drifted over New York and gave the city its worst air on record. This time the danger is the air, not the heat.',
    verifiedFacts: [
      'On {day:2023-06-07}, smoke from Canadian wildfires pushed New York City’s AQI to about 484, the city’s worst air on record (ground monitors).',
    ],
    sources: [SOURCES.airNow, SOURCES.openMeteo],
  },
  {
    id: 'delhi-2024',
    title: 'North India heatwave',
    hazard: 'heat',
    place: { name: 'New Delhi', admin1: 'Delhi', country: 'India', countryCode: 'IN', latitude: 28.61, longitude: 77.21 },
    expectedTimezone: 'Asia/Kolkata',
    from: '2024-05-26',
    to: '2024-05-31',
    start: { date: '2024-05-27', hour: 6 },
    dateLabel: 'May 26–31, 2024',
    blurb: 'Late May 2024 brought days of extreme heat to northern India. Follow New Delhi through scorching afternoons and nights that stay hot.',
    verifiedFacts: [], // facts for this event come from the data only
    sources: [SOURCES.whoHeat, SOURCES.nwsHeatIndex, SOURCES.openMeteo],
  },
];

/* ------------------------------------------------------------------------------------------ */
/* Small helpers                                                                               */
/* ------------------------------------------------------------------------------------------ */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round1 = (x) => (typeof x === 'number' && Number.isFinite(x) ? Math.round(x * 10) / 10 : null);
const cToF = (c) => (c * 9) / 5 + 32;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const AQI_CATEGORIES = [
  [50, 'Good'], [100, 'Moderate'], [150, 'Unhealthy for sensitive groups'],
  [200, 'Unhealthy'], [300, 'Very unhealthy'], [Infinity, 'Hazardous'],
];
const POLLUTANT_LABELS = {
  pm2_5: 'fine particles (PM2.5)',
  pm10: 'coarse particles (PM10)',
  ozone: 'ozone',
  nitrogen_dioxide: 'nitrogen dioxide',
};

function withQuery(base, params) {
  return `${base}?${new URLSearchParams(params).toString().replace(/%2C/gi, ',')}`;
}

function shiftDate(dateKey, days) {
  const [year, month, day] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function daysInclusive(from, to) {
  return Math.round((Date.parse(to) - Date.parse(from)) / (24 * HOUR_MS)) + 1;
}

function argMax(items, valueOf) {
  let best = -1;
  let bestValue = -Infinity;
  items.forEach((item, i) => {
    const value = valueOf(item);
    if (value !== null && value !== undefined && value > bestValue) {
      best = i;
      bestValue = value;
    }
  });
  return best;
}

const maxOf = (values) => (values.length ? Math.max(...values) : null);
const minOf = (values) => (values.length ? Math.min(...values) : null);

/**
 * NWS heat index (°C), the same algorithm as heatIndexC() in js/science.js: Steadman's simple
 * formula (which already averages T with a humidity-adjusted temperature), then the Rothfusz
 * regression with the two NWS adjustments at 80 °F or more. Kept here so the build does not
 * depend on another module; tests/api.test.js checks that both agree.
 */
function heatIndexC(tempC, rh) {
  if (tempC < 26.7) return tempC;
  const t = cToF(tempC);
  let hi = 0.5 * (t + 61 + (t - 68) * 1.2 + rh * 0.094);
  if (hi >= 80) {
    hi = -42.379 + 2.04901523 * t + 10.14333127 * rh - 0.22475541 * t * rh - 0.00683783 * t * t
      - 0.05481717 * rh * rh + 0.00122874 * t * t * rh + 0.00085282 * t * rh * rh
      - 0.00000199 * t * t * rh * rh;
    if (rh < 13 && t >= 80 && t <= 112) hi -= ((13 - rh) / 4) * Math.sqrt((17 - Math.abs(t - 95)) / 17);
    else if (rh > 85 && t >= 80 && t <= 87) hi += ((rh - 85) / 10) * ((87 - t) / 5);
  }
  return ((hi - 32) * 5) / 9;
}

/** Feels-like as the app judges it (same rule as js/science.js). */
function feelsLike(hour) {
  if (hour.temp === null) return null;
  if (hour.temp >= 26.7 && hour.humidity !== null) return heatIndexC(hour.temp, hour.humidity);
  return hour.apparent ?? hour.temp;
}

/*
 * Text helpers for computed facts. They write tokens (see "Sources and verified facts"), so the app
 * shows each value in the viewer's units, 12/24-hour clock and date style, in the event's time zone.
 */
const tempText = (c) => `{t:${c.toFixed(1)}}`;
const deltaText = (dc) => `{dt:${dc.toFixed(1)}}`;
const whenText = (ts) => `{time:${ts}} on {date:${ts}}`;
const aqiCategory = (aqi) => AQI_CATEGORIES.find(([limit]) => aqi <= limit)[1];

function timeOfYearText(dateKey) {
  const [, month, day] = dateKey.split('-').map(Number);
  const part = day <= 10 ? 'early' : day <= 20 ? 'mid' : 'late';
  return `${part}-${MONTHS[month - 1]}`;
}

/** 0..364 on a 365-day calendar (29 Feb counts as 28 Feb). */
function dayOfYear365(dateKey) {
  const [, month, day] = dateKey.split('-').map(Number);
  const d = month === 2 && day === 29 ? 28 : day;
  // 2001 is not a leap year, so this counts days on a 365-day calendar.
  return Math.round((Date.UTC(2001, month - 1, d) - Date.UTC(2001, 0, 1)) / (24 * HOUR_MS));
}

/* ------------------------------------------------------------------------------------------ */
/* Network with a polite on-disk cache                                                         */
/* ------------------------------------------------------------------------------------------ */

let lastNetworkCall = 0;

/**
 * GET JSON (raw text kept, too). Cached in the OS temp folder unless --refresh or noCache.
 * @returns {Promise<{ json: any, text: string, fromCache: boolean } | null>} null if optional and failed
 */
async function getJson(url, { optional = false, noCache = false } = {}) {
  const cacheFile = path.join(CACHE_DIR, `${createHash('sha1').update(url).digest('hex')}.json`);
  if (!REFRESH && !noCache) {
    try {
      const text = await readFile(cacheFile, 'utf8');
      return { json: JSON.parse(text), text, fromCache: true };
    } catch {
      // Not cached yet.
    }
  }

  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const wait = lastNetworkCall + PAUSE_MS * attempt - Date.now();
    if (wait > 0) await sleep(wait);
    lastNetworkCall = Date.now();
    try {
      const response = await fetch(url, {
        headers: { 'user-agent': 'HeatWise-replay-builder/1.0' },
        signal: AbortSignal.timeout(60000),
      });
      const text = await response.text();
      if (!response.ok) {
        const reason = safeParse(text)?.reason ?? text.slice(0, 200);
        lastError = new Error(`HTTP ${response.status}: ${reason}`);
        if (response.status < 500) break; // a 4xx will not fix itself
        continue;
      }
      const json = JSON.parse(text);
      await mkdir(CACHE_DIR, { recursive: true });
      await writeFile(cacheFile, text);
      return { json, text, fromCache: false };
    } catch (error) {
      lastError = error;
    }
  }
  if (optional) {
    console.warn(`  ! optional request failed (${lastError?.message}); continuing without it`);
    return null;
  }
  throw new Error(`Request failed: ${url}\n  ${lastError?.message}`);
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------------------------------ */
/* Building one replay                                                                         */
/* ------------------------------------------------------------------------------------------ */

function eventUrls(event) {
  // Open-Meteo stamps every hour with today's UTC offset (so summer data arrives on winter
  // time). Fetch one extra day either side, then cut the window on true local midnights.
  const coords = {
    latitude: event.place.latitude.toFixed(2),
    longitude: event.place.longitude.toFixed(2),
    start_date: shiftDate(event.from, -1),
    end_date: shiftDate(event.to, 1),
  };
  return {
    archive: withQuery(ENDPOINTS.archive, {
      ...coords,
      hourly: FORECAST_HOURLY.filter((name) => name !== 'uv_index').join(','),
      daily: 'temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,sunrise,sunset',
      ...COMMON_PARAMS,
    }),
    uv: withQuery(HISTORICAL_FORECAST, { ...coords, hourly: 'uv_index', ...COMMON_PARAMS }),
    air: withQuery(ENDPOINTS.airQuality, { ...coords, hourly: AIR_HOURLY.join(','), ...COMMON_PARAMS }),
  };
}

async function buildEvent(event) {
  const year = Number(event.from.slice(0, 4));
  const baseline = [year - BASELINE_YEARS, year - 1];
  const place = {
    id: makePlaceId(event.place.latitude, event.place.longitude),
    ...event.place,
    timezone: event.expectedTimezone,
    source: 'replay',
  };
  const urls = eventUrls(event);

  console.log(`\n${event.id}: ${event.title} (${event.from} to ${event.to})`);
  const archive = await getJson(urls.archive);
  const uv = await getJson(urls.uv, { optional: true });
  const air = await getJson(urls.air, { optional: true });
  const history = await getJson(archiveDailyUrl(place, `${baseline[0]}-01-01`, `${baseline[1]}-12-31`));

  if (archive.json.timezone !== event.expectedTimezone) {
    throw new Error(`${event.id}: expected timezone ${event.expectedTimezone}, got ${archive.json.timezone}`);
  }

  // Add the historical-forecast UV to the reanalysis hours (both use unix seconds).
  const merged = structuredClone(archive.json);
  const uvBySecond = new Map((uv?.json.hourly?.time ?? []).map((t, i) => [t, uv.json.hourly.uv_index[i]]));
  merged.hourly.uv_index = merged.hourly.time.map((t) => uvBySecond.get(t) ?? null);

  // Reuse the app's own normaliser (hours, air-quality join, place), then cut true local days.
  const normalized = normalizeForecast(merged, air?.json ?? null, place);
  const { timezone } = normalized;
  const windowStart = localMidnight(event.from, timezone);
  const windowEnd = localMidnight(shiftDate(event.to, 1), timezone);
  const hours = normalized.hours.filter((h) => h.ts >= windowStart && h.ts < windowEnd).map(roundHour);
  const dates = consecutiveDates(event.from, daysInclusive(event.from, event.to));
  const days = summarizeDays(hours, dates, timezone, archive.json);

  const startIndex = hours.findIndex((h) => {
    const p = zonedParts(h.ts, timezone);
    return p.dateKey === event.start.date && p.hour === event.start.hour;
  });
  const peakIndex = event.hazard === 'smoke' ? argMax(hours, (h) => h.aqi) : argMax(hours, feelsLike);

  const normalsInput = normalsInputFromArchive(history.json, baseline);
  const stats = {
    peakTemp: maxOf(hours.map((h) => h.temp).filter((v) => v !== null)),
    peakFeels: round1(maxOf(hours.map(feelsLike).filter((v) => v !== null))),
    peakAqi: maxOf(hours.map((h) => h.aqi).filter((v) => v !== null)),
  };

  const bundle = {
    kind: 'replay',
    source: 'file',
    stale: false,
    fetchedAt: null,
    place: normalized.place,
    timezone,
    utcOffsetSeconds: zoneOffsetSeconds(hours[0].ts, timezone),
    replay: { id: event.id, title: event.title, hazard: event.hazard, startIndex, peakIndex },
    normals: null,
    meta: {
      generatedAt: new Date().toISOString(),
      attribution: ATTRIBUTION,
      notes: 'Hourly weather: Open-Meteo Historical Weather API (reanalysis). UV: Open-Meteo Historical Forecast API. Air quality: CAMS via the Open-Meteo Air Quality API (null where the model has no history).',
    },
    hours,
    days,
    normalsInput,
  };

  const facts = [...event.verifiedFacts, ...computedFacts(event, bundle, stats)];
  const preset = {
    id: event.id,
    title: event.title,
    hazard: event.hazard,
    place: bundle.place,
    dateLabel: event.dateLabel,
    blurb: event.blurb,
    facts,
    sources: event.sources,
    file: `${event.id}.json`,
    stats,
  };

  validate(event, bundle, stats, dates, baseline);
  return { bundle, preset, info: { air: Boolean(air), uv: Boolean(uv) } };
}

/** Round every measured value to 1 decimal so the files stay small. */
function roundHour(hour) {
  const out = {};
  for (const [key, value] of Object.entries(hour)) {
    out[key] = key === 'ts' || typeof value !== 'number' ? value : round1(value);
  }
  return out;
}

/** Daily summaries over true local days, plus sunrise/sunset from the archive. */
function summarizeDays(hours, dates, timezone, archiveJson) {
  const sunrise = new Map();
  const sunset = new Map();
  (archiveJson.daily?.sunrise ?? []).forEach((s) => s && sunrise.set(zonedParts(s * 1000, timezone).dateKey, s * 1000));
  (archiveJson.daily?.sunset ?? []).forEach((s) => s && sunset.set(zonedParts(s * 1000, timezone).dateKey, s * 1000));

  return dates.map((date) => {
    const dayHours = hours.filter((h) => zonedParts(h.ts, timezone).dateKey === date);
    const values = (key) => dayHours.map((h) => h[key]).filter((v) => v !== null);
    return {
      ts: localMidnight(date, timezone),
      date,
      tempMax: maxOf(values('temp')),
      tempMin: minOf(values('temp')),
      apparentMax: maxOf(values('apparent')),
      apparentMin: minOf(values('apparent')),
      uvMax: maxOf(values('uv')),
      sunrise: sunrise.get(date) ?? null,
      sunset: sunset.get(date) ?? null,
    };
  });
}

/* ------------------------------------------------------------------------------------------ */
/* Facts computed from the data                                                                */
/* ------------------------------------------------------------------------------------------ */

function computedFacts(event, bundle, stats) {
  return event.hazard === 'smoke' ? smokeFacts(bundle, stats) : heatFacts(bundle, stats);
}

function heatFacts(bundle, stats) {
  const { hours } = bundle;
  const facts = [];
  const hottest = hours[argMax(hours, (h) => h.temp)];
  facts.push(`Hottest hour in this replay: ${tempText(hottest.temp)} at ${whenText(hottest.ts)}. The model data averages over a wide area, so single weather stations can read higher.`);

  const peak = hours[bundle.replay.peakIndex];
  const feels = feelsLike(peak);
  const drier = feels < peak.temp - 0.5 ? ' Dry air kept it a little below the air temperature.' : '';
  facts.push(`Peak feels-like temperature (NWS heat index): ${tempText(feels)} at ${whenText(peak.ts)}.${drier}`);

  const high = hours.filter((h) => (feelsLike(h) ?? -99) >= 32.2).length;
  const veryHigh = hours.filter((h) => (feelsLike(h) ?? -99) >= 39.4).length;
  if (high > 0) {
    const extra = veryHigh > 0 ? `, including ${veryHigh} hours at ${tempText(39.4)} or more` : '';
    facts.push(`The feels-like temperature was ${tempText(32.2)} or more for ${high} hours${extra}.`);
  }

  const night = warmestNight(bundle);
  if (night && night.low >= 20) {
    facts.push(`Warmest night: it only cooled to ${tempText(night.low)} on the night of ${night.label}.`);
  }

  facts.push(...climateFacts(bundle));

  if (stats.peakAqi === null) {
    // Open-Meteo's CAMS history is global only from August 2022 (Europe: reanalysis from 2013).
    facts.push(`Open-Meteo has no air-quality model history for this area in ${bundle.days[0].date.slice(0, 4)}, so this replay shows heat only.`);
  } else if (stats.peakAqi > 100) {
    const worst = hours[argMax(hours, (h) => h.aqi)];
    const pollutant = POLLUTANT_LABELS[worst.aqiPollutant];
    const source = pollutant ? `, mostly from ${pollutant}` : '';
    facts.push(`The air was poor too: US AQI up to ${worst.aqi} (${aqiCategory(worst.aqi)})${source}.`);
  }
  return facts;
}

function smokeFacts(bundle, stats) {
  const { hours } = bundle;
  const facts = [];
  const worst = hours[bundle.replay.peakIndex];
  facts.push(`In this replay’s modelled data, air quality peaked at US AQI ${worst.aqi} (${aqiCategory(worst.aqi)}) at ${whenText(worst.ts)}.`);

  const pmPeak = hours[argMax(hours, (h) => h.pm25)];
  if (pmPeak?.pm25 !== null && pmPeak?.pm25 !== undefined) {
    facts.push(`Fine particles (PM2.5) peaked at ${Math.round(pmPeak.pm25)} µg/m³ at ${whenText(pmPeak.ts)}.`);
  }

  const over100 = hours.filter((h) => (h.aqi ?? 0) > 100).length;
  const over150 = hours.filter((h) => (h.aqi ?? 0) > 150).length;
  if (over100 > 0) {
    const worse = over150 > 0 ? `, including ${over150} hours above 150 (Unhealthy)` : '';
    facts.push(`The AQI was above 100 (unhealthy for sensitive groups) for ${over100} hours${worse}.`);
  }

  facts.push(`Modelled air quality (CAMS) is smoother than readings from ground monitors, so this replay’s peak is lower than the worst hours monitors recorded.`);
  facts.push(`It wasn’t a hot week: the highest temperature was ${tempText(stats.peakTemp)}. The danger came from the air.`);
  return facts;
}

/** Highest overnight low (21:00 → 07:00 local) within the replay. */
function warmestNight(bundle) {
  const { hours, timezone } = bundle;
  let best = null;
  for (let d = 1; d < bundle.days.length; d += 1) {
    const prev = bundle.days[d - 1];
    const day = bundle.days[d];
    const nightHours = hours.filter((h) => {
      const p = zonedParts(h.ts, timezone);
      return (p.dateKey === prev.date && p.hour >= 21) || (p.dateKey === day.date && p.hour < 7);
    });
    const low = minOf(nightHours.map((h) => h.temp).filter((v) => v !== null));
    if (low !== null && (!best || low > best.low)) best = { low, label: `{nights:${prev.date}|${day.date}}` };
  }
  return best;
}

/** Compare the event's hottest day with the same time of year in the 10-year baseline. */
function climateFacts(bundle) {
  const { normalsInput, days } = bundle;
  const hottestDay = days[argMax(days, (d) => d.tempMax)];
  if (!hottestDay) return [];
  const target = dayOfYear365(hottestDay.date);
  const dates = consecutiveDates(normalsInput.startDate, normalsInput.tempMax.length);
  const pool = [];
  dates.forEach((date, i) => {
    const value = normalsInput.tempMax[i];
    if (value === null) return;
    const gap = Math.abs(dayOfYear365(date) - target);
    if (Math.min(gap, 365 - gap) <= 15) pool.push(value);
  });
  if (pool.length < 100) return [];

  const [y1, y2] = normalsInput.baseline;
  const record = Math.max(...pool);
  const when = timeOfYearText(hottestDay.date);
  if (hottestDay.tempMax > record) {
    return [`The hottest day’s high, ${tempText(hottestDay.tempMax)}, beat every ${when} day in ${y1}–${y2} by ${deltaText(hottestDay.tempMax - record)}.`];
  }
  const share = Math.floor((pool.filter((v) => v < hottestDay.tempMax).length / pool.length) * 100);
  return [`The hottest day’s high, ${tempText(hottestDay.tempMax)}, was hotter than ${share}% of ${when} days in ${y1}–${y2}.`];
}

/* ------------------------------------------------------------------------------------------ */
/* Validation                                                                                  */
/* ------------------------------------------------------------------------------------------ */

function validate(event, bundle, stats, dates, baseline) {
  const problems = [];
  const check = (ok, message) => ok || problems.push(message);
  const { hours, days, replay } = bundle;

  check(typeof bundle.timezone === 'string' && bundle.timezone.length > 0, 'timezone missing');
  check(bundle.place.timezone === bundle.timezone, 'place timezone differs from bundle timezone');
  check(hours.length === dates.length * 24, `expected ${dates.length * 24} hours, got ${hours.length}`);
  hours.forEach((h, i) => {
    if (i > 0) check(h.ts - hours[i - 1].ts === HOUR_MS, `hour ${i} is not 1 h after hour ${i - 1}`);
    check(h.temp !== null && h.temp > -40 && h.temp < 60, `hour ${i}: implausible temperature ${h.temp}`);
    check(h.humidity !== null && h.humidity >= 0 && h.humidity <= 100, `hour ${i}: humidity ${h.humidity}`);
    check(h.uv === null || (h.uv >= 0 && h.uv <= 20), `hour ${i}: uv ${h.uv}`);
    check(h.aqi === null || (h.aqi >= 0 && h.aqi <= 1000), `hour ${i}: aqi ${h.aqi}`);
  });
  check(zonedParts(hours[0].ts, bundle.timezone).hour === 0, 'first hour is not local midnight');
  check(days.map((d) => d.date).join() === dates.join(), 'days do not match the event dates');
  days.forEach((d, i) => check(d.ts === hours[i * 24]?.ts, `day ${d.date} does not start at its first hour`));
  check(replay.startIndex >= 0, 'start hour not found');
  check(replay.startIndex < replay.peakIndex, `startIndex ${replay.startIndex} is not before peakIndex ${replay.peakIndex}`);
  check(replay.peakIndex < hours.length, 'peakIndex out of range');
  check(hours.filter((h) => h.uv !== null).length > hours.length * 0.9, 'UV mostly missing');

  if (event.hazard === 'heat') {
    check(stats.peakTemp >= 30 && stats.peakTemp <= 55, `implausible peak temperature ${stats.peakTemp}`);
    check(stats.peakFeels >= 28 && stats.peakFeels <= 65, `implausible peak feels-like ${stats.peakFeels}`);
  } else {
    check(stats.peakAqi !== null && stats.peakAqi >= 100, `smoke event without unhealthy air (peak AQI ${stats.peakAqi})`);
  }

  const expectedDays = daysInclusive(`${baseline[0]}-01-01`, `${baseline[1]}-12-31`);
  const input = bundle.normalsInput;
  check(input.startDate === `${baseline[0]}-01-01`, `normals start ${input.startDate}`);
  check(input.tempMax.length === expectedDays, `normals length ${input.tempMax.length} (expected ${expectedDays})`);
  check(input.tempMax.filter((v) => v === null).length < expectedDays * 0.01, 'normals have too many gaps');

  if (problems.length) {
    throw new Error(`${event.id} failed validation:\n  - ${problems.slice(0, 12).join('\n  - ')}`);
  }
}

/* ------------------------------------------------------------------------------------------ */
/* Output                                                                                      */
/* ------------------------------------------------------------------------------------------ */

/** Compact but diff-friendly JSON: one line per top-level key and one line per hour/day. */
function serializeBundle(bundle) {
  const lines = Object.entries(bundle).map(([key, value]) => {
    const name = JSON.stringify(key);
    if (Array.isArray(value) && value.length && typeof value[0] === 'object') {
      return `${name}:[\n${value.map((item) => JSON.stringify(item)).join(',\n')}\n]`;
    }
    if (key === 'normalsInput') {
      const inner = Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`);
      return `${name}:{\n${inner.join(',\n')}\n}`;
    }
    return `${name}:${JSON.stringify(value)}`;
  });
  return `{\n${lines.join(',\n')}\n}\n`;
}

/** Format a value as a readable JS literal (2-space indent, single quotes where possible). */
function jsLiteral(value, indent = '', prefixLength = 0) {
  if (value === null || typeof value !== 'object') return jsScalar(value);
  const inner = `${indent}  `;
  const isArray = Array.isArray(value);
  const items = isArray
    ? value.map((item) => jsLiteral(item, inner))
    : Object.entries(value).map(([k, v]) => `${jsKey(k)}: ${jsLiteral(v, inner, jsKey(k).length + 2)}`);
  if (items.length === 0) return isArray ? '[]' : '{}';
  const oneLine = isArray ? `[${items.join(', ')}]` : `{ ${items.join(', ')} }`;
  if (!oneLine.includes('\n') && indent.length + prefixLength + oneLine.length <= 98) return oneLine;
  const [open, close] = isArray ? ['[', ']'] : ['{', '}'];
  return `${open}\n${items.map((item) => `${inner}${item},`).join('\n')}\n${indent}${close}`;
}

function jsScalar(value) {
  if (typeof value !== 'string') return String(value);
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  const escaped = value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replaceAll(quote, `\\${quote}`);
  return `${quote}${escaped}${quote}`;
}

function jsKey(key) {
  return /^[A-Za-z_$][\w$]*$/.test(key) ? key : jsScalar(key);
}

async function writePresetsModule(presets) {
  const source = await readFile(REPLAY_MODULE, 'utf8');
  const begin = source.indexOf('// ---- BEGIN GENERATED PRESETS');
  const endMarker = '// ---- END GENERATED PRESETS ----';
  const end = source.indexOf(endMarker);
  if (begin < 0 || end < 0) throw new Error('js/replay.js is missing the generated-presets markers');
  const beginLineEnd = source.indexOf('\n', begin) + 1;
  const block = `export const REPLAY_PRESETS = ${jsLiteral(presets)};\n`;
  await writeFile(REPLAY_MODULE, source.slice(0, beginLineEnd) + block + source.slice(end));
}

function printTable(rows) {
  const headers = Object.keys(rows[0]);
  const widths = headers.map((h) => Math.max(h.length, ...rows.map((r) => String(r[h]).length)));
  const line = (cells) => cells.map((c, i) => String(c).padEnd(widths[i])).join('  ');
  console.log(`\n${line(headers)}\n${line(widths.map((w) => '-'.repeat(w)))}`);
  rows.forEach((row) => console.log(line(headers.map((h) => row[h]))));
}

async function buildReplays() {
  await mkdir(OUT_DIR, { recursive: true });
  const presets = [];
  const rows = [];
  for (const event of EVENTS) {
    const { bundle, preset, info } = await buildEvent(event);
    await writeFile(path.join(OUT_DIR, preset.file), serializeBundle(bundle));
    presets.push(preset);

    const { hours, timezone, replay } = bundle;
    const local = (i) => {
      const p = zonedParts(hours[i].ts, timezone);
      return `${p.dateKey} ${String(p.hour).padStart(2, '0')}:00`;
    };
    rows.push({
      id: event.id,
      timezone,
      offset: `${bundle.utcOffsetSeconds / 3600}h`,
      hours: hours.length,
      start: `${replay.startIndex} (${local(replay.startIndex)})`,
      peak: `${replay.peakIndex} (${local(replay.peakIndex)})`,
      'temp°C': preset.stats.peakTemp,
      'feels°C': preset.stats.peakFeels,
      aqi: preset.stats.peakAqi ?? 'null',
      'uv max': maxOf(hours.map((h) => h.uv).filter((v) => v !== null)),
      'aq hours': `${hours.filter((h) => h.aqi !== null).length}/${hours.length}${info.air ? '' : ' (failed)'}`,
      normals: `${bundle.normalsInput.baseline.join('-')} n=${bundle.normalsInput.tempMax.length}`,
      facts: preset.facts.length,
    });
  }

  const index = { generatedAt: new Date().toISOString(), attribution: ATTRIBUTION, presets };
  await writeFile(path.join(OUT_DIR, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
  await writePresetsModule(presets);
  printTable(rows);
  console.log(`\nWrote ${presets.length} replays + index.json to ${path.relative(ROOT, OUT_DIR)} and refreshed REPLAY_PRESETS in js/replay.js.`);
}

/* ------------------------------------------------------------------------------------------ */
/* Test fixtures: raw responses for a place that is hot in December                            */
/* ------------------------------------------------------------------------------------------ */

const FIXTURE_PLACE = {
  id: makePlaceId(-23.7, 133.88),
  name: 'Alice Springs',
  admin1: 'Northern Territory',
  country: 'Australia',
  countryCode: 'AU',
  latitude: -23.7,
  longitude: 133.88,
  timezone: 'Australia/Darwin',
  source: 'search',
};

async function captureFixtures() {
  await mkdir(FIXTURE_DIR, { recursive: true });
  const capturedAt = new Date();
  const endYear = capturedAt.getUTCFullYear() - 1;
  const requests = [
    ['forecast.json', forecastUrl(FIXTURE_PLACE)],
    ['air.json', airQualityUrl(FIXTURE_PLACE)],
    ['geocode.json', geocodingUrl('Alice Springs')],
    ['archive-daily.json', archiveDailyUrl(FIXTURE_PLACE, `${endYear - 9}-01-01`, `${endYear}-12-31`)],
  ];

  const saved = {};
  for (const [file, url] of requests) {
    const { json, text } = await getJson(url, { noCache: true });
    await writeFile(path.join(FIXTURE_DIR, file), text.endsWith('\n') ? text : `${text}\n`);
    saved[file] = { json, url };
    console.log(`saved tests/fixtures/${file} (${(text.length / 1024).toFixed(1)} KB)`);
  }

  const forecast = saved['forecast.json'].json;
  const air = saved['air.json'].json;
  const timezone = forecast.timezone;
  const firstHour = forecast.hourly.time[0] * 1000;
  const firstDay = zonedParts(firstHour, timezone).dateKey;
  const pinnedNow = localMidnight(firstDay, timezone) + 15 * HOUR_MS;
  const pinnedIndex = Math.round((pinnedNow - firstHour) / HOUR_MS);
  const aqHours = air.hourly.us_aqi.filter((v) => v !== null).length;
  const hottest = Math.max(...forecast.daily.temperature_2m_max);
  const hottestDay = forecast.daily.time[forecast.daily.temperature_2m_max.indexOf(hottest)];
  const hottestDate = new Date((hottestDay + forecast.utc_offset_seconds) * 1000).toISOString().slice(0, 10);
  const hotNow = localMidnight(hottestDate, timezone) + 15 * HOUR_MS;
  const hotIndex = Math.round((hotNow - firstHour) / HOUR_MS);

  const readme = `# Test fixtures

Raw Open-Meteo responses for **Alice Springs, Australia** (-23.70, 133.88). It is hot there in
December, so the fixtures exercise real heat risk. Captured with \`node tools/build-replays.mjs --fixtures\`.

- **Captured:** ${capturedAt.toISOString()} (UTC)
- **Time zone:** \`${timezone}\` (UTC${formatOffset(forecast.utc_offset_seconds)}, a half-hour offset and no DST)
- **Forecast hours:** ${forecast.hourly.time.length}, from ${new Date(firstHour).toISOString()} (local midnight, ${firstDay})
- **Air quality:** ${aqHours} of ${air.hourly.time.length} hours have a US AQI. Later hours are \`null\` (beyond the CAMS horizon).
- **Hottest forecast day:** ${hottestDate}, high ${hottest} °C

## Recommended pinned "now" for E2E tests

Local mid-afternoon on the first forecast day: **${firstDay} 15:00 ${timezone}**

\`\`\`js
await page.clock.setFixedTime(${pinnedNow}); // ${new Date(pinnedNow).toISOString()}, hour index ${pinnedIndex}
\`\`\`

For a hotter scenario, use 15:00 on the hottest forecast day (${hottestDate}):

\`\`\`js
await page.clock.setFixedTime(${hotNow}); // ${new Date(hotNow).toISOString()}, hour index ${hotIndex}
\`\`\`

Serve the fixtures by routing the API hosts in Playwright, for example
\`page.route('https://api.open-meteo.com/**', (r) => r.fulfill({ path: 'tests/fixtures/forecast.json' }))\`,
and the same for \`air-quality-api\` (air.json), \`geocoding-api\` (geocode.json) and \`archive-api\` (archive-daily.json).

## Files

| File | Request |
|---|---|
${requests.map(([file, url]) => `| \`${file}\` | ${url} |`).join('\n')}

The place object used by the tests:

\`\`\`json
${JSON.stringify(FIXTURE_PLACE, null, 2)}
\`\`\`

Data: ${ATTRIBUTION}
`;
  await writeFile(path.join(FIXTURE_DIR, 'README.md'), readme);
  console.log(`saved tests/fixtures/README.md (pinned now ${new Date(pinnedNow).toISOString()})`);
}

function formatOffset(seconds) {
  const sign = seconds < 0 ? '−' : '+';
  const abs = Math.abs(seconds);
  const h = Math.floor(abs / 3600);
  const m = Math.round((abs % 3600) / 60);
  return `${sign}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

/* ------------------------------------------------------------------------------------------ */

const USAGE = `Usage: node tools/build-replays.mjs [--refresh | --fixtures | --help]

  (no flag)    build data/replays/*.json + index.json and refresh REPLAY_PRESETS in js/replay.js
  --refresh    ignore the download cache (${CACHE_DIR}) and fetch everything again
  --fixtures   capture raw API responses for tests/fixtures/ (Alice Springs) with a README`;

try {
  if (args.has('--help') || args.has('-h')) console.log(USAGE);
  else if (args.has('--fixtures')) await captureFixtures();
  else await buildReplays();
} catch (error) {
  console.error(`\nBuild failed: ${error.message}`);
  process.exitCode = 1;
}
