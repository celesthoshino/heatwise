/**
 * HeatWise · science.js
 * The physics: heat index, wet-bulb temperature, WBGT heat-stress estimates, AQI and UV categories.
 *
 * Pure functions, °C in and °C out. A function returns null (never NaN, never throws) when a value it
 * needs is missing.
 *
 * References
 *  - NWS heat index: Rothfusz (1990) regression with the NWS low/high-humidity adjustments.
 *    https://www.wpc.ncep.noaa.gov/html/heatindex_equation.shtml · https://www.weather.gov/safety/heat-index
 *  - Stull, R. (2011). Wet-bulb temperature from relative humidity and air temperature.
 *    Journal of Applied Meteorology and Climatology 50, 2267–2269.
 *  - WBGT (wet-bulb globe temperature), outdoor form 0.7·Tnw + 0.2·Tg + 0.1·Ta (ISO 7243). The globe and
 *    natural wet-bulb terms are estimated with a simplified energy balance, so values are estimates.
 *  - US EPA AirNow AQI categories: https://www.airnow.gov/aqi/aqi-basics/
 *  - WHO UV index categories:
 *    https://www.who.int/news-room/questions-and-answers/item/radiation-the-ultraviolet-(uv)-index
 */

/** °C → °F. */
export const cToF = (c) => c * 9 / 5 + 32;

/** °F → °C. */
export const fToC = (f) => (f - 32) * 5 / 9;

/** Below this air temperature (80 °F) the heat index is not used: it equals the air temperature. */
export const HEAT_INDEX_MIN_C = 26.7;

/** Below this much sunshine (W/m²) the "in the sun" WBGT is the same as the shade value. */
const SUN_MIN_SOLAR = 50;

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/* ------------------------------------------------------------------------------------------------
 * Heat index ("feels like" in hot weather)
 * --------------------------------------------------------------------------------------------- */

/**
 * NWS heat index.
 * 1. Steadman's simple formula, 0.5·(T + 61 + 1.2·(T − 68) + 0.094·RH), which is already the average of
 *    T and a humidity-adjusted temperature.
 * 2. If that is 80 °F or more, use the Rothfusz regression instead, with the two NWS adjustments
 *    (very dry air at 80–112 °F, very humid air at 80–87 °F).
 * @param {number} tempC Air temperature in °C.
 * @param {number} rh Relative humidity in % (0–100).
 * @returns {number|null} Heat index in °C. Below 26.7 °C, or with unknown humidity, returns tempC.
 */
export function heatIndexC(tempC, rh) {
  if (!isNum(tempC)) return null;
  if (tempC < HEAT_INDEX_MIN_C || !isNum(rh)) return tempC;
  const T = cToF(tempC);
  const RH = clamp(rh, 0, 100);

  let hi = 0.5 * (T + 61 + (T - 68) * 1.2 + RH * 0.094);
  if (hi >= 80) {
    hi = -42.379 + 2.04901523 * T + 10.14333127 * RH
      - 0.22475541 * T * RH - 0.00683783 * T * T - 0.05481717 * RH * RH
      + 0.00122874 * T * T * RH + 0.00085282 * T * RH * RH - 0.00000199 * T * T * RH * RH;
    if (RH < 13 && T >= 80 && T <= 112) {
      hi -= ((13 - RH) / 4) * Math.sqrt((17 - Math.abs(T - 95)) / 17);
    } else if (RH > 85 && T >= 80 && T <= 87) {
      hi += ((RH - 85) / 10) * ((87 - T) / 5);
    }
  }
  return fToC(hi);
}

/**
 * Wet-bulb temperature from air temperature and humidity (Stull 2011). Accurate to about ±1 °C for
 * 5–99 % humidity and −20…50 °C. Example: (20 °C, 50 %) → 13.7 °C.
 * @param {number} tempC Air temperature in °C.
 * @param {number} rh Relative humidity in %.
 * @returns {number|null} Wet-bulb temperature in °C (never above the air temperature).
 */
export function wetBulbStullC(tempC, rh) {
  if (!isNum(tempC) || !isNum(rh)) return null;
  const T = tempC;
  const RH = clamp(rh, 1, 100); // keeps the fitted formula finite at the extremes
  const tw = T * Math.atan(0.151977 * Math.sqrt(RH + 8.313659))
    + Math.atan(T + RH) - Math.atan(RH - 1.676331)
    + 0.00391838 * RH ** 1.5 * Math.atan(0.023101 * RH)
    - 4.686035;
  return Math.min(tw, T);
}

/**
 * The "feels like" temperature HeatWise shows and judges: the NWS heat index from 26.7 °C (80 °F) up,
 * otherwise Open-Meteo's apparent temperature (which includes wind chill), otherwise the air temperature.
 * @param {{temp:number|null, humidity:number|null, apparent?:number|null}} hour
 * @returns {number|null} °C
 */
export function feelsLikeC({ temp, humidity, apparent } = {}) {
  if (!isNum(temp)) return isNum(apparent) ? apparent : null;
  if (temp >= HEAT_INDEX_MIN_C && isNum(humidity)) return heatIndexC(temp, humidity);
  return isNum(apparent) ? apparent : temp;
}

/* ------------------------------------------------------------------------------------------------
 * WBGT (wet-bulb globe temperature) — heat stress for people working or exercising
 * --------------------------------------------------------------------------------------------- */

/**
 * How much hotter a black globe gets than the air in sunshine (simplified energy balance; METHODOLOGY.md, section 5.1):
 * v = max(1, 0.75 × wind10) m/s · hc = 13.46·v^0.6 · ΔTg = 0.3·solar / (hc + 6.3).
 * Unknown wind counts as calm (the cautious choice).
 */
