# Demo video and screenshots

Scripts that record the HeatWise demo video and take the screenshots for the README, Devpost and social
previews. They drive the real app in headless Microsoft Edge. Nothing is mocked except the pinned test
fixtures that some screenshots use (see below).

| Command | Output |
|---|---|
| `npm run demo` | `demo-video/out/heatwise-demo.mp4` (1920×1080, 30 fps, H.264, about 2:10), `heatwise-demo.srt` (captions), `thumbnail.png` (1280×720) and `recording.json` (what was recorded: live city, captions, markers) |
| `npm run screenshots` | `docs/screenshots/*.png` and `assets/og-image.png` |

`demo-video/out/` is git-ignored. Copy the MP4 somewhere permanent (YouTube, Devpost) after recording.

## Requirements

- Node 20 or newer, and `npm install` (for `playwright-core`)
- Microsoft Edge (Playwright's `msedge` channel)
- `ffmpeg` and `ffprobe` on the `PATH`
- Internet access: the video and `today-mobile.png` use live Open-Meteo data

## The video (`record.mjs`)

```
node tools/demo-video/record.mjs [--port=8140] [--city="Accra,GH"] [--check-frames=<dir>] [--keep-frames] [--verbose]
```

1. **Live city.** Asks Open-Meteo for the current feels-like temperature in a list of hot cities (Lagos, Accra,
   Abidjan, Kinshasa, Niamey, Asunción, Cuiabá, Manila, Jakarta, Darwin, Perth, Alice Springs). It picks the
   hottest one whose local time is 10:00–17:00, so the demo always shows a real, hot afternoon somewhere. If no
   city is in that window, it falls back to the hottest city in daylight. `--city="Name,CC"` skips the contest.
2. **Server.** Starts `tools/serve.mjs` on port 8140.
3. **Rehearsal (not recorded).** Walks through every view once with the same city: onboarding, Today, Plan,
   the replay, People and Learn. This warms the view modules, fonts and raster caches. It also fetches the
   Open-Meteo responses into a pass-through cache, so the take uses live data fetched seconds earlier and never
   waits on the network.
4. **Take.** Clears all storage, reloads Welcome as a brand-new visitor and records the storyboard below.
5. **Checks.** Verifies the MP4 with `ffprobe` (1920×1080, 30 fps, duration) and renders the thumbnail from the
   live Today hero. `--check-frames=<dir>` also saves a frame every 10 s and one after each scene marker.

| # | Scene | Caption |
|---|---|---|
| 1 | Title card | Code for Change 2026 · HeatWise · Personal heat & air safety, hour by hour |
| 2 | Problem cards | Extreme heat kills about 489,000 people a year (WHO) · In BC's 2021 heat dome, 98% died indoors and 56% lived alone (BC Coroners Service, 2022) |
| 3 | Onboarding: Get started → search the live city → 75+, no cooling, health condition, lives alone → Finish | "No sign-up. No API keys." · "Your profile never leaves your device." |
| 4 | Today: personal level, "Why is it …?", the ranked checklist | "Real forecasts become your personal risk" · "What to do, ranked" |
| 5 | Timeline: Heat → Air → UV | "Hour by hour: heat, air quality, UV" |
| 6 | Plan: Run or sports, 1 h → best (or least risky) window | "Find the safest time to go out" |
| 7 | Replay: Pacific Northwest heat dome at 4×, risk climbs to Extreme, jump to the peak, heatwave card, "Hottest in 10 years" tile, Exit | "Replay real heatwaves, hour by hour" · "Portland, June 28, 2021: 115°F" · "Hotter than any late-June day here in 10 years" (both values are read from the app) |
| 8 | People: add Mary (75+, no cooling, lives alone) → her level → Message → close | "Check on the people most at risk" |
| 9 | Learn: symptom checker → "yes" to confusion or fainting → emergency result | "Know the signs. Get help fast." |
| 10 | Closing card | HeatWise · Free · Open source · Works offline · Any city on Earth |

Notes for editing the script:

- Selectors use ids, roles, `data-*` attributes and visible text, because the CSS may change.
- Headless capture does not show native `<select>` pop-ups, `alert()`/`confirm()` dialogs or `title` tooltips.
  The script sets the person's age with `selectOption()` and shows a click ripple instead.
- If the app takes longer than about a second to respond, the wait is cut out of the video (`rec.pause()`).
- The recorder library is `recorder.mjs` (captions, cursor, highlights, title cards, smooth scrolling, encoding).
  Its header comment documents the API.

## The screenshots (`screenshots.mjs`)

```
node tools/demo-video/screenshots.mjs [--port=8141] [--only=today-desktop,plan-desktop,og] [--city="Accra,GH"]
```

All are light theme. Desktop screenshots are 1366×900 at device scale 1.5 (2049×1350 pixels).

| File | What it shows | Data |
|---|---|---|
| `docs/screenshots/today-desktop.png` | Today at the peak of the Pacific Northwest heat dome. Profile: 75+, no A/C, heart condition, lives alone | Bundled replay data |
| `docs/screenshots/today-mobile.png` | Today on a phone (390×844 at 3×) | Live, for the hottest city right now |
| `docs/screenshots/plan-desktop.png` | Best time for a walk in the next 3 days | Test fixtures |
| `docs/screenshots/people-desktop.png` | Two people, each with their own risk today | Test fixtures |
| `docs/screenshots/learn-desktop.png` | The symptom checker's emergency result | Test fixtures |
| `docs/screenshots/replay-desktop.png` | The heatwave replay gallery | Bundled replay data |
| `docs/screenshots/week-desktop.png` | 7 days, with the heatwave marked | Test fixtures |
| `docs/screenshots/devpost-cover.png` | 1500×1000 cover: desktop and phone screenshots with the name and tagline | Made from the two Today screenshots |
| `assets/og-image.png` | 1200×630 social card | Made from the replay Today hero |

"Test fixtures" are the recorded Open-Meteo responses in `tests/fixtures` (Alice Springs, 1–7 December 2026),
with the clock pinned as in the end-to-end tests, so those screenshots are the same on every run. The two
compositions are HTML pages rendered in Edge.

Data: weather and air quality by [Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0).
