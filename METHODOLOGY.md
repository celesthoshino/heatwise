# HeatWise methodology

This document describes, exactly as implemented, how HeatWise turns a weather and air-quality forecast
into a personal risk level for every hour, and how it picks advice and safe times. Every constant below
is quoted from the code. If this document and the code ever disagree, the code wins:

| Module | What it holds |
|---|---|
| [`js/science.js`](js/science.js) | Heat index, wet-bulb temperature, WBGT estimates, AQI and UV categories |
| [`js/climate.js`](js/climate.js) | Climate normals and percentiles |
| [`js/risk.js`](js/risk.js) | Personal thresholds, day adjustments, levels, heatwaves (`computeRisk`) |
| [`js/planner.js`](js/planner.js) | Safest time windows (`findWindows`) |
| [`js/advice.js`](js/advice.js) | Advice rules and headlines (`buildAdvice`) |
| [`js/api.js`](js/api.js) | Data requests, normalisation, caching, climate history |

The model itself (`science`, `climate`, `risk`, `planner`, `advice`) is pure JavaScript with no DOM,
storage or device time zone, so it runs and is tested in Node. The app's own *Learn → How HeatWise works*
page reads its thresholds, points and bands from the same functions at run time.

> HeatWise is a planning aid, not a medical device. Its thresholds are a transparent, conservative model
> built on public scales. They have not been clinically validated (see [Limitations](#15-limitations)).

## Contents

1. [Data in](#1-data-in)
2. [Feels-like temperature](#2-feels-like-temperature)
3. [Personal heat thresholds](#3-personal-heat-thresholds)
4. [Local climate and build-up: day adjustments](#4-local-climate-and-build-up-day-adjustments)
5. [Heat stress for work and exercise: WBGT](#5-heat-stress-for-work-and-exercise-wbgt)
6. [Air quality](#6-air-quality)
7. [UV](#7-uv)
8. [Putting it together: hours, days and reasons](#8-putting-it-together-hours-days-and-reasons)
9. [Heatwave detection](#9-heatwave-detection)
10. [Advice: "Do this now"](#10-advice-do-this-now)
11. [Planner: the safest time windows](#11-planner-the-safest-time-windows)
12. [Check-ins for other people](#12-check-ins-for-other-people)
13. [Units, time zones and missing data](#13-units-time-zones-and-missing-data)
14. [Validation](#14-validation)
15. [Limitations](#15-limitations)
16. [References](#16-references)

## 1. Data in

All data comes from [Open-Meteo](https://open-meteo.com/) (free, no API key, CC BY 4.0). Every request
uses `timezone=auto&timeformat=unixtime&wind_speed_unit=ms`. Temperatures are stored in °C, wind in m/s
and times as epoch milliseconds (UTC) everywhere; units are converted only for display.

**Forecast** (`api.open-meteo.com/v1/forecast`, `forecast_days=7`, coordinates rounded to 0.01°):
168 hours starting at local midnight today.
- Hourly: `temperature_2m`, `relative_humidity_2m`, `dew_point_2m`, `apparent_temperature`,
  `wet_bulb_temperature_2m`, `uv_index`, `wind_speed_10m`, `shortwave_radiation`, `cloud_cover`,
  `is_day`, `weather_code`.
- Daily: `temperature_2m_max`, `temperature_2m_min`, `apparent_temperature_max`,
  `apparent_temperature_min`, `uv_index_max`, `sunrise`, `sunset`.

**Air quality** (`air-quality-api.open-meteo.com/v1/air-quality`, CAMS models): hourly `us_aqi`, the
US-AQI sub-indices for PM2.5, PM10, ozone and NO₂, and the four concentrations. It is joined onto the
forecast **by timestamp**, not by position. The models cover about 5 days; later hours stay `null`.
The *main pollutant* of an hour is the one with the highest US-AQI sub-index (ties go to PM2.5, then
PM10, ozone, NO₂). If only the air-quality request fails, the forecast still loads with `null` AQI.

**Climate history** (`archive-api.open-meteo.com/v1/archive`, ERA5-based reanalysis): daily
`temperature_2m_max` and `temperature_2m_min` for the **10 full years before the current year**
(`loadNormals`: `endYear = currentYear − 1`, `years = 10`, so 2016–2025 in 2026). Coordinates are
rounded to 0.1°, and the history is cached on the device without expiry.

**Heatwave Replay data** (`tools/build-replays.mjs`, saved in `data/replays/`): the same hourly
variables from the Historical Weather API (reanalysis), hourly UV from the Historical Forecast API
(the reanalysis has no UV), CAMS air quality where the model has history (`null` otherwise, so the
2021 replay is heat-only), and 10 years of daily highs and lows before the event year (2011–2020 for
2021, and so on). Each file is an ordinary `ForecastBundle`, so a replay runs through exactly the same
engine as a live forecast.

**Fetching and caching** (`js/api.js`): each request has a 12 s timeout (`FETCH_TIMEOUT_MS`) and one
retry after a network error, timeout or HTTP 5xx. A saved forecast younger than 30 minutes
(`CACHE_FRESH_MS`) is reused without a request; one older than 3 hours (`CACHE_STALE_MS`) is flagged
stale. If a refresh fails, the saved forecast stays on screen with a warning.

**The profile** (`DEFAULT_PROFILE` in `js/risk.js`):

| Field | Values | Default |
|---|---|---|
| `ageGroup` | `baby` (0–4), `child` (5–12), `teen` (13–17), `adult` (18–64), `older` (65–74), `senior` (75+) | `adult` |
| `pregnant` | true / false (ignored for `baby` and `child`) | false |
| `conditions` | any of `heart`, `lung`, `kidney`, `diabetes`, `mental`, `other` | none |
| `medications` | takes medicines that affect heat tolerance | false |
| `homeCooling` | `ac`, `fan`, `none` | `ac` |
| `livesAlone` | true / false | false |
| `outdoorWork` | works or exercises outdoors | false |
| `acclimatized` | used to the heat | true |

Missing or invalid fields are repaired to these defaults (`normalizeProfile`), so old or damaged saved
data can never break the engine.

## 2. Feels-like temperature

```
feelsLike = NWS heat index (T, RH)   if T ≥ 26.7 °C (80 °F) and RH is known
          = apparent temperature      otherwise, when available (Open-Meteo; includes wind chill)
          = air temperature           otherwise
```

`HEAT_INDEX_MIN_C = 26.7`. The number HeatWise shows is the number it judges.

**NWS heat index** (`heatIndexC`), computed in °F with RH clamped to 0–100 %:

1. Simple formula (Steadman), which already averages T with a humidity-adjusted temperature:
   ```
   HI = 0.5 × (T + 61 + 1.2 × (T − 68) + 0.094 × RH)
   ```
2. If that is 80 °F or more, use the Rothfusz (1990) regression instead:
   ```
   HI = −42.379 + 2.04901523·T + 10.14333127·RH − 0.22475541·T·RH − 0.00683783·T²
        − 0.05481717·RH² + 0.00122874·T²·RH + 0.00085282·T·RH² − 0.00000199·T²·RH²
   ```
   with the two NWS adjustments:
   - RH < 13 % and 80 ≤ T ≤ 112 °F: subtract `((13 − RH) / 4) × √((17 − |T − 95|) / 17)`
   - RH > 85 % and 80 ≤ T ≤ 87 °F: add `((RH − 85) / 10) × ((87 − T) / 5)`

Examples, computed by `heatIndexC`:

| Air temperature | Humidity | Feels like |
|---|---|---|
| 30 °C (86 °F) | 50 % | 31.0 °C (88 °F) |
| 35 °C (95 °F) | 40 % | 37.2 °C (99 °F) |
| 35 °C (95 °F) | 70 % | 50.3 °C (123 °F) |
| 40 °C (104 °F) | 20 % | 39.4 °C (103 °F) |
| 46 °C (115 °F) | 13 % | 44.7 °C (113 °F) |

In very dry heat the heat index is slightly *below* the air temperature. The Portland replay shows
this: at the 2021 peak the air was 46 °C at 13 % humidity and the feels-like was 44 °C.

## 3. Personal heat thresholds

**Standard thresholds** (`BASE_THRESHOLDS`) are the NWS heat-index categories:

| Level | Starts at (feels-like) | NWS category |
|---|---|---|
| 0 Low | below 26.7 °C | |
| 1 Caution | 26.7 °C (80 °F) | Caution |
| 2 High | 32.2 °C (90 °F) | Extreme Caution |
| 3 Very high | 39.4 °C (103 °F) | Danger |
| 4 Extreme | 51.7 °C (125 °F) | Extreme Danger |

**Vulnerability points** (`vulnerability`):

| Risk factor | Label in the app | Points |
|---|---|---|
| Age 75+ (`senior`) | Age 75+ | 2 |
| Age under 5 (`baby`) | Child under 5 | 2 |
| Age 65–74 (`older`) | Age 65–74 | 1 |
| Age 5–12 (`child`) | Child 5–12 | 1 |
| Age 13–64 (`teen`, `adult`) | | 0 |
| Pregnancy | Pregnancy | 1 |
| Any health condition | Health condition | 1 |
| Medicines that make heat harder to handle | Medicines that affect heat tolerance | 1 |
| No air-conditioning at home | No air-conditioning | 1 |
| Fan only | Fan only | 0.5 |
| Not used to the heat yet | Not used to the heat yet | 1 |
| Lives alone | Lives alone | 0.5 |

```
V     = min(3, sum of points)          MAX_POINTS = 3
shift = 1.5 °C × V                     SHIFT_PER_POINT = 1.5, so at most 4.5 °C

caution  = max(24, 26.7 − shift)       CAUTION_FLOOR = 24
high     = 32.2 − shift
veryHigh = 39.4 − shift
extreme  = 51.7 − shift
```

The **heat level** of an hour is the highest threshold its feels-like temperature reaches (`≥`).
Missing values give level 0. Examples from `personalThresholds`:

| Profile | Points | Shift | Caution | High | Very high | Extreme |
|---|---|---|---|---|---|---|
| Healthy adult, A/C, used to the heat | 0 | 0 | 26.7 | 32.2 | 39.4 | 51.7 |
| Child 5–12 | 1 | 1.5 | 25.2 | 30.7 | 37.9 | 50.2 |
| Age 65–74, fan only | 1.5 | 2.25 | 24.45 | 29.95 | 37.15 | 49.45 |
| Pregnant, not used to the heat | 2 | 3 | 24 | 29.2 | 36.4 | 48.7 |
| Age 75+, heart condition, medicines, no A/C, lives alone | 5.5 → 3 | 4.5 | 24 | 27.7 | 34.9 | 47.2 |

So a feels-like of 35 °C is *High* for a healthy adult but *Very high* for the last person in the table.
The cap keeps the model from crying wolf on ordinary summer days, and the 24 °C floor stops Caution
from starting at temperatures that are simply pleasant. Both are design choices, not published values.

## 4. Local climate and build-up: day adjustments

The same heat is more dangerous where it is rare, when it lasts for days, and when nights give no
relief. This step is inspired by the US National Weather Service's
[HeatRisk](https://www.wpc.ncep.noaa.gov/heatrisk/), which also compares forecasts with local climate.

### 4.1 Climate normals (`buildNormals`)

- A 365-day calendar: 29 February counts as 28 February (`doyIndex`).
- For each calendar day, pool every daily maximum within **±15 days** (`windowDays = 15`, wrapping
  around New Year) across the 10 baseline years: about 31 × 10 = 310 values.
- Store the percentiles p10, p25, p50, p75, p90, p95 and p99 (linear interpolation between order
  statistics, the common "type 7" definition), plus the maximum and the count.
- Fewer than 10 values (`MIN_SAMPLES = 10`) means no normals for that day.

### 4.2 Where a day sits (`tmaxPercentile`, `anomalyLabel`)

A day's high is placed on a piecewise-linear curve through (p10 → 10, p25 → 25, p50 → 50, p75 → 75,
p90 → 90, p95 → 95, p99 → 99, max → 100). Below p10 it falls 10 points per °C, reaching 0 at p10 − 10 °C;
at or above the maximum it is 100. The day's high is the daily forecast maximum (or the hourly
maximum if that is missing).

| Percentile | Label |
|---|---|
| ≤ 75 | typical |
| ≤ 90 | warm |
| < 95 | hot for here |
| < 99 | unusual |
| < 100 | very unusual |
| 100 | record (hotter than any day in the baseline window) |

### 4.3 The four adjustments

They apply only on days with at least one hour at Caution or above, and only to the hours that are
already at Caution or above (an hour at Low is never raised).

| Code | Effect | Condition | Reason shown |
|---|---|---|---|
| `typical` | −1 | Normals exist, the day's high ≤ local p75, the person is used to the heat and V < 2 | "Typical heat for this place and season." |
| `unusual` | +1 | Normals exist and the day's high ≥ local p95 | "Hotter than ~97% of days here at this time of year." (or "Hotter than any day here at this time of year in 2016–2025.") |
| `streak` | +1 | 3rd or later consecutive day whose personal heat level, after the climate adjustments above, is High or more | "Day 3 of a hot spell — heat stress builds up." |
| `warmNight` | +1 | The night before (21:00 the previous day to 07:00, inclusive) never dropped below 24 °C, and home cooling is not A/C | "Little relief the night before (low of 26°C)." |

```
net   = clamp(sum of effects, −1, +2)      MIN_ADJUSTMENT = −1, MAX_ADJUSTMENT = 2
level = clamp(heat level + net, 0, 4)      (only for hours with heat level ≥ 1)
```

Constants: `WARM_NIGHT_C = 24`, `NIGHT_START_HOUR = 21`, `NIGHT_END_HOUR = 7`. A warm night raises the
day that follows it (the night of 27–28 June raises 28 June).

## 5. Heat stress for work and exercise: WBGT

Wet-bulb globe temperature (WBGT, ISO 7243) adds sunshine and wind to heat and humidity. Forecasts
don't include it, so HeatWise **estimates** it with a simplified energy balance and labels it as an
estimate everywhere.

### 5.1 Estimating WBGT (`js/science.js`)

```
Tw  = Open-Meteo wet_bulb_temperature_2m, or Stull (2011) when missing:
      Tw = T·atan(0.151977·√(RH + 8.313659)) + atan(T + RH) − atan(RH − 1.676331)
           + 0.00391838·RH^1.5·atan(0.023101·RH) − 4.686035      (RH clamped to 1–100 %, Tw ≤ T)

Shade:  WBGT = 0.7·Tw + 0.3·Ta

Sun (shortwave radiation ≥ 50 W/m², SUN_MIN_SOLAR = 50):
      v   = max(1, 0.75 × wind10)     m/s   (unknown wind counts as calm: the cautious choice)
      hc  = 13.46 · v^0.6
      ΔTg = 0.3 · solar / (hc + 6.3)        how much hotter a black globe gets than the air
      Tg  = Ta + ΔTg
      Tnw = Tw + 0.1·ΔTg
      WBGT = 0.7·Tnw + 0.2·Tg + 0.1·Ta      (always ≥ the shade value; the difference is 0.27·ΔTg)
```

An hour's WBGT is the sun value during the day (`is_day`) and the shade value at night. Worked example
(32 °C, 50 % humidity, 800 W/m², wind 2 m/s): Tw 24.0 °C, globe 42.2 °C, WBGT 26.4 °C in the shade and
29.2 °C in the sun.

### 5.2 Bands (`WBGT_BANDS`, `wbgtLevel`)

| Level | Moderate effort, from | Heavy effort, from |
|---|---|---|
| 1 Caution | 23 °C | 21 °C |
| 2 High | 27 °C | 25 °C |
| 3 Very high | 30 °C | 28 °C |
| 4 Extreme | 33 °C | 31 °C |

Every band is lowered by **half the personal shift** (`shift / 2`, at most 2.25 °C). The heavy-effort
bands follow the Japan Sport Association's WBGT categories for sport (21, 25, 28 and 31 °C); the
moderate-effort bands sit 2 °C higher. In the worked example above, 29.2 °C is High for moderate
effort and Very high for heavy effort.

### 5.3 The outdoor-work rule

If `outdoorWork` is set, every hour from **07:00 to 18:59** local time (`WORK_START_HOUR = 7`,
`WORK_END_HOUR = 19`) takes:

```
heat level = max(heat level after day adjustments, wbgtLevel(WBGT, 'moderate', shift / 2))
```

and gains the reason "Outdoor work: heat stress (WBGT) is about 29°C." The planner uses the same bands
for active plans (see [section 11](#11-planner-the-safest-time-windows)).

## 6. Air quality

US AQI categories (US EPA AirNow; AQI values are rounded to whole numbers): Good 0–50, Moderate 51–100,
Unhealthy for sensitive groups 101–150, Unhealthy 151–200, Very unhealthy 201–300, Hazardous 301+.

**Air level** (`airLevel`):

| Level | Most people | Sensitive groups | Lung condition |
|---|---|---|---|
| 1 Caution | AQI 101+ | (goes straight to High) | AQI 51+ |
| 2 High | AQI 151+ | AQI 101+ | AQI 101+ |
| 3 Very high | AQI 201+ | AQI 151+ | AQI 151+ |
| 4 Extreme | AQI 301+ | AQI 201+ | AQI 201+ |

**Sensitive groups** (`sensitiveAir`): children under 5, children 5–12, teens 13–17, adults 65–74 and
75+, pregnancy, a heart or lung condition, and people who work or exercise outdoors. A lung condition
is also sensitive, and additionally reaches Caution from AQI 51. A missing AQI gives a `null` air level
(shown as "No data", never as "Good").

## 7. UV

`uvLevel` follows the WHO UV index categories: 1 from 3 (Moderate), 2 from 6 (High), 3 from 8 (Very
high), 4 from 11 (Extreme). UV is shown and advised on (the UV tile, the `uv-protect` advice and the
planner's tips and score), but it **does not change the overall level**, because shade and sunscreen
deal with it.

## 8. Putting it together: hours, days and reasons

For every hour (`computeRisk`, which never throws on missing data):

1. Feels-like → personal heat level ([sections 2–3](#2-feels-like-temperature)).
2. Day adjustments ([section 4](#4-local-climate-and-build-up-day-adjustments)).
3. The outdoor-work rule ([section 5.3](#53-the-outdoor-work-rule)).
4. **Overall level = max(heat level, air level, treating a missing air level as 0).**
5. **Driver:** `none` at level 0; `heat` if the heat level ≥ the air level (ties go to heat); else `air`.
6. **Reasons**, in plain words with the user's units: the feels-like with air temperature and humidity;
   where the person's current band starts ("Your High level starts at 30°C."); the profile factors when
   they raised the level; every day adjustment; the outdoor-work WBGT; the air quality, and the
   sensitivity factors when they raised it.

For every local calendar day:
- **Level** = the day's worst hour (also heat level, air level and UV level separately).
- **Feels-like maximum and its time**, highest and lowest temperature, the **night minimum**
  (21:00 the day before to 07:00), the **highest AQI and its time**, the highest UV, the percentile
  and label from [section 4.2](#42-where-a-day-sits-tmaxpercentile-anomalylabel), the adjustments and
  the hot-spell day number.
- **Peak window:** the unbroken run of hours around the day's highest feels-like where the heat level
  is High or more. There is none if the hottest hour is below High.

`computeRisk` takes well under 5 ms for a 168-hour forecast (the unit test enforces an average below
5 ms over 100 runs), so it simply runs again whenever the data, profile, units or hour change.

## 9. Heatwave detection

A heatwave is an **environmental** signal, so it is judged for the default profile (a healthy adult who
is used to the heat, has A/C and 0 points), using the standard thresholds plus the climate adjustment
(−1 on a typical day at or below p75, +1 at or above p95). Days belong to a heatwave when they are part
of either:

- **3 or more consecutive days** at **High or above** that are **not typical** for the place (a high
  above the local p75; without local normals, this condition is skipped), or
- **2 or more consecutive days** with a high **≥ the local p95** and a level of **Caution or above**.

A heatwave means unusual heat for the place. In the humid tropics the heat index reaches High on
ordinary days; those days keep their own (personal) levels and advice, but they are not called a heatwave.

Flagged consecutive days merge into one run. HeatWise reports the **first run that is still going on or
still ahead**: its start and end dates, number of days, peak feels-like and its time, and whether it
is ongoing. Today shows it as a heatwave card, the 7-day view brackets those days, and the
`heatwave-prepare` advice appears when it starts after today.

## 10. Advice: "Do this now"

`buildAdvice` looks at the rest of the local day, from now:

- **H** = highest heat level left today; **A** = highest air level left today;
- **UVmax** = highest UV in the remaining daylight hours;
- **tonight** = the coming night (21:00 to 07:00) stays at or above 24 °C and there is no A/C;
- **hw** = a heatwave that starts after today.

Each rule has a stable id, so a ticked item stays ticked for that day and place.

| Rule id | When | Priority |
|---|---|---|
| `avoid-peak` | H ≥ 2 and today's peak window ends after now | 1 |
| `cool-place` | H ≥ 2 and no A/C | 1 |
| `fan-limit` | H ≥ 3 and fan only ("above about 35 °C a fan can't prevent heat illness") | 1 |
| `heat-signs` | H ≥ 3 (with the local emergency number) | 1 |
| `alone` | H ≥ 2 and lives alone | 1 |
| `kids-car` | H ≥ 1 and a child under 13 | 1 if H ≥ 2, else 2 |
| `air-limit` | A ≥ 1 (what to do follows the EPA AirNow guidance for the worst AQI category left today, for sensitive groups or everyone else) | 1 if A ≥ 2, else 2 |
| `hydrate` | H ≥ 1 | 2 |
| `best-time` | H ≥ 2 and a 60-minute walk window today or tomorrow has a lower level than H | 2 |
| `meds` | H ≥ 2 and medicines that affect heat tolerance | 2 |
| `condition` | H ≥ 2 and any health condition | 2 |
| `kids-care` | H ≥ 2 and a child under 13 | 2 |
| `pregnant` | H ≥ 2 and pregnant | 2 |
| `work-breaks` | H ≥ 2 and outdoor work ("about 250 ml of water every 15–20 minutes") | 2 |
| `check-others` | H ≥ 2 and people saved (names them), or H ≥ 3 and none ("Check on older neighbours") | 2 |
| `air-indoors` | A ≥ 2 (a HEPA purifier only for particles; with H ≥ 2 and no A/C, go somewhere cooler with cleaner air if it gets too hot inside) | 2 |
| `air-mask` | A ≥ 2 and the main pollutant is PM2.5 (N95/FFP2; never a mask for a child under 5, who stays inside in clean air; a child 5–12 only if it fits) | 2 |
| `uv-protect` | UVmax ≥ 3 (with the hours protection is needed) | 1 if UVmax ≥ 8, else 2 |
| `home-cool` | H ≥ 2 | 3 |
| `clothes` | H ≥ 2 | 3 |
| `acclimatize` | H ≥ 2 and not used to the heat | 3 |
| `air-lungs` | A ≥ 1 and a lung condition | 3 |
| `all-clear` | level now 0, H = 0, A = 0 and UVmax < 3 | 3 |
| `stay-ready` | H = 0 and no heatwave ahead | 3 |
| `night-warm` | tonight (returned separately as `tonight`) | 2 |
| `heatwave-prepare` | hw (returned separately in `prepare`) | 2 |

Actions are sorted by priority (rule order breaks ties) and capped at 8 (`MAX_ACTIONS`). The headline
depends on the overall level now and its driver:

| Level | Heat | Air |
|---|---|---|
| 0 | Low risk right now | Low risk right now |
| 1 | Take care in the heat | Air quality needs care |
| 2 | High heat risk for you | High air-quality risk for you |
| 3 | Very high heat risk — limit time outside | Very high air-quality risk — stay inside if you can |
| 4 | Extreme danger — stay somewhere cool | Extreme air-quality risk — stay indoors |

Air headlines name the person's level, not an EPA category, because sensitive groups reach each level
one AQI band early.

The summary sentence gives the feels-like now, the later peak (if at least 1 °C higher) and its time, a
warm night if there is one, and the air quality now and later.

## 11. Planner: the safest time windows

**Activities** (`ACTIVITIES`): walk or errands (light); kids playing outside, gardening or yard work,
bike ride (moderate); run or sports, outdoor work shift (heavy).

**Activity level for one hour** (`activityLevel`):

```
heat = hour's heat level                                         light effort
heat = max(hour's heat level, wbgtLevel(WBGT, effort, shift/2))  moderate or heavy effort
air  = hour's air level, +1 (max 4) for moderate or heavy effort when AQI > 100
level = max(heat, air)
```

**Search** (`findWindows`):
- Hours from `fromIndex` (now) for `horizonHours` (72 by default; the Plan page uses the rest of today
  or the next 3 days). If more than half of the current hour has passed, the search starts at the next hour.
- Only hours with a local time from 05:00 up to 22:00 (`earliestHour = 5`, `latestHour = 22`), unless
  "Include early morning & night" is on. Hours without a feels-like value are never used.
- A window is `ceil(duration / 60)` consecutive allowed hours; its level is its worst hour.
- **Score** (lower is better):
  ```
  score = level × 1000 + max(0, maxWBGT − comfort) × 10 + max(0, 12 − minFeelsLike) × 3
          + Σ max(0, UV − 5) × 3 + maxAQI / 25 + hoursFromNow × 1
  ```
  where comfort is a WBGT of 18 °C, lowered by half the personal shift. Risk level always dominates.
  Within a level, heat stress only counts above that comfortable point and cold hours (feels-like below
  12 °C) count against, so on a cold or mild day the planner picks a milder hour rather than a freezing
  dawn; and waiting counts, so a window today beats a slightly cooler one a day or two later.
- The best non-overlapping windows are returned, best first (ties go to the earliest). `noSafeWindow`
  is set when even the best window is Very high or worse; the Plan page then suggests indoor options.

**Tips** for a window: "Risky even at the best time..." (level ≥ 3); shade and about 250 ml of water
every 15–20 minutes (heavy effort or level ≥ 2, when heat is at least Caution); "Air quality is
[category] (AQI n): keep it shorter and easier" (AQI > 100), plus a well-fitted N95 mask only when fine
particles drive the AQI and never for kids playing outside (N95s don't filter ozone or fit young
children); sunscreen, hat and sunglasses (UV ≥ 3); otherwise at Caution, "Bring water and take it easy."

The Plan page shows up to three options, stretches each window over the neighbouring hours that are
no riskier ("Low risk any time 8–10 pm"), marks the one you can start soonest, highlights them on the
timeline, and turns any of them into a calendar event with a reminder 30 minutes before.

## 12. Check-ins for other people

Each person on the People page gets a profile built from four answers (`personProfile`): age group,
lives alone, home cooling, and "has a health condition" (counted as one condition). Their risk is then
computed by the same `computeRisk`, so a 75-year-old neighbour with only a fan can be at Very high
while the user is at High.

- On days when the person's level is **High or above**, their usual check-in times (10:00 and 16:00
  by default) become a schedule. A check-in is "due" from 30 minutes before its time.
- On days at **Very high or above**, one extra check is added: 19:00, or the first of 13:00, 21:00,
  08:00, 11:00 and 15:00 that is at least 2 hours from their usual times (`extraCheckTime`).
- "Remind me" exports those check-ins for every hot day in the forecast as calendar events (.ics,
  RFC 5545); the message text adapts to today's or tomorrow's level.

## 13. Units, time zones and missing data

- Temperatures are °C internally; `js/format.js` is the only place they become °F. Units follow the
  user's setting, or the country of the place when set to Auto (°F for the US and its territories,
  Liberia, Myanmar, the Bahamas, Belize, the Cayman Islands, Palau, Micronesia and the Marshall Islands).
- Every time is shown in the **place's** IANA time zone, never the device's. Days are local calendar
  days, so a daylight-saving day has 23 or 25 hours. Open-Meteo applies the current UTC offset to every
  timestamp in a response, so each day's start is recomputed as the true local midnight.
- Missing values never become numbers: formatters print "–", missing air is `null`, and the planner
  never calls an hour without data "safe". An hour without temperature data never reads as Low by
  default: it takes the higher heat level of the nearest hours with data (`estimated: true`, and its
  reasons say so).
- A saved forecast that no longer covers the current hour (for example, opened offline a week later)
  is never shown as the current risk: the app says the saved forecast has run out and offers a retry.

## 14. Validation

### 14.1 Unit tests: 232 tests, `npm test`

| File | Tests | What it checks |
|---|---|---|
| `tests/science.test.js` | 19 | The heat index against 7 points of the NWS heat-index table (within ±1.5 °F), both NWS adjustments, the 26.7 °C cut-off, rising with humidity; Stull's 20 °C / 50 % → 13.7 °C; the WBGT formulas, sun ≥ shade, and the 50 W/m² fallback; AQI and UV category boundaries; null safety |
| `tests/risk.test.js` | 37 | Every factor's label and points, the 3-point cap, the 24 °C floor, levels exactly at each threshold, WBGT bands with the personal shift, air levels for general, sensitive and lung profiles, outdoor work from 07:00 to 18:59, each day adjustment, the +2 clamp, day summaries, peak windows, heatwaves (ongoing, future, the p95 rule, environmental not personal), a 23-hour DST day in London, broken input, and speed (< 5 ms for 168 hours) |
| `tests/climate.test.js` | 13 | The 365-day calendar, 29 February, the window wrapping around New Year, skipped gaps and out-of-baseline years, monotonic percentiles, interpolation, the extremes, and the label boundaries |
| `tests/planner.test.js` | 20 | Activity levels, the AQI > 100 bump, best-first and non-overlapping windows, time limits and night hours, duration rounding, `noSafeWindow`, unit-aware tips, WBGT in the sun, the search range, and skipping a half-finished hour |
| `tests/advice.test.js` | 27 | Every one of the 26 rules (trigger and priority), sorting, the cap of 8, unique ids, no °C or ml for °F users, headlines, the summary, and no data |
| `tests/api.test.js` | 65 | Request URLs, the attribution text, DST and half-hour time zones, normalisation (timestamps, gap filling, joining air quality by time, the main pollutant, true local midnights), retries, timeouts and aborts, the 30-minute and 3-hour cache rules, blocked or full storage, climate normals, place search and GPS rounding, and every replay file (structure, peaks checked against `science.js`, a 10-year baseline before each event) |
| `tests/format.test.js` | 17 | Units, rounding, time zones (including DST changes and fixed offsets), 12 and 24-hour clocks, ranges, relative days, and "–" for missing values |
| `tests/ics.test.js` | 16 | RFC 5545 calendar files: CRLF, UTC times, escaping, 75-octet line folding that never splits a UTF-8 character, alarms and UIDs |
| `tests/emergency.test.js` | 8 | Emergency numbers, the 112 fallback and the user's own number |
| `tests/sw.test.js` | 6 | The service worker precaches every shipped file, and every precached path exists |
| `tests/state.test.js` | 4 | A GPS fix whose name lookup failed keeps the saved place's name, country and time zone; a full store frees space by dropping forecasts of removed places; when nothing can be saved, the app says so with a banner instead of failing silently |

### 14.2 End-to-end tests: 397 checks, `npm run e2e`

`tools/e2e.mjs` drives the real app in headless Microsoft Edge at phone (390×844) and laptop (1366×900)
sizes. The weather APIs are answered from saved responses for Alice Springs, Australia
(`tests/fixtures/`) and the clock is pinned (15:00 local on a mild day and on the hottest forecast day),
so every run sees the same forecast. Any console error or warning, page error, unhandled promise
rejection or request to an unexpected host fails the run. Each page is also linted for unnamed
controls, unlabelled fields, duplicate ids, small touch targets, a single `<h1>` and sideways scrolling.

The 14 scenarios: every route in light and dark; onboarding (search and GPS); Today (hero, timeline
keyboard use, metric switch, table view, checklist, "Why this level?"); 7 days; Plan (windows, deep
links, a valid .ics file, cool places); People (add, edit, check in, message, print, delete); Learn
(the symptom checker reaching "emergency", deep links); Settings (thresholds match `personalThresholds`,
°F everywhere and never °C, dark theme, large text); switching places; Heatwave Replay (play, speed,
scrub, peak, exit; at the Portland peak a 75+ person without A/C is at Extreme); offline use with the
service worker; failures (service down, corrupt saved data, failed search); a live smoke test against
the real APIs; and hosting under `/heatwise/` like GitHub Pages.

### 14.3 Sanity check on four real events (not a formal validation)

`computeRisk` on the four Heatwave Replay files, for a healthy adult and for a person aged 75+ with a
heart condition, medicines that affect heat tolerance, no A/C and living alone (day levels in order):

| Event | Healthy adult | 75+, heart condition, medicines, no A/C, alone | Heatwave flagged |
|---|---|---|---|
| Portland, 25–30 June 2021 | Very high, Very high, Extreme, Extreme, Extreme, Caution | Very high, Extreme, Extreme, Extreme, Extreme, Very high | 25–29 June |
| London, 16–20 July 2022 | Caution, High, Very high, Extreme, Low | High, Very high, Extreme, Extreme, Caution | 17–19 July |
| New York smoke, 5–9 June 2023 | Low, High\*, High\*, High\*, Caution\* | Low, Very high\*, Very high\*, Very high\*, High\* | none |
| New Delhi, 26–31 May 2024 | Extreme on all 6 days | Extreme on all 6 days | 26–31 May |

\* driven by air quality; the heat level never went above Caution.

London shows why local context matters: on 19 July 2022 the feels-like peaked at 35.9 °C, only High on
the standard scale. HeatWise rated it Extreme because the day was hotter than any day at that time of
year in its 2012–2021 baseline (+1) and the third day in a row at High or above (+1). New York shows the air side: almost no
heat risk, but High for everyone and Very high for sensitive groups.

## 15. Limitations

- **Forecasts can be wrong**, and they are less certain several days ahead.
- **Area averages.** Weather models and reanalysis describe grid cells, not streets. The Portland
  replay's hottest hour is 46.0 °C, while Portland airport recorded 46.7 °C (116 °F) that day. Urban
  heat, a top-floor flat or a parked car can be much hotter than the forecast.
- **Indoor heat is unknown**, although 98% of the people who died in British Columbia's 2021 heat
  dome died indoors (BC Coroners Service, 2022).
- **The heat index assumes shade.** The NWS notes that full sunshine can add up to 15 °F (about 8 °C).
  HeatWise accounts for sun only through the WBGT estimate (outdoor work and active plans).
- **WBGT is an estimate** from a simplified energy balance, not a measurement or a full physical model
  such as Liljegren et al. (2008).
- **The vulnerability points, the 3-point cap and the 24 °C floor are design choices** made to be
  conservative without causing alarm fatigue. They are not derived from an epidemiological study and
  have not been validated. People can get ill below every threshold.
- **Short memory.** A live forecast starts at local midnight today, so a hot spell that began before
  today is counted from today, and the first night's minimum only sees 00:00–07:00.
- **Air quality** comes from CAMS models (about 5 days ahead, smoother than ground monitors). In the New
  York replay the modelled peak is AQI 161, while monitors reported about 484. When the air-quality
  forecast is missing, the overall level is heat-only (the app says so).
- **Climate normals** use 10 years of reanalysis. The tails (p99, the maximum) rest on few values, and a
  "record" means hotter than any day in that baseline window, not an all-time record.
- **People profiles are simplified** (four questions; any health condition counts as one condition).
- **Emergency numbers** are listed for 61 countries and territories; elsewhere the app suggests 112
  and asks people to check their local number (it can be set in Settings).

## 16. References

**Heat index and feels-like**
- US National Weather Service, *Heat index*. <https://www.weather.gov/safety/heat-index>
- NOAA Weather Prediction Center, *The heat index equation* (Rothfusz regression and adjustments).
  <https://www.wpc.ncep.noaa.gov/html/heatindex_equation.shtml>
- Rothfusz, L. P. (1990). *The heat index "equation"*. NWS Southern Region Technical Attachment SR 90-23.
- Open-Meteo, *Weather forecast API* (apparent temperature, wet-bulb temperature). <https://open-meteo.com/en/docs>

**Climate context**
- US National Weather Service, *HeatRisk*. <https://www.wpc.ncep.noaa.gov/heatrisk/>
- Hyndman, R. J., & Fan, Y. (1996). Sample quantiles in statistical packages. *The American
  Statistician*, 50(4), 361–365. <https://doi.org/10.1080/00031305.1996.10473566>
- Hersbach, H., et al. (2020). The ERA5 global reanalysis. *Quarterly Journal of the Royal
  Meteorological Society*, 146, 1999–2049. <https://doi.org/10.1002/qj.3803>
- Open-Meteo, *Historical weather API*. <https://open-meteo.com/en/docs/historical-weather-api>

**Heat stress (WBGT)**
- Stull, R. (2011). Wet-bulb temperature from relative humidity and air temperature. *Journal of
  Applied Meteorology and Climatology*, 50(11), 2267–2269. <https://doi.org/10.1175/JAMC-D-11-0143.1>
- ISO 7243:2017. *Ergonomics of the thermal environment — Assessment of heat stress using the WBGT
  (wet bulb globe temperature) index*. <https://www.iso.org/standard/67188.html>
- Liljegren, J. C., Carhart, R. A., Lawday, P., Tschopp, S., & Sharp, R. (2008). Modeling the wet bulb
  globe temperature using standard meteorological measurements. *Journal of Occupational and
  Environmental Hygiene*, 5(10), 645–655. <https://doi.org/10.1080/15459620802310770>
- Japan Sport Association, heat-illness prevention guidance for sport (WBGT categories), as published
  by Japan's Ministry of the Environment: <https://www.wbgt.env.go.jp/en/wbgt.php>
- Armstrong, L. E., et al. (2007). American College of Sports Medicine position stand: exertional heat
  illness during training and competition. *Medicine & Science in Sports & Exercise*, 39(3), 556–572.
  <https://doi.org/10.1249/MSS.0b013e31802fa199>

**Air quality and UV**
- US EPA AirNow, *AQI basics*. <https://www.airnow.gov/aqi/aqi-basics/>
- Open-Meteo, *Air quality API* (CAMS European and global forecasts, US AQI).
  <https://open-meteo.com/en/docs/air-quality-api>
- World Health Organization, *The ultraviolet (UV) index*.
  <https://www.who.int/news-room/questions-and-answers/item/radiation-the-ultraviolet-(uv)-index>

**Health guidance and facts quoted in the app**
- US CDC, *Heat-related illnesses*. <https://www.cdc.gov/extreme-heat/signs-symptoms/index.html>
- World Health Organization, *Climate change, heat and health*.
  <https://www.who.int/news-room/fact-sheets/detail/climate-change-heat-and-health>
- BC Coroners Service (2022), *Extreme heat and human mortality: a review of heat-related deaths in
  B.C. in summer 2021*.
  <https://www2.gov.bc.ca/assets/gov/birth-adoption-death-marriage-and-divorce/deaths/coroners-service/death-review-panel/extreme_heat_death_review_panel_report.pdf>
- Met Office (2022), *Record high temperatures verified*.
  <https://www.metoffice.gov.uk/about-us/news-and-media/media-centre/weather-and-climate-news/2022/record-high-temperatures-verified>

**Data licence:** Open-Meteo data are licensed [CC BY 4.0](https://open-meteo.com/en/licence) and
contain modified Copernicus Climate Change Service and Atmosphere Monitoring Service information.
