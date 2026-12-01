# Test fixtures

Raw Open-Meteo responses for **Alice Springs, Australia** (-23.70, 133.88). It is hot there in
December, so the fixtures exercise real heat risk. Captured with `node tools/build-replays.mjs --fixtures`.

- **Captured:** 2026-12-01T09:27:54.055Z (UTC)
- **Time zone:** `Australia/Darwin` (UTC+9:30, a half-hour offset and no DST)
- **Forecast hours:** 168, from 2026-11-30T14:30:00.000Z (local midnight, 2026-12-01)
- **Air quality:** 119 of 168 hours have a US AQI. Later hours are `null` (beyond the CAMS horizon).
- **Hottest forecast day:** 2026-12-07, high 40.5 °C

## Recommended pinned "now" for E2E tests

Local mid-afternoon on the first forecast day: **2026-12-01 15:00 Australia/Darwin**

```js
await page.clock.setFixedTime(1796103000000); // 2026-12-01T05:30:00.000Z, hour index 15
```

For a hotter scenario, use 15:00 on the hottest forecast day (2026-12-07):

```js
await page.clock.setFixedTime(1796621400000); // 2026-12-07T05:30:00.000Z, hour index 159
```

Serve the fixtures by routing the API hosts in Playwright, for example
`page.route('https://api.open-meteo.com/**', (r) => r.fulfill({ path: 'tests/fixtures/forecast.json' }))`,
and the same for `air-quality-api` (air.json), `geocoding-api` (geocode.json) and `archive-api` (archive-daily.json).

## Files

| File | Request |
|---|---|
| `forecast.json` | https://api.open-meteo.com/v1/forecast?latitude=-23.70&longitude=133.88&hourly=temperature_2m,relative_humidity_2m,dew_point_2m,apparent_temperature,wet_bulb_temperature_2m,uv_index,wind_speed_10m,shortwave_radiation,cloud_cover,is_day,weather_code&daily=temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,uv_index_max,sunrise,sunset&forecast_days=7&timezone=auto&timeformat=unixtime&wind_speed_unit=ms |
| `air.json` | https://air-quality-api.open-meteo.com/v1/air-quality?latitude=-23.70&longitude=133.88&hourly=us_aqi,us_aqi_pm2_5,us_aqi_pm10,us_aqi_ozone,us_aqi_nitrogen_dioxide,pm2_5,pm10,ozone,nitrogen_dioxide&forecast_days=7&timezone=auto&timeformat=unixtime&wind_speed_unit=ms |
| `geocode.json` | https://geocoding-api.open-meteo.com/v1/search?name=Alice+Springs&count=8&language=en&format=json |
| `archive-daily.json` | https://archive-api.open-meteo.com/v1/archive?latitude=-23.7&longitude=133.9&start_date=2016-01-01&end_date=2025-12-31&daily=temperature_2m_max,temperature_2m_min&timezone=auto&timeformat=unixtime&wind_speed_unit=ms |

The place object used by the tests:

```json
{
  "id": "-23.70,133.88",
  "name": "Alice Springs",
  "admin1": "Northern Territory",
  "country": "Australia",
  "countryCode": "AU",
  "latitude": -23.7,
  "longitude": 133.88,
  "timezone": "Australia/Darwin",
  "source": "search"
}
```

Data: Weather data by Open-Meteo.com (CC BY 4.0). Contains modified Copernicus Climate Change Service and Atmosphere Monitoring Service information.
