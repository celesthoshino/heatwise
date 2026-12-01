<p align="center">
  <img src="assets/icons/icon.svg" width="88" height="88" alt="HeatWise logo: a warm sun sheltered by a white shield on a teal tile">
</p>

<h1 align="center">HeatWise</h1>

<p align="center"><strong>Personal heat &amp; air safety, hour by hour.</strong></p>

HeatWise turns the live weather and air-quality forecast for any place on Earth into personal,
hour-by-hour safety guidance: **when** heat or smoke is dangerous for *you* (or someone you care for),
**what to do** about it, **when** it is safest to go out, and **who to check on**. It is a free,
installable web app with no sign-up, no API keys and no tracking, and it keeps working offline.

- **Live demo:** https://YOUR-USERNAME.github.io/heatwise/ (placeholder: it goes live after the
  [GitHub Pages steps](#deploy-to-github-pages) below)
- **Demo video:** https://youtu.be/YOUR-VIDEO-ID (placeholder)
- **No setup needed:** on the welcome screen, tap **See a heatwave replay (no setup)** to watch
  Portland's record 2021 heat dome hour by hour.

<p align="center">
  <img src="docs/screenshots/today-desktop.png" width="100%" alt="HeatWise Today screen during the replay of the 2021 Pacific Northwest heat dome: Extreme risk for a person aged 75+ without air-conditioning in Portland, with the replay player, a heatwave card and a prioritised 'Do this now' checklist">
</p>
<p align="center"><em>Today, at the peak of the 2021 heat dome replay, for a 75-year-old without air-conditioning.</em></p>

<table>
  <tr>
    <td width="24%" valign="top"><img src="docs/screenshots/today-mobile.png" alt="HeatWise Today screen on a phone with live forecast data: the risk level, the headline, the feels-like temperature, air quality, UV and tonight's low"><br><strong>On a phone</strong>, with live data.</td>
    <td width="76%" valign="top"><img src="docs/screenshots/replay-desktop.png" alt="Heatwave Replay gallery: real historical events, each with an hour-by-hour risk chart scored for the user's own profile"><br><strong>Heatwave Replay.</strong> Real events, scored hour by hour with your own profile.</td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/plan-desktop.png" alt="Plan screen: the best time for a walk at Low risk, other good times, and an hour-by-hour chart with the windows highlighted"><br><strong>Plan.</strong> The safest time to go out, for six kinds of activity.</td>
    <td width="50%" valign="top"><img src="docs/screenshots/people-desktop.png" alt="People screen: two people with their own risk today, their check-in times with an extra check, and buttons to mark a check-in or send a message"><br><strong>People.</strong> Each person's own risk, check-in times and messages.</td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/week-desktop.png" alt="7-day outlook: each day's risk, feels-like range, night low, air quality, UV and local climate context, with a 5-day heatwave bracketed"><br><strong>7 days.</strong> The week ahead, with the heatwave bracketed.</td>
    <td width="50%" valign="top"><img src="docs/screenshots/learn-desktop.png" alt="Learn screen: the 'Is this an emergency?' checker telling the user to call the local emergency number now, with first-aid steps"><br><strong>Learn.</strong> A cautious "Is this an emergency?" checker.</td>
  </tr>
</table>

---

## Try it in one minute

1. Open the live demo and tap **See a heatwave replay (no setup)**. Press **Play**, then **Peak** to
   jump to the hottest hour of the 2021 heat dome.
2. Tap **Exit**, then **Get started**: search for your town and answer a few quick questions.
3. Read **Today**, find the safest time to go out in **Plan**, add a neighbour in **People**, and try
   the "Is this an emergency?" checker in **Learn**.

## Contents

[Try it in one minute](#try-it-in-one-minute) ·
[Why it matters](#why-it-matters) ·
[Features](#features) ·
[How it works](#how-it-works) ·
[Privacy and safety](#privacy-and-safety) ·
[Tech and architecture](#tech-and-architecture) ·
[Run locally](#run-locally) ·
[Tests](#tests) ·
[Record the demo](#record-the-demo) ·
[Deploy to GitHub Pages](#deploy-to-github-pages) ·
[Data sources and attribution](#data-sources-and-attribution) ·
[Limitations](#limitations) ·
[Credits](#credits) ·
[License](#license)

## Why it matters

- **About 489,000 people die from heat every year** (2000–2019 average), 45% of them in Asia and
  36% in Europe. ([WHO, *Climate change, heat and health*](https://www.who.int/news-room/fact-sheets/detail/climate-change-heat-and-health))
- **Heat kills at home, out of sight.** In British Columbia's 2021 heat dome, 619 people died from the
  heat: 98% died indoors, 56% lived alone, 67% were aged 70 or older, and most lacked adequate cooling.
  ([BC Coroners Service, 2022](https://www2.gov.bc.ca/assets/gov/birth-adoption-death-marriage-and-divorce/deaths/coroners-service/death-review-panel/extreme_heat_death_review_panel_report.pdf))
- **Bad air is a hazard too.** Outdoor air pollution caused an estimated 4.2 million premature deaths
  worldwide in 2019. ([WHO, *Ambient (outdoor) air quality and health*](https://www.who.int/news-room/fact-sheets/detail/ambient-(outdoor)-air-quality-and-health))

Heat alerts are issued for whole regions. They can't know that you are 78, take water pills and have no
air-conditioning. HeatWise does that personal maths, then helps people look after each other, because
for someone who lives alone a phone call or a visit can be what gets them help in time.

## Features

**Know when it's dangerous for you**
- Five risk levels for every hour (Low, Caution, High, Very high, Extreme), always shown as text and
  an icon shape, never colour alone.
- Personal thresholds from a short profile: age, pregnancy, health conditions, medicines that
  affect heat tolerance, home cooling, living alone, outdoor work and being used to the heat. Plan for yourself
  or for the person you care for.
- Local climate context from 10 years of local history ("Hotter than ~97% of days here at this time of
  year"). Unusually hot days, hot spells and warm nights without A/C raise the level.
- Heat (feels-like), air quality (US AQI with the main pollutant) and UV, with a "Why this level?"
  panel that lists the reasons and compares your thresholds with the standard ones.
- A 7-day outlook with automatic heatwave detection.

**Know what to do, and when**
- A "Do this now" checklist: up to 8 prioritised actions from 26 rules (avoid the peak hours, find a
  cool place, check your medicines, mask up for smoke, protect your skin...). Ticks are saved for the day.
- Plan: the safest time windows for six activities (walk, kids playing, gardening, bike ride, run or
  sports, outdoor work shift), from 30 minutes to 8 hours, today or over the next 3 days. Harder
  effort is also judged on an estimated WBGT heat-stress index. One tap adds a window to your calendar.
- Your cool places: save air-conditioned places nearby and search a map for libraries.

**Look after others**
- People: each neighbour or relative gets their own risk for the day, worked out with the same engine.
- On hot days their usual check-in times become a schedule, with one extra check on very hot days.
  "Mark checked in" records the time.
- Ready-to-send messages (copy, share, SMS or call) and calendar reminders (.ics) for every hot day.
- A visit checklist and a printable one-page heat plan for the fridge: emergency number, warning
  signs, cool places, contacts and check-in times.

**Recognise heat illness**
- Signs and first aid for heat stroke, heat exhaustion, heat cramps, heat rash and sunburn (CDC).
- A cautious "Is this an emergency?" checker: any sign of heat stroke means "call now".
- The local emergency number for 61 countries and territories (112 elsewhere, or set your own), on
  every screen.

**Heatwave Replay**
- Four real events, replayed hour by hour through the same engine with your profile: the 2021 Pacific
  Northwest heat dome (Portland), Britain's first 40 °C day (London, 2022), wildfire smoke over New
  York (2023) and the 2024 North India heatwave (New Delhi).
- Play, pause, 1×/2×/4× speed, step an hour, scrub, jump to the peak. Works with zero setup and offline.

**Works anywhere, for everyone**
- Any town or city worldwide (search or "Use my location"). Times are always in the place's own time zone.
- °C or °F chosen automatically by country, 12 or 24-hour clock, light and dark themes, a large-text mode.
- Full keyboard use, screen-reader labels, visible focus, reduced-motion support, and a "Show as table"
  view for the hour-by-hour charts.
- Installable (PWA) and offline after the first visit.

## How it works

1. **Feels-like.** From 26.7 °C (80 °F) up, HeatWise uses the US National Weather Service heat index
   (temperature and humidity). Below that it uses the forecast's apparent temperature.
2. **Personal thresholds.** The standard levels start at the NWS heat-index bands: Caution 26.7 °C,
   High 32.2 °C, Very high 39.4 °C, Extreme 51.7 °C. Each vulnerability point lowers all four by 1.5 °C
   (at most 3 points, so 4.5 °C), and Caution never starts below 24 °C.
3. **Local climate and build-up** (inspired by NWS HeatRisk). On hours already at Caution or above:
   −1 on a typical day for heat-adapted, low-risk people; +1 on a day hotter than 95% of local days
   for the date; +1 from the 3rd day in a row at High or above; +1 after a warm night (low ≥ 24 °C)
   without A/C. The net change stays between −1 and +2.
4. **Outdoor work.** From 07:00 to 18:59, outdoor workers are judged on an estimated WBGT heat-stress
   index as well (bands adapted from the Japan Sport Association guidance).
5. **Air.** US AQI bands; sensitive groups reach each level one band earlier.
6. **UV** is shown and advised on, but not scored (shade and sunscreen deal with it).
7. **Overall level** = the higher of heat and air for each hour. A day's level is its worst hour.

The full model, with every constant, formula and test, is in **[METHODOLOGY.md](METHODOLOGY.md)**. The
same explanation is in the app under *Learn → How HeatWise works*, where the thresholds, points and
bands are read from the engine at run time.

## Privacy and safety

- **No account, no sign-up, no ads, no analytics, no tracking.**
- **Your data stays on your device.** Profile, places, people, cool places and checklist ticks live in
  this browser's `localStorage`. *Settings → Privacy & data → Delete all data* wipes them.
- **Very little leaves the device.** A forecast request sends only the place's latitude and longitude
  (rounded to 0.01°, about 1 km) to Open-Meteo, and a place search sends the name you type. "Use my
  location" rounds your position to about 1 km before asking BigDataCloud for the town name. Climate
  history is requested for a 0.1° grid cell.
- **Locked down.** A Content-Security-Policy only allows connections to those services. Every dynamic
  string is escaped before it reaches the page.
- **Not medical advice.** HeatWise gives general information to help people plan for hot and smoky days.
  It can't tell whether someone is ill, and forecasts can be wrong. The local emergency number is on
  every screen. If you think someone has heat stroke, call it.

## Tech and architecture

- **Plain HTML, CSS and JavaScript ES modules.** No framework, no bundler, no build step, no runtime
  dependencies, no CDN, no web fonts, no external images. Icons and illustrations are inline SVG.
- **No API keys and no server.** Data comes straight from [Open-Meteo](https://open-meteo.com/)'s free APIs.
- **Static hosting.** Every URL is relative, so it runs from any static server or from a GitHub Pages
  sub-path (`/heatwise/`).
- **PWA and offline.** A service worker precaches the whole app (including the replay data); forecasts
  and climate history are cached in `localStorage`. Data less than 30 minutes old is reused, and a
  saved forecast is shown when the network fails.
- **Testable core.** The model (`science`, `climate`, `risk`, `planner`, `advice`, `format`) is pure
  JavaScript with no DOM or storage access, unit-tested with `node --test`. `computeRisk()` scores a
  168-hour forecast in well under 5 ms.

### File map

| Path | What it does |
|---|---|
| `index.html` | App shell: Content-Security-Policy, manifest, icons, styles, `js/app.js` |
| `manifest.webmanifest`, `sw.js` | Install metadata and the offline service worker |
| `js/app.js` | Router, data flow, replay player, header, navigation, banners, footer |
| `js/state.js` | Saved state (`localStorage`, defensive loading) and the in-memory session |
| `js/science.js` | Heat index, wet-bulb, WBGT estimates, AQI and UV categories (pure) |
| `js/climate.js` | Local climate normals and percentiles (pure) |
| `js/risk.js` | The personal risk engine: thresholds, adjustments, levels, heatwaves (pure) |
| `js/planner.js` | Safest time windows for activities (pure) |
| `js/advice.js` | The prioritised "Do this now" rules and headlines (pure) |
| `js/format.js` | Units, place time zones and display strings (pure) |
| `js/api.js` | Open-Meteo requests, normalisation, caching, climate history |
| `js/geo.js` | Place search, "Use my location" and reverse geocoding |
| `js/emergency.js` | Emergency numbers by country |
| `js/replay.js` | Heatwave Replay presets and loader |
| `js/ics.js`, `js/print-plan.js` | Calendar files (RFC 5545) and the printable heat plan |
| `js/ui.js`, `js/icons.js` | Escaping `html` template, badges, modals, toasts; the SVG icon set |
| `js/components/` | The hour-by-hour risk timeline (SVG) and the place picker |
| `js/views/` | One module per screen: today, week, plan, people, learn, settings, onboarding, replay |
| `js/content/` | Learn content: CDC health guidance, topics, the method page, sources, profile questions |
| `css/` | Design tokens (`base.css`), components, timeline and one file per view |
| `data/replays/` | The four historical events as JSON, plus `index.json` |
| `assets/` | App icons (SVG and PNG) and the social preview card (`og-image.png`) |
| `tests/` | Unit tests and saved API responses (`tests/fixtures/`) |
| `tools/` | `serve.mjs` (dev server), `e2e.mjs` (browser tests), `build-replays.mjs` (replay data), `demo-video/` (demo video and screenshots) |
| `docs/screenshots/` | Screenshots for this README and Devpost, plus a 3:2 Devpost cover |

### Data flow

```mermaid
flowchart LR
  F["Open-Meteo forecast + air quality"] --> N["api.js: normalise to one hourly ForecastBundle"]
  A["Open-Meteo archive: 10 years of daily highs"] --> C["climate.js: local normals"]
  R["data/replays/*.json"] --> P["replay.js"]
  N --> K["risk.js: computeRisk"]
  C --> K
  P --> K
  U["Your profile (this device only)"] --> K
  K --> V["Views: Today, 7 days, Plan, People"]
  K --> D["advice.js: what to do"]
  K --> W["planner.js: safest times"]
```

1. On start, the saved forecast for the active place (if any) is shown at once.
2. `loadLiveBundle()` fetches the 7-day forecast and the air-quality forecast in parallel (12 s timeout,
   one retry), joins them by hour and normalises them into one `ForecastBundle` in the place's time zone.
3. Climate normals load in the background (cached on the device for good) and are merged in.
4. `computeRisk(bundle, profile)` scores every hour and day. The views, `buildAdvice()` and
   `findWindows()` read from that result (People runs the same engine once per person).
5. "Now" moves every minute, data refreshes every 30 minutes while the page is visible, and again when
   the connection comes back.
6. A replay swaps in a historical bundle and moves "now" one hour every 900 ms (at 1×).

## Run locally

The app itself needs no install: there is nothing to download and nothing to build. Serve the folder
over HTTP (ES modules and service workers don't work from `file://`):

```bash
npm start                    # zero-dependency server (Node.js 20+): http://localhost:8080
# or, without Node:
python -m http.server 8080   # then open http://localhost:8080
```

Handy options:
- `http://localhost:8080/?nosw` turns the service worker off while you edit files.
- `node tools/serve.mjs 8080 heatwise` serves the app at `http://localhost:8080/heatwise/`, like GitHub Pages.
- `HOST=0.0.0.0 npm start` (PowerShell: `$env:HOST='0.0.0.0'; npm start`) lets a phone on the same
  Wi-Fi open it. On plain HTTP the phone can't use "Use my location", so search for a city instead.

## Tests

```bash
npm test          # 232 unit tests with node --test (no install needed)
npm install       # once: installs playwright-core, the only (dev) dependency
npm run e2e       # 397 end-to-end checks in headless Microsoft Edge
```

- **Unit tests** (`tests/*.test.js`) cover the physics (checked against the NWS heat-index table),
  personal thresholds, every day adjustment, heatwaves, the planner, all 26 advice rules, time zones
  and DST, the API normalisation and cache, emergency numbers, calendar files, the replay data and
  the service-worker file list.
- **End-to-end tests** (`tools/e2e.mjs`) drive the real app in Edge at phone (390×844) and laptop
  (1366×900) sizes, with the weather APIs answered from `tests/fixtures/` and the clock pinned. 14
  scenarios cover every route in light and dark, onboarding, Today, 7 days, Plan, People, Learn,
  Settings, switching places, Heatwave Replay, offline use, failures, a live smoke test and hosting
  under `/heatwise/`. Any console error or warning fails the run.
- Options: `node tools/e2e.mjs --list`, `--only=today,replay`, `--size=phone`, `--headed`,
  `--port=8120`. Needs Microsoft Edge or Google Chrome (`E2E_CHANNEL=chrome npm run e2e`).

## Record the demo

Both tools drive the real app in headless Microsoft Edge, so they need `npm install` first.

```bash
npm run screenshots   # regenerate docs/screenshots/ and the social card assets/og-image.png
npm run demo          # record the captioned demo video (about 2 minutes)
```

- `npm run screenshots` uses the saved API responses in `tests/fixtures/` (and the bundled replay data)
  for the desktop views, so they come out the same every time. The phone shot uses live data, so it
  needs an internet connection.
- `npm run demo` writes `demo-video/out/heatwise-demo.mp4` (1920×1080, 30 fps), captions
  (`heatwise-demo.srt`) and a `thumbnail.png`. It needs **ffmpeg and ffprobe on your PATH** and an
  internet connection: it sets up the app with live data for whichever hot city is in daytime at that
  moment (`node tools/demo-video/record.mjs --city="Accra,GH"` picks one), then replays the 2021 heat
  dome and tours Plan, People and Learn.
- `demo-video/out/` is git-ignored, so the video never bloats the repository. Upload it to YouTube instead.

## Deploy to GitHub Pages

1. On GitHub, create a new **public** repository named `heatwise`. Leave it empty (no README, licence
   or .gitignore).
2. In this folder, run (replace `YOUR-USERNAME`):

   ```bash
   git init
   git add .
   git commit -m "HeatWise: personal heat and air safety planner"
   git branch -M main
   git remote add origin https://github.com/YOUR-USERNAME/heatwise.git
   git push -u origin main
   ```

3. In the repository, open **Settings → Pages → Build and deployment**. Under **Source** choose
   **Deploy from a branch**, then pick branch **main** and folder **/ (root)**, and click **Save**.
4. Wait about a minute, then open **https://YOUR-USERNAME.github.io/heatwise/**.

Good to know:
- `.nojekyll` is already included, so Pages serves every file as is. `node_modules/` is git-ignored.
- GitHub Pages uses HTTPS, which turns on offline mode, installing and "Use my location".
- When you publish an update, bump `VERSION` in `sw.js` (for example `heatwise-v1.0.1`) so returning
  visitors get a fresh, consistent set of files.
- Optional, for nicer link previews: in `index.html`, make `og:image` an absolute URL, for example the
  1200×630 social card `https://YOUR-USERNAME.github.io/heatwise/assets/og-image.png`, and add
  `<meta property="og:url" content="https://YOUR-USERNAME.github.io/heatwise/">`.

## Data sources and attribution

- **Weather and air quality: [Open-Meteo](https://open-meteo.com/)**, licensed
  [CC BY 4.0](https://open-meteo.com/en/licence): the Forecast, Air Quality, Geocoding and Historical
  Weather APIs (and the Historical Forecast API for replay UV, at build time only). The app shows:
  *"Weather data by Open-Meteo.com (CC BY 4.0). Contains modified Copernicus Climate Change Service
  and Atmosphere Monitoring Service information."*
- **Copernicus:** climate history and replays use ERA5 reanalysis (Copernicus Climate Change Service);
  air quality comes from CAMS (Copernicus Atmosphere Monitoring Service) models.
- **Town names for "Use my location":** BigDataCloud's
  [free client-side reverse geocoding API](https://www.bigdatacloud.com/free-api/free-reverse-geocode-to-city-api).
- **Health guidance and scales:** [CDC heat-related illness](https://www.cdc.gov/extreme-heat/signs-symptoms/index.html),
  [US EPA AirNow AQI](https://www.airnow.gov/aqi/aqi-basics/),
  [WHO UV index](https://www.who.int/news-room/questions-and-answers/item/radiation-the-ultraviolet-(uv)-index),
  [NWS heat index](https://www.weather.gov/safety/heat-index) and [NWS HeatRisk](https://www.wpc.ncep.noaa.gov/heatrisk/).
- **Facts quoted in the app:** [WHO](https://www.who.int/news-room/fact-sheets/detail/climate-change-heat-and-health),
  [BC Coroners Service](https://www2.gov.bc.ca/assets/gov/birth-adoption-death-marriage-and-divorce/deaths/coroners-service/death-review-panel/extreme_heat_death_review_panel_report.pdf)
  and the [Met Office](https://www.metoffice.gov.uk/about-us/news-and-media/media-centre/weather-and-climate-news/2022/record-high-temperatures-verified).
- **Icons:** many are adapted from [Lucide](https://lucide.dev) (ISC License; notice in `js/icons.js`
  and `LICENSE`), the rest are drawn in the same style.

## Limitations

- **Forecasts can be wrong**, and they are less certain several days ahead.
- **Model data averages over an area.** A city street, a top-floor flat or a parked car can be much
  hotter than the forecast, and HeatWise can't measure the temperature inside a home.
- **WBGT is an estimate** from forecast sunshine, wind and humidity, not a measurement.
- **Air-quality forecasts cover about 5 days** and are smoother than ground monitors. In the New York
  replay the modelled peak is AQI 161, while monitors reported about 484. There is no air-quality
  history for the 2021 replay, so it shows heat only.
- **The thresholds are a simple, transparent model**, built on published scales (NWS, EPA, WHO,
  Japan Sport Association). They are not a clinical tool and have not been validated in a study.
  People can get ill below these levels.
- **HeatWise only sees today and the next 6 days**, so a hot spell that began before today is counted
  from today.
- **No push alerts:** the app can't warn you while it's closed. Calendar reminders fill that gap.
- English only. Data lives in one browser, so it doesn't sync between devices.

## Credits

Built by **Brian** for the **Code for Change** hackathon.

Thanks to Open-Meteo and the Copernicus programme for open weather and air-quality data, BigDataCloud
for free reverse geocoding, Lucide for icons, and the CDC, US EPA, WHO, the US National Weather Service
and the Japan Sport Association for the public guidance the model is built on.

## License

Code: [MIT](LICENSE) © 2026 Brian. Weather and air-quality data: Open-Meteo, licensed CC BY 4.0.