function globeExcessC(solar, windSpeed) {
  if (!isNum(solar) || solar <= 0) return 0;
  const v = Math.max(1, 0.75 * (isNum(windSpeed) ? windSpeed : 0));
  const hc = 13.46 * v ** 0.6;
  return (0.3 * solar) / (hc + 6.3);
}

/** Wet-bulb temperature from the forecast when available, otherwise Stull's estimate. */
function wetBulbOf({ temp, humidity, wetBulb }) {
  return isNum(wetBulb) ? wetBulb : wetBulbStullC(temp, humidity);
}

/**
 * Estimated black-globe temperature (what a dark ball in the sun would read).
 * @param {{temp:number|null, solar?:number|null, windSpeed?:number|null}} hour solar in W/m², wind in m/s at 10 m.
 * @returns {number|null} °C (equals the air temperature without sunshine).
 */
export function globeTempC({ temp, solar, windSpeed } = {}) {
  if (!isNum(temp)) return null;
  return temp + globeExcessC(solar, windSpeed);
}

/**
 * WBGT in the shade: 0.7·Tw + 0.3·Ta.
 * @param {{temp:number|null, humidity?:number|null, wetBulb?:number|null}} hour
 * @returns {number|null} °C
 */
export function wbgtShadeC({ temp, humidity, wetBulb } = {}) {
  if (!isNum(temp)) return null;
  const tw = wetBulbOf({ temp, humidity, wetBulb });
  return tw == null ? null : 0.7 * tw + 0.3 * temp;
}

/**
 * WBGT in full sun (estimate): Tg = Ta + ΔTg, Tnw = Tw + 0.1·ΔTg, WBGT = 0.7·Tnw + 0.2·Tg + 0.1·Ta.
 * With little or unknown sunshine (solar < 50 W/m² or null) this is the shade value.
 * Always ≥ the shade value (the difference is 0.27·ΔTg).
 * @param {{temp:number|null, humidity?:number|null, wetBulb?:number|null, solar?:number|null, windSpeed?:number|null}} hour
 * @returns {number|null} °C
 */
export function wbgtSunC({ temp, humidity, wetBulb, solar, windSpeed } = {}) {
  const shade = wbgtShadeC({ temp, humidity, wetBulb });
  if (shade == null || !isNum(solar) || solar < SUN_MIN_SOLAR) return shade;
  const tw = wetBulbOf({ temp, humidity, wetBulb });
  const dTg = globeExcessC(solar, windSpeed);
  const tg = temp + dTg;
  const tnw = tw + 0.1 * dTg;
  return 0.7 * tnw + 0.2 * tg + 0.1 * temp;
}

/* ------------------------------------------------------------------------------------------------
 * Air quality and UV categories
 * --------------------------------------------------------------------------------------------- */

/** US AQI categories (EPA AirNow). `max` is inclusive; the last one is open-ended. */
export const AQI_CATEGORIES = Object.freeze([
  Object.freeze({ index: 0, key: 'good', label: 'Good', min: 0, max: 50 }),
  Object.freeze({ index: 1, key: 'moderate', label: 'Moderate', min: 51, max: 100 }),
  Object.freeze({ index: 2, key: 'usg', label: 'Unhealthy for sensitive groups', min: 101, max: 150 }),
  Object.freeze({ index: 3, key: 'unhealthy', label: 'Unhealthy', min: 151, max: 200 }),
  Object.freeze({ index: 4, key: 'very-unhealthy', label: 'Very unhealthy', min: 201, max: 300 }),
  Object.freeze({ index: 5, key: 'hazardous', label: 'Hazardous', min: 301, max: null }),
]);

/** WHO UV index categories. `min` is inclusive. */
export const UV_CATEGORIES = Object.freeze([
  Object.freeze({ index: 0, key: 'low', label: 'Low', min: 0 }),
  Object.freeze({ index: 1, key: 'moderate', label: 'Moderate', min: 3 }),
  Object.freeze({ index: 2, key: 'high', label: 'High', min: 6 }),
  Object.freeze({ index: 3, key: 'very-high', label: 'Very high', min: 8 }),
  Object.freeze({ index: 4, key: 'extreme', label: 'Extreme', min: 11 }),
]);

/**
 * US AQI category. AQI values are whole numbers, so 50.4 counts as 50 (Good).
 * @param {number|null} aqi
 * @returns {{index:number, key:string, label:string}|null} index 0 (Good) … 5 (Hazardous); null for a missing value.
 */
export function aqiCategory(aqi) {
  if (!isNum(aqi)) return null;
  const value = Math.round(aqi);
  const category = AQI_CATEGORIES.find((c) => c.max == null || value <= c.max);
  return { index: category.index, key: category.key, label: category.label };
}

/**
 * WHO UV index category: Low < 3 · Moderate 3–5.9 · High 6–7.9 · Very high 8–10.9 · Extreme ≥ 11.
 * @param {number|null} uv
 * @returns {{index:number, key:string, label:string}|null} index 0…4; null for a missing value.
 */
export function uvCategory(uv) {
  if (!isNum(uv)) return null;
  let category = UV_CATEGORIES[0];
  for (const c of UV_CATEGORIES) if (uv >= c.min) category = c;
  return { index: category.index, key: category.key, label: category.label };
}

/** Plain-language names for the pollutant that drives the AQI. */
export const POLLUTANT_LABELS = Object.freeze({
  pm2_5: 'fine particles (PM2.5)',
  pm10: 'coarse particles (PM10)',
  ozone: 'ozone',
  nitrogen_dioxide: 'nitrogen dioxide',
});
