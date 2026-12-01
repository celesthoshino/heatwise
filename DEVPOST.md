# Devpost submission: HeatWise

Ready-to-paste text for each field of the Devpost project form. Each block below has a copy button on
GitHub. First replace every `YOUR-USERNAME` and `YOUR-VIDEO-ID` (see the
[submission checklist](#submission-checklist) at the end).

## Project name

```text
HeatWise
```

## Elevator pitch

191 characters (Devpost allows 200):

```text
Hour-by-hour heat and air-quality safety, tuned to your age, health and home: when it's dangerous, what to do, the safest times to go out and who to check on. Free, private and works offline.
```

## About the project

About 990 words of Devpost Markdown. Paste the whole block into the "About the project" box.

```markdown
## Inspiration

In June 2021 a "heat dome" sat over the Pacific Northwest. Portland hit 116 °F (46.7 °C), and Lytton, British Columbia, reached 49.6 °C, Canada's all-time record. In British Columbia alone, 619 people died from the heat. When I read the BC Coroners Service review, the figures that stayed with me weren't the temperatures: **98% of those people died indoors, 56% lived alone, and 67% were 70 or older.** Most had no adequate cooling. They died at home, often with nobody checking on them.

Heat warnings were issued that week. But a warning for a whole region can't tell a 78-year-old who takes water pills and has no air-conditioning that *her* danger starts hours before everyone else's, and it can't remind her neighbour to call at 4 pm. The WHO estimates that about 489,000 people die from heat every year, and wildfire smoke adds a second, invisible hazard. I wanted to build something that does the personal maths, turns it into small, concrete actions, and helps people look after each other.

## What it does

HeatWise is a free web app that turns the live forecast for any place on Earth into personal, hour-by-hour guidance.

- **Today** answers three questions in seconds: how risky is it for me right now, why, and what should I do? Every hour gets one of five levels, from Low to Extreme, tuned to a short profile (age, health, medicines, home cooling, living alone, outdoor work), with a "Do this now" checklist.
- **Plan** finds the safest time for a walk, a bike ride, a run or an outdoor work shift and adds it to your calendar. **7 days** brackets the heatwaves ahead.
- **People** is built around that coroner's finding: each neighbour or relative gets their own daily risk, and on hot days a check-in schedule, ready-to-send messages, calendar reminders and a printable heat plan.
- **Learn** covers heat illness (CDC guidance) with a cautious "Is this an emergency?" checker, and the local emergency number is on every screen.
- **Heatwave Replay** makes the risk tangible. Pick Portland in 2021, London's first 40 °C day, New York's wildfire smoke or the 2024 Delhi heatwave, press play, and watch the same engine, with your profile, turn the timeline from green to purple, hour by hour. It needs no setup, so it works as a demo even in December.

It works in any city, in °C or °F, in the place's own time zone, and offline. There is no account: your profile and your people stay on your device.

## How I built it

I used plain HTML, CSS and JavaScript modules with no framework or build step: just static files on GitHub Pages, offline through a service worker. Forecasts, air quality, place search and 10 years of climate history come straight from Open-Meteo's free APIs: no keys and no server.

The heart is a small, pure risk engine that I could unit-test in Node:

- feels-like uses the US National Weather Service heat index;
- personal thresholds start at the NWS heat-index bands and drop 1.5 °C per vulnerability point, up to 4.5 °C;
- like the NWS HeatRisk product, each day is compared with 10 years of local history, and unusual heat, hot spells and warm nights without A/C raise the level;
- an estimated wet-bulb globe temperature (WBGT) covers work and exercise, and US AQI and WHO UV categories cover air and sun.

For Heatwave Replay, a Node script downloads historical weather, UV and air quality for each event in the same format as a live forecast, so a replay is the real engine on real data, not an animation.

I wrote 232 unit tests and 397 end-to-end checks that drive the real app in headless Edge at phone and laptop sizes, with recorded API responses and a pinned clock, offline mode and a GitHub Pages sub-path.

## Challenges I ran into

- **Time zones.** Open-Meteo applies today's UTC offset to every timestamp, which breaks days around daylight-saving changes and in replays. Every day in HeatWise is a true local calendar day (a London DST day has 23 hours).
- **Personal without crying wolf.** If the thresholds drop too far, a vulnerable person gets warnings on pleasant days and learns to ignore them. I settled on a 3-point cap, a 24 °C floor for Caution and a "typical for here" adjustment, and the app explains every number.
- **Honest data.** Model data is smoother than the famous records. Portland's modelled peak is 46.0 °C against 46.7 °C at the airport, and New York's modelled air peaks at AQI 161 while ground monitors reported about 484. The replays say so plainly.
- **An accessible chart.** The hour-by-hour SVG chart works as a keyboard slider, has a spoken summary and can switch to a table. Risk is never shown by colour alone.

## Accomplishments that I'm proud of

- The model is transparent: the thresholds, points and bands on the "How HeatWise works" page are read from the engine at run time.
- Replay shows why local context matters. On 19 July 2022 London's feels-like peaked at 36 °C, only "High" on the standard scale, but HeatWise rated it Extreme: it was hotter than any day at that time of year in the previous decade, and the third hot day in a row.
- It works anywhere in the world with zero setup, zero API keys and zero tracking.
- Every check passes: 232 unit tests and 397 end-to-end checks, with zero console errors.

## What I learned

Heat risk is personal and relative: the same 35 °C means something different for a teenager and for an 80-year-old with heart disease, and in Delhi or in London. The most important feature might not be a forecast at all, but a reminder to call someone. On the technical side, I learned about service workers, time zones, accessible SVG charts and testing science code against published tables.

## What's next for HeatWise

- Translations, starting with Spanish, French and Hindi.
- Opt-in alerts that still respect privacy.
- Official cooling-centre lists and ground-monitor air quality for more cities.
- Working with public-health experts and community groups to review the thresholds and pilot neighbour check-ins.
```

## Built with

```text
javascript, html5, css3, es-modules, progressive-web-app, service-worker, svg, localstorage, open-meteo, copernicus-era5, copernicus-cams, bigdatacloud, node.js, playwright, microsoft-edge, ffmpeg, github-pages, icalendar
```

## "Try it out" links

```text
https://YOUR-USERNAME.github.io/heatwise/
https://github.com/YOUR-USERNAME/heatwise
```

## Video demo link

```text
https://youtu.be/YOUR-VIDEO-ID
```

Video description (for YouTube):

```text
HeatWise turns the live weather and air-quality forecast into personal, hour-by-hour heat-safety guidance: when it's dangerous for you, what to do, the safest times to go out and who to check on. In about two minutes, this demo sets up a profile with live data for a hot city, finds the safest time to go out, replays the record 2021 Pacific Northwest heat dome, and shows the check-in and heat-illness tools.
```

## Image gallery

Upload these files from `docs/screenshots/`, in this order, with these captions:

| # | File | Caption |
|---|---|---|
| 1 | `devpost-cover.png` | HeatWise: personal heat and air safety, hour by hour. Free, private, works offline, any city. |
| 2 | `today-desktop.png` | Today, replaying the 2021 heat dome: Extreme risk for a 75-year-old without A/C, and what to do first. |
| 3 | `replay-desktop.png` | Heatwave Replay: real events, scored hour by hour with your own profile. |
| 4 | `today-mobile.png` | On a phone, with live data: one glance tells you how risky the heat is for you. |
| 5 | `plan-desktop.png` | Plan: the safest time to go out, with an hour-by-hour risk chart. |
| 6 | `people-desktop.png` | People: each person's own risk, check-in times and ready-to-send messages. |
| 7 | `week-desktop.png` | 7 days: the week ahead, with the heatwave bracketed and local climate context. |
| 8 | `learn-desktop.png` | Learn: a cautious "Is this an emergency?" checker with the local emergency number. |

Devpost accepts JPG, PNG or GIF images up to 5 MB, and a 3:2 ratio looks best. Use
`devpost-cover.png` (1500×1000, exactly 3:2) as the project thumbnail too. Every file here is under 1 MB.

## Submission checklist

- [ ] **Deploy to GitHub Pages** (see "Deploy to GitHub Pages" in `README.md`): create a public repo
      named `heatwise`, push, then Settings → Pages → Deploy from a branch → `main` / `(root)` → Save.
- [ ] **Test the live site** on a phone and a laptop: the welcome screen, "See a heatwave replay (no
      setup)", and a search for your own city.
- [ ] **Replace placeholders:** `YOUR-USERNAME` in `README.md` and this file. Optionally make `og:image`
      absolute and add `og:url` in `index.html`.
- [ ] **Watch the demo video** that is already recorded: `demo-video/out/heatwise-demo.mp4` (about
      2:15). If you change the app, re-record it with `npm run demo` (needs ffmpeg and internet; see
      `README.md`). You can also add your own voice-over. Check the hackathon's length limit.
- [ ] **Upload the video to YouTube** (Public or Unlisted): `demo-video/out/heatwise-demo.mp4`, with
      `heatwise-demo.srt` as captions and `thumbnail.png` as the thumbnail (custom thumbnails need a
      verified YouTube account). Paste the link in Devpost and in `README.md`.
- [ ] **Paste the links:** the live demo and the GitHub repo under "Try it out".
- [ ] **Fill in the form:** project name, elevator pitch, "About the project", "Built with", the video
      link and the gallery images with captions, all from this file.
- [ ] **Add your name** to your Devpost profile and the project, and set the **team members** (just
      you, or invite anyone who helped).
- [ ] **Read the hackathon rules** for anything extra, such as tracks or prize categories, eligibility,
      or required disclosures. If they ask for anything extra, add it under "How I built it".
- [ ] **Optional:** add a sentence of your own to "Inspiration" about why this matters to you.
- [ ] **Submit before the deadline**, then open the public project page and check that everything shows.
