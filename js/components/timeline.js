/**
 * HeatWise — hour-by-hour risk timeline (the app's signature chart).
 *
 * mountTimeline(container, options) draws a responsive inline-SVG chart:
 *   • one rounded bar per hour, coloured by that hour's risk level (--risk-0 … --risk-4), its height
 *     following the chosen metric (feels-like temperature, US AQI or UV index);
 *   • a smooth line for the same value over a soft glow tinted by the risk colours;
 *   • a "Now" marker, day separators with day names, sparse hour labels, labelled highlight bands
 *     (e.g. the planner's safest windows) and a hatched pattern where data is missing;
 *   • a tooltip card that follows the selected hour (mouse hover, touch tap or drag, keyboard);
 *   • a "Show as table" toggle that swaps the chart for an accessible <table> of the same hours.
 *
 * Keyboard: the chart is one focusable control (role="slider"). ← → move one hour, PageUp/PageDown
 * jump 6 hours (a whole day on long ranges), Home/End go to the first/last hour, Esc hides the card.
 *
 * The module is self-contained (no imports) so it can be tested on its own. Every colour comes from
 * CSS custom properties in css/timeline.css, so it follows the light and dark themes automatically.
 */

const HOUR_MS = 3600000;

/** Risk level names (same order as LEVELS in risk.js). */
const LEVEL_LABELS = ['Low', 'Caution', 'High', 'Very high', 'Extreme'];

/** WHO UV index category names; uvLevel 0..4 maps straight onto them. */
const UV_LABELS = ['Low', 'Moderate', 'High', 'Very high', 'Extreme'];

/** US EPA AQI categories (upper bound of each band). */
const AQI_CATEGORIES = [
  [50, 'Good'],
  [100, 'Moderate'],
  [150, 'Unhealthy for sensitive groups'],
  [200, 'Unhealthy'],
  [300, 'Very unhealthy'],
  [Infinity, 'Hazardous'],
];

/** Per-metric wording used by the legend, table and screen-reader text. */
const METRICS = {
  heat: { name: 'Feels like', levelHeader: 'Risk' },
  air: { name: 'Air quality (US AQI)', levelHeader: 'Air risk' },
  uv: { name: 'UV index', levelHeader: 'UV level' },
};

/**
 * Small shape icons that pair with each risk colour, so a level is never shown by colour alone
 * (0 check-circle, 1 info, 2 triangle, 3 flame, 4 octagon — the same shapes as the app's risk badges).
 * Hand-drawn on a 24×24 grid, stroked with currentColor.
 */
const LEVEL_ICON_PATHS = [
  '<circle cx="12" cy="12" r="9"/><path d="m8.5 12.3 2.4 2.4 4.6-4.9"/>',
  '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.2M12 7.6v.01"/>',
  '<path d="M10.3 4 2.8 17.3A2 2 0 0 0 4.5 20.3h15a2 2 0 0 0 1.7-3L13.7 4a2 2 0 0 0-3.4 0z"/><path d="M12 9.2v4.4M12 16.9v.01"/>',
  '<path d="M12 2.8c.6 3 4.9 5.3 4.9 10.6a4.9 4.9 0 0 1-9.8 0c0-2.3 1-3.8 2.3-4.9.1 2 .9 3.2 2.1 3.6-.5-3.3.1-6.4.5-9.3z"/>',
  '<path d="M8.3 2.8h7.4l5.5 5.5v7.4l-5.5 5.5H8.3l-5.5-5.5V8.3z"/><path d="M12 7.6v5M12 16.4v.01"/>',
];

let instanceCount = 0;

/* ------------------------------------------------------------------------------------------------
 * Tiny helpers
 * --------------------------------------------------------------------------------------------- */

/** Escape a value for safe insertion into HTML/SVG markup. */
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
/** Round SVG coordinates to 2 decimals to keep the markup short. */
const r2 = (n) => Math.round(n * 100) / 100;

/** Shape icon for a risk level as an inline SVG string (decorative). */
function levelIcon(level, size = 14) {
  const path = LEVEL_ICON_PATHS[level] ?? '<circle cx="12" cy="12" r="9"/>';
  return `<svg class="tl__icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${path}</svg>`;
}

/** Short AQI category name, or null. */
function aqiCategory(aqi) {
  if (!isNum(aqi)) return null;
  return AQI_CATEGORIES.find(([max]) => aqi <= max)[1];
}

/** UV index for display: one decimal when needed ('7.9', '8', '0'). */
function formatUv(uv) {
  return isNum(uv) ? String(Math.round(Math.max(0, uv) * 10) / 10) : '–';
}

/* ------------------------------------------------------------------------------------------------
 * Local time (the place's zone, never the device zone)
 * --------------------------------------------------------------------------------------------- */

const zoneFormatters = new Map();

/** Cached Intl formatter for wall-clock parts in `timeZone`, or null when the zone is unknown. */
function zoneFormatter(timeZone) {
  if (!zoneFormatters.has(timeZone)) {
    let formatter = null;
    try {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
      });
    } catch {
      formatter = null;
    }
    zoneFormatters.set(timeZone, formatter);
  }
  return zoneFormatters.get(timeZone);
}

const partsCache = new Map();

/**
 * Local hour (0–23) and date key ('YYYY-MM-DD') of a timestamp in `timeZone`.
 * Falls back to a fixed UTC offset when the zone is unknown.
 */
function localParts(ts, timeZone, offsetSeconds = 0) {
  const key = `${timeZone}|${ts}`;
  const cached = partsCache.get(key);
  if (cached) return cached;
  let out;
  const formatter = zoneFormatter(timeZone);
  if (formatter) {
    const bag = {};
    for (const { type, value } of formatter.formatToParts(ts)) bag[type] = value;
    out = { hour: Number(bag.hour) % 24, dateKey: `${bag.year}-${bag.month}-${bag.day}` };
  } else {
    const shifted = new Date(ts + (isNum(offsetSeconds) ? offsetSeconds : 0) * 1000);
    out = { hour: shifted.getUTCHours(), dateKey: shifted.toISOString().slice(0, 10) };
  }
  if (partsCache.size > 6000) partsCache.clear();
  partsCache.set(key, out);
  return out;
}

/* ------------------------------------------------------------------------------------------------
 * Formatter safety net. Views pass `fmt` from format.js; if it is missing (or a member throws)
 * the chart still renders with plain 24-hour labels instead of crashing.
 * --------------------------------------------------------------------------------------------- */

const FORMAT_METHODS = ['temp', 'time', 'hourShort', 'timeRange', 'weekdayShort', 'dayLabel', 'dateShort', 'dateTime', 'percent'];
const backupFormats = new Map();

function backupFormat(timeZone, imperial) {
  const key = `${timeZone}|${imperial}`;
  if (backupFormats.has(key)) return backupFormats.get(key);
  const zone = zoneFormatter(timeZone) ? timeZone : 'UTC';
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short' });
  const monthDay = new Intl.DateTimeFormat('en-US', { timeZone: zone, month: 'short', day: 'numeric' });
  const hh = (ts) => String(localParts(ts, zone).hour).padStart(2, '0');
  const backup = {
    temp: (c, { unit = true } = {}) => (isNum(c)
      ? `${Math.round(imperial ? c * 1.8 + 32 : c)}${unit ? (imperial ? '°F' : '°C') : '°'}`
      : '–'),
    time: (ts) => `${hh(ts)}:00`,
    hourShort: hh,
    timeRange: (a, b) => `${hh(a)}:00–${hh(b)}:00`,
    weekdayShort: (ts) => weekday.format(ts),
    dayLabel: (ts) => weekday.format(ts),
    dateShort: (ts) => monthDay.format(ts),
    dateTime: (ts) => `${weekday.format(ts)}, ${monthDay.format(ts)} · ${hh(ts)}:00`,
    percent: (x) => (isNum(x) ? `${Math.round(x)}%` : '–'),
  };
  backupFormats.set(key, backup);
  return backup;
}

/** Wrap `fmt` so every member we use always returns a string. */
function safeFormat(fmt, fallbackZone) {
  const timeZone = (typeof fmt?.timeZone === 'string' && fmt.timeZone) || fallbackZone || 'UTC';
  const imperial = fmt?.units === 'imperial';
  const backup = backupFormat(timeZone, imperial);
  const out = { timeZone, imperial, tempUnit: imperial ? '°F' : '°C' };
  for (const name of FORMAT_METHODS) {
    out[name] = (...args) => {
      if (fmt && typeof fmt[name] === 'function') {
        try {
          const text = fmt[name](...args);
          if (typeof text === 'string' && text) return text;
        } catch {
          /* fall through to the backup formatter */
        }
      }
      return backup[name](...args);
    };
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------
 * Geometry helpers
 * --------------------------------------------------------------------------------------------- */

let measureContext = null;
const widthCache = new Map();

/** Rendered text width in px (canvas measureText, with a character-count fallback). */
function textWidth(text, fontPx, weight, family) {
  const key = `${weight}|${fontPx}|${family}|${text}`;
  if (widthCache.has(key)) return widthCache.get(key);
  if (measureContext === null) {
    try {
      measureContext = document.createElement('canvas').getContext('2d') || false;
    } catch {
      measureContext = false;
    }
  }
  let width = String(text).length * fontPx * 0.6;
  if (measureContext) {
    measureContext.font = `${weight} ${fontPx}px ${family}`;
    width = measureContext.measureText(String(text)).width;
  }
  if (widthCache.size > 2000) widthCache.clear();
  widthCache.set(key, width);
  return width;
}

/** "Nice" axis ticks (steps of 1, 2 or 5 × 10ⁿ) inside [lo, hi]. */
function niceTicks(lo, hi, target) {
  if (!(hi > lo) || target < 1) return [];
  const raw = (hi - lo) / target;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / magnitude;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * magnitude;
  const ticks = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-9; t += step) ticks.push(Math.round(t * 1000) / 1000);
  return ticks;
}

/**
 * Smooth path through points that never overshoots between hours (monotone cubic,
 * Fritsch–Carlson tangents) — a hot hour never looks hotter than its data.
 * @param {Array<[number, number]>} pts
 */
function monotonePath(pts) {
  const n = pts.length;
  if (n === 0) return '';
  const p = (pt) => `${r2(pt[0])},${r2(pt[1])}`;
  if (n === 1) return `M${p(pts[0])}`;
  if (n === 2) return `M${p(pts[0])}L${p(pts[1])}`;
  const slopes = [];
  for (let i = 0; i < n - 1; i++) slopes.push((pts[i + 1][1] - pts[i][1]) / (pts[i + 1][0] - pts[i][0]));
  const tangents = [slopes[0]];
  for (let i = 1; i < n - 1; i++) {
    const a = slopes[i - 1];
    const b = slopes[i];
    tangents.push(a * b <= 0 ? 0 : (3 * a * b) / (Math.max(a, b) + 2 * Math.min(a, b)));
  }
  tangents.push(slopes[n - 2]);
  let d = `M${p(pts[0])}`;
  for (let i = 0; i < n - 1; i++) {
    const h = (pts[i + 1][0] - pts[i][0]) / 3;
    d += `C${p([pts[i][0] + h, pts[i][1] + tangents[i] * h])} ${p([pts[i + 1][0] - h, pts[i + 1][1] - tangents[i + 1] * h])} ${p(pts[i + 1])}`;
  }
  return d;
}

/** Bar with rounded top corners and a square foot on the baseline. */
function barPath(x, y, w, h, radius) {
  const r = Math.min(radius, w / 2, h);
  if (r < 0.6) return `M${r2(x)},${r2(y + h)}V${r2(y)}H${r2(x + w)}V${r2(y + h)}Z`;
  return `M${r2(x)},${r2(y + h)}V${r2(y + r)}A${r2(r)},${r2(r)} 0 0 1 ${r2(x + r)},${r2(y)}`
    + `H${r2(x + w - r)}A${r2(r)},${r2(r)} 0 0 1 ${r2(x + w)},${r2(y + r)}V${r2(y + h)}Z`;
}

/** Shorten `text` with an ellipsis until it fits `maxWidth`. */
function fitText(text, maxWidth, fontPx, weight, family) {
  let out = String(text);
  if (textWidth(out, fontPx, weight, family) <= maxWidth) return out;
  while (out.length > 1 && textWidth(`${out}…`, fontPx, weight, family) > maxWidth) out = out.slice(0, -1);
  return out.length > 1 ? `${out.trimEnd()}…` : '';
}

/* ------------------------------------------------------------------------------------------------
 * Data model — everything the chart, tooltip, table and summary need, in display order
 * --------------------------------------------------------------------------------------------- */

/** The metric value of one hour in its native unit (°C for heat), or null. */
function metricRaw(metric, hour, hourRisk) {
  if (metric === 'air') return isNum(hour?.aqi) ? hour.aqi : null;
  if (metric === 'uv') return isNum(hour?.uv) ? Math.max(0, hour.uv) : null;
  if (isNum(hourRisk?.feelsLike)) return hourRisk.feelsLike;
  if (isNum(hour?.apparent)) return hour.apparent;
  return isNum(hour?.temp) ? hour.temp : null;
}

/** The level that colours an hour's bar: overall risk (heat), air risk or UV level; null when unknown. */
function metricLevel(metric, hourRisk) {
  const level = metric === 'air' ? hourRisk?.airLevel : metric === 'uv' ? hourRisk?.uvLevel : hourRisk?.level;
  return isNum(level) ? clamp(Math.round(level), 0, 4) : null;
}

/** Display name for a level of the current metric. */
function levelName(metric, level) {
  if (level == null) return 'No data';
  return metric === 'uv' ? UV_LABELS[level] : LEVEL_LABELS[level];
}

/** Text for the level chip / table cell: 'High risk', 'High air risk', 'Very high UV'. */
function levelPhrase(metric, level) {
  if (level == null) return metric === 'air' ? 'No air-quality data' : metric === 'uv' ? 'No UV data' : 'No risk data';
  if (metric === 'uv') return `${UV_LABELS[level]} UV`;
  return `${LEVEL_LABELS[level]} ${metric === 'air' ? 'air risk' : 'risk'}`;
}

/** Hour index for "now": explicit option, else the risk result's, else none. `false` hides it. */
function resolveNowIndex(options, total) {
  if (options.nowIndex === false) return null;
  const value = isNum(options.nowIndex) ? options.nowIndex : isNum(options.risk?.nowIndex) ? options.risk.nowIndex : null;
  return value == null ? null : clamp(Math.round(value), 0, total - 1);
}

/**
 * Build the view model for the visible window of hours.
 * @returns {object|null} null when there is nothing to draw.
 */
function buildModel(options) {
  const hours = Array.isArray(options.bundle?.hours) ? options.bundle.hours : [];
  const total = hours.length;
  if (!total) return null;
  const metric = METRICS[options.metric] ? options.metric : 'heat';
  const fmt = safeFormat(options.fmt, options.bundle?.timezone);
  const zone = fmt.timeZone;
  const offset = options.bundle?.utcOffsetSeconds;
  const nowAbs = resolveNowIndex(options, total);
  const start = clamp(Math.round(isNum(options.startIndex) ? options.startIndex : nowAbs ?? 0), 0, total - 1);
  const n = clamp(Math.round(isNum(options.count) ? options.count : 24), 1, total - start);
  const toScale = (raw) => (metric === 'heat' && fmt.imperial ? raw * 1.8 + 32 : raw);
  const firstTs = isNum(hours[start]?.ts) ? hours[start].ts : 0;

  const points = [];
  for (let k = 0; k < n; k++) {
    const i = start + k;
    const hour = hours[i] || {};
    const hourRisk = options.risk?.hours?.[i] || null;
    const ts = isNum(hour.ts) ? hour.ts : firstTs + k * HOUR_MS;
    const raw = metricRaw(metric, hour, hourRisk);
    const local = localParts(ts, zone, offset);
    points.push({
      k, i, ts, hour, hourRisk, raw,
      v: raw == null ? null : toScale(raw),
      level: metricLevel(metric, hourRisk),
      localHour: local.hour,
      dateKey: local.dateKey,
    });
  }

  // Calendar days inside the window (k0..k1 inclusive).
  const days = [];
  for (const p of points) {
    const last = days[days.length - 1];
    if (!last || last.dateKey !== p.dateKey) days.push({ k0: p.k, k1: p.k, ts: p.ts, dateKey: p.dateKey });
    else last.k1 = p.k;
  }

  // Highlight bands, clipped to the window.
  const highlights = [];
  for (const h of Array.isArray(options.highlights) ? options.highlights : []) {
    const a = Number(h?.startIndex);
    const b = Number(h?.endIndex ?? h?.startIndex);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    const k0 = Math.round(Math.min(a, b)) - start;
    const k1 = Math.round(Math.max(a, b)) - start;
    if (k1 < 0 || k0 > n - 1) continue;
    highlights.push({ k0: Math.max(0, k0), k1: Math.min(n - 1, k1), label: String(h?.label ?? '').trim() });
  }

  const levels = new Set();
  let hasGap = false;
  for (const p of points) {
    if (p.v == null) hasGap = true;
    else if (p.level != null) levels.add(p.level);
  }

  const nowK = nowAbs != null && nowAbs >= start && nowAbs < start + n ? nowAbs - start : null;
  return {
    metric, fmt, start, n, points, days, highlights, nowAbs, nowK,
    nowTs: nowAbs != null && isNum(hours[nowAbs]?.ts) ? hours[nowAbs].ts : Date.now(),
    levels: [...levels].sort((a, b) => a - b),
    hasGap,
  };
}

/** Format a metric value for people: '41°C' (or '41°' without unit), 'AQI 162' → '162', '7.9'. */
function formatValue(model, raw, { unit = true } = {}) {
  if (raw == null) return '–';
  if (model.metric === 'air') return String(Math.round(raw));
  if (model.metric === 'uv') return formatUv(raw);
  return model.fmt.temp(raw, { unit });
}

/** 'Tue 4–5 pm' — the hour a bar stands for. */
function hourTitle(model, ts) {
  return `${model.fmt.weekdayShort(ts)} ${model.fmt.timeRange(ts, ts + HOUR_MS)}`;
}

/** Highlight labels that cover hour k (e.g. ['Best']). */
function highlightsAt(model, k) {
  return model.highlights.filter((h) => k >= h.k0 && k <= h.k1);
}

/**
 * Plain-language description of one hour (screen readers: aria-valuetext of the slider).
 * e.g. "Today 4–5 pm, now: feels like 41°C, High risk. Temperature 36°C, humidity 40%, AQI 42, UV 7.9."
 */
function describeHour(model, k) {
  const p = model.points[k];
  if (!p) return '';
  const f = model.fmt;
  const when = `${f.dayLabel(p.ts, model.nowTs)} ${f.timeRange(p.ts, p.ts + HOUR_MS)}${k === model.nowK ? ', now' : ''}`;
  const feels = metricRaw('heat', p.hour, p.hourRisk);
  const lead = model.metric === 'air'
    ? (p.raw == null ? 'no air-quality forecast' : `air quality index ${Math.round(p.raw)}, ${aqiCategory(p.raw).toLowerCase()}`)
    : model.metric === 'uv'
      ? (p.raw == null ? 'no UV forecast' : `UV index ${formatUv(p.raw)}`)
      : `feels like ${f.temp(feels)}`;
  const level = levelPhrase(model.metric, p.level);
  const driver = model.metric === 'heat' && p.hourRisk?.driver === 'air' ? ' because of air quality' : '';
  const details = [`temperature ${f.temp(p.hour.temp)}`, `humidity ${f.percent(p.hour.humidity)}`];
  if (model.metric !== 'heat') details.unshift(`feels like ${f.temp(feels)}`);
  if (model.metric !== 'air') details.push(isNum(p.hour.aqi) ? `AQI ${Math.round(p.hour.aqi)}` : 'no AQI data');
  if (model.metric !== 'uv') details.push(isNum(p.hour.uv) ? `UV ${formatUv(p.hour.uv)}` : 'no UV data');
  const marks = highlightsAt(model, k).map((h) => h.label).filter(Boolean);
  const mark = marks.length ? ` Highlighted: ${marks.join(', ')}.` : '';
  const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);
  return `${sentence(when)}: ${lead}, ${level}${driver}. ${sentence(details.join(', '))}.${mark}`;
}

/** When a run of hours happens, in words: 'Today 1–6 pm' or 'Mon, Jun 28 · 10 pm to Tue, Jun 29 · 2 am'. */
function describeSpan(f, tsA, tsB, nowTs) {
  const end = tsB + HOUR_MS;
  const sameDay = localParts(tsA, f.timeZone).dateKey === localParts(end - 1, f.timeZone).dateKey;
  return sameDay
    ? `${f.dayLabel(tsA, nowTs)} ${f.timeRange(tsA, end)}`
    : `${f.dateTime(tsA)} to ${f.dateTime(end)}`;
}

/** Summary sentence for an already-built model (see timelineSummary). */
function summaryFromModel(model) {
  const f = model.fmt;
  const { points, metric } = model;
  const span = `${model.n} ${model.n === 1 ? 'hour' : 'hours'} from ${f.dateTime(points[0].ts)}`;
  const valued = points.filter((p) => p.raw != null);
  if (!valued.length) {
    const what = metric === 'air' ? 'air-quality' : metric === 'uv' ? 'UV' : 'temperature';
    return `${span}: no ${what} forecast for these hours.`;
  }
  const low = valued.reduce((a, b) => (b.raw < a.raw ? b : a));
  const peak = valued.reduce((a, b) => (b.raw > a.raw ? b : a));
  const range = metric === 'air'
    ? `air quality index ${Math.round(low.raw)} to ${Math.round(peak.raw)}`
    : metric === 'uv'
      ? `UV index ${formatUv(low.raw)} to ${formatUv(peak.raw)}`
      : `feels like ${f.temp(low.raw)} to ${f.temp(peak.raw)}`;

  // Highest level and the first run of hours at that level.
  const top = Math.max(-1, ...points.map((p) => (p.level == null ? -1 : p.level)));
  let riskText;
  if (top < 0) {
    riskText = 'risk level unknown';
  } else if (top === 0) {
    riskText = metric === 'uv' ? 'UV low throughout' : 'low risk throughout';
  } else {
    const first = points.findIndex((p) => p.level === top);
    let last = first;
    while (last + 1 < points.length && points[last + 1].level === top) last++;
    const name = metric === 'uv' ? `UV ${UV_LABELS[top]}` : `${metric === 'air' ? 'air risk' : 'risk'} ${LEVEL_LABELS[top]}`;
    riskText = `highest ${name} (${describeSpan(f, points[first].ts, points[last].ts, model.nowTs)})`;
  }
  const peakValue = metric === 'air' ? `AQI ${Math.round(peak.raw)}` : metric === 'uv' ? `UV ${formatUv(peak.raw)}` : f.temp(peak.raw);
  const peakWhen = model.days.length > 1
    ? `(${f.dayLabel(peak.ts, model.nowTs)} ${f.time(peak.ts)})`
    : `around ${f.time(peak.ts)}`;
  return `${span}: ${range}; ${riskText}, peaking at ${peakValue} ${peakWhen}.`;
}

/**
 * One-sentence plain-text summary of a stretch of hours, used as the chart's accessible name.
 * e.g. "24 hours from Mon, Jun 28 · 6 am: feels like 21°C to 47°C; highest risk Extreme (Today 12–9 pm),
 * peaking at 47°C (Today 5 pm)."
 *
 * @param {object} bundle ForecastBundle
 * @param {object} risk RiskResult (may be null)
 * @param {number} startIndex first hour index
 * @param {number} count number of hours
 * @param {object} fmt formatter from makeFormatter()
 * @param {'heat'|'air'|'uv'} [metric='heat'] optional extra: summarise air quality or UV instead
 * @returns {string}
 */
export function timelineSummary(bundle, risk, startIndex, count, fmt, metric = 'heat') {
  try {
    const model = buildModel({ bundle, risk, fmt, startIndex, count, metric });
    return model ? summaryFromModel(model) : 'No hourly forecast is available yet.';
  } catch {
    return 'Hour-by-hour risk timeline.';
  }
}

/* ------------------------------------------------------------------------------------------------
 * Layout — pixel geometry for one width. The SVG viewBox always equals its rendered size, so text
 * and hairlines stay crisp at every width (we redraw on resize instead of stretching).
 * --------------------------------------------------------------------------------------------- */

function computeLayout(model, width, height, compact, font) {
  const W = Math.max(240, Math.round(width));
  const H = Math.max(120, Math.round(height));
  const fs = font.size;
  const topBand = Math.round(fs * 2.1); // day names, the Now pill and window labels
  const axisBand = Math.round(fs * 2); // hour labels
  const plotTop = topBand + 6;
  const base = H - axisBand;
  const peakRoom = Math.round(fs * 1.9); // headroom above the highest point for its value label
  const plotH = Math.max(24, base - plotTop - peakRoom);

  // Vertical scale in display units. Temperatures get a floor below the coolest hour (a zero
  // baseline means nothing for °C/°F); AQI and UV start at zero.
  const values = model.points.filter((p) => p.v != null).map((p) => p.v);
  let lo = 0;
  let top = 1;
  if (values.length) {
    let dmin = Math.min(...values);
    let dmax = Math.max(...values);
    if (model.metric === 'heat') {
      const minSpan = model.fmt.imperial ? 14 : 8; // flat days should look flat
      if (dmax - dmin < minSpan) {
        const pad = (minSpan - (dmax - dmin)) / 2;
        dmin -= pad;
        dmax += pad;
      }
      lo = dmin - (dmax - dmin) * 0.45;
      top = dmax;
    } else {
      top = Math.max(dmax, model.metric === 'air' ? 60 : 4);
    }
  }
  const y = (v) => base - ((v - lo) / (top - lo)) * plotH;
  const valueAtPlotTop = lo + ((top - lo) * (base - plotTop)) / plotH;
  const ticks = niceTicks(lo, valueAtPlotTop, compact ? 2 : 3).filter((t) => y(t) < base - 6 && y(t) >= plotTop);
  const tickText = (t) => (model.metric === 'heat' ? `${t}°` : String(t));
  const gutter = ticks.length
    ? Math.ceil(Math.max(...ticks.map((t) => textWidth(tickText(t), fs, 400, font.family)))) + 10
    : 6;

  const x0 = gutter;
  const x1 = W - 4;
  const slot = (x1 - x0) / model.n;
  // Slim bars with air between them so the glow shows through; the bar's share of its slot grows
  // as slots shrink, and dense ranges (a week on a phone) become one continuous strip.
  const share = 1 - 0.44 * clamp((slot - 2) / 10, 0, 1);
  let barW = Math.min(slot * share, compact ? 14 : 16);
  if (slot >= 4) barW = Math.min(barW, slot - 1);
  barW = Math.max(0.75, barW);
  return {
    W, H, fs, topBand, axisBand, plotTop, base, plotH, lo, top, y, ticks, tickText,
    x0, x1, slot, barW, cx: (k) => x0 + (k + 0.5) * slot,
  };
}

/** Hour-label step: every 3 h (6 h when compact or narrow), wider when labels would collide. */
function hourLabelStep(model, L, compact, font) {
  const sample = model.fmt.hourShort(model.points[0].ts);
  // Keep labels sparse: at least ~2.5 label-widths apart.
  const labelW = Math.max(textWidth('12p', L.fs, 400, font.family), textWidth(sample, L.fs, 400, font.family)) + 24;
  const minStep = compact || L.W < 480 ? 6 : 3;
  for (const step of [3, 6, 12]) if (step >= minStep && step * L.slot >= labelW) return step;
  return 24; // a week on a phone: label noon only, the day names carry the rest
}

/** Contiguous runs of hours that have a value: [[k, k, …], …]. */
function valueRuns(model) {
  const runs = [];
  let run = null;
  for (const p of model.points) {
    if (p.v == null) {
      run = null;
    } else {
      if (!run) runs.push((run = []));
      run.push(p.k);
    }
  }
  return runs;
}

/** Horizontal gradient stops that tint the glow under the line with each hour's risk colour. */
function glowStops(model, L) {
  const span = L.x1 - L.x0;
  const stops = [];
  let prev;
  model.points.forEach((p, k) => {
    if (p.v == null) return;
    const level = p.level ?? 'none';
    const next = model.points[k + 1];
    const changes = level !== prev || !next || next.v == null || (next.level ?? 'none') !== level;
    if (changes) stops.push(`<stop offset="${r2((L.cx(k) - L.x0) / span)}" class="tl__stop tl__stop--${level}"/>`);
    prev = level;
  });
  return stops.join('') || '<stop offset="0" class="tl__stop tl__stop--none"/>';
}

/** The highest hour(s) to label: one per day on multi-day ranges with room, else one overall. */
function peakHours(model, L) {
  // A UV or AQI "peak" of 0 (a night-only window) is not worth a label.
  const labelled = (p) => p.v != null && (model.metric === 'heat' || p.v > 0);
  const upcoming = (p) => labelled(p) && (model.nowK == null || p.k >= model.nowK);
  const best = (list) => list.reduce((a, b) => (b.v > a.v ? b : a), list[0]);
  // Heat and UV follow a daily cycle, so each day's peak is worth a label; air quality does not.
  const perDay = model.metric !== 'air' && model.days.length > 1
    && model.days.every((d) => (d.k1 - d.k0 + 1) * L.slot >= 44 || d.k1 - d.k0 < 5);
  if (perDay) {
    return model.days
      .filter((d) => d.k1 - d.k0 >= 5)
      .map((d) => model.points.slice(d.k0, d.k1 + 1).filter(upcoming))
      .filter((list) => list.length)
      .map(best);
  }
  const list = model.points.filter(upcoming);
  const pool = list.length ? list : model.points.filter(labelled);
  return pool.length ? [best(pool)] : [];
}

/**
 * Find a free spot for a label pill of width `w` centred near `centre`: each row in turn, first
 * centred, then slid just past whatever is in the way (but never far from its frame).
 * @returns {{x:number, y:number}|null}
 */
function placeLabel(w, centre, rows, collides, L, pillH) {
  const slack = w * 0.9 + 12;
  for (const y of rows) {
    const centred = clamp(centre - w / 2, 1, L.W - 1 - w);
    const blocker = collides({ x0: centred, x1: centred + w, y0: y, y1: y + pillH });
    if (!blocker) return { x: centred, y };
    for (const x of [blocker.x1 + 5, blocker.x0 - 5 - w]) {
      const inBounds = x >= 1 && x + w <= L.W - 1 && Math.abs(x + w / 2 - centre) <= slack;
      if (inBounds && !collides({ x0: x, x1: x + w, y0: y, y1: y + pillH })) return { x, y };
    }
  }
  return null;
}

/**
 * Build the SVG children for the current model and layout.
 * Paint order: grid → day lines → no-data hatching → glow → bars → baseline → highlight frames →
 * line → Now line → top-row labels → peak labels → hour labels → selection overlay.
 */
function chartMarkup(model, L, ui) {
  const { id, font, selK, compact } = ui;
  const f = model.fmt;
  const fs = L.fs;
  const family = font.family;
  const out = [];
  const nowX = model.nowK != null ? L.cx(model.nowK) : null;
  const hasPast = nowX != null && model.nowK > 0;
  const runs = valueRuns(model);

  // Definitions: hatch pattern, glow gradient + fade mask, past/future clips.
  out.push('<defs>');
  out.push(`<pattern id="${id}-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">`
    + '<rect class="tl__hatch-bg" width="6" height="6"/><path class="tl__hatch-line" d="M1.5 0V6"/></pattern>');
  out.push(`<linearGradient id="${id}-glow" gradientUnits="userSpaceOnUse" x1="${r2(L.x0)}" y1="0" x2="${r2(L.x1)}" y2="0">${glowStops(model, L)}</linearGradient>`);
  out.push(`<linearGradient id="${id}-fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-opacity="1"/><stop offset="1" stop-opacity="0.1"/></linearGradient>`);
  out.push(`<mask id="${id}-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="${L.W}" height="${L.H}" style="mask-type:alpha">`
    + `<rect x="0" y="${L.plotTop}" width="${L.W}" height="${L.base - L.plotTop}" fill="url(#${id}-fade)"/></mask>`);
  if (hasPast) {
    out.push(`<clipPath id="${id}-past"><rect x="0" y="0" width="${r2(nowX)}" height="${L.H}"/></clipPath>`);
    out.push(`<clipPath id="${id}-future"><rect x="${r2(nowX)}" y="0" width="${r2(L.W - nowX)}" height="${L.H}"/></clipPath>`);
  }
  out.push('</defs>');

  // Horizontal gridlines with value labels in the left gutter.
  for (const t of L.ticks) {
    const yy = Math.round(L.y(t)) + 0.5;
    out.push(`<line class="tl__grid" x1="${r2(L.x0)}" x2="${r2(L.x1)}" y1="${yy}" y2="${yy}"/>`);
    out.push(`<text class="tl__tick" x="${r2(L.x0 - 7)}" y="${yy}" dy="0.34em">${esc(L.tickText(t))}</text>`);
  }

  // Day separators (behind the bars).
  for (const d of model.days.slice(1)) {
    const x = Math.round(L.x0 + d.k0 * L.slot) + 0.5;
    out.push(`<line class="tl__day-line" x1="${x}" x2="${x}" y1="1" y2="${L.base}"/>`);
  }

  // Missing data: hatched blocks, labelled when wide enough.
  let gapStart = null;
  model.points.forEach((p, k) => {
    if (p.v == null && gapStart == null) gapStart = k;
    const ends = gapStart != null && (k === model.n - 1 || model.points[k + 1].v != null);
    if (!ends) return;
    const inset = L.slot >= 6 ? Math.min(2, (L.slot - L.barW) / 2) : 0;
    const xa = L.x0 + gapStart * L.slot + inset;
    const w = Math.max(1, (k - gapStart + 1) * L.slot - inset * 2);
    out.push(`<rect class="tl__gap" x="${r2(xa)}" y="${L.plotTop}" width="${r2(w)}" height="${L.base - L.plotTop}" rx="${Math.min(5, w / 2)}" fill="url(#${id}-hatch)"/>`);
    const label = 'No data';
    const lw = textWidth(label, fs, 600, family) + 14;
    if (w >= lw + 6) {
      const cx = xa + w / 2;
      const cy = L.plotTop + (L.base - L.plotTop) / 2;
      out.push(`<rect class="tl__gap-pill" x="${r2(cx - lw / 2)}" y="${r2(cy - fs * 0.85)}" width="${r2(lw)}" height="${r2(fs * 1.7)}" rx="${r2(fs * 0.85)}"/>`);
      out.push(`<text class="tl__gap-text" x="${r2(cx)}" y="${r2(cy)}" dy="0.34em">${label}</text>`);
    }
    gapStart = null;
  });

  // Line points (extended half an hour flat at both ends so the line spans its bars).
  const segments = runs.map((run) => {
    const pts = run.map((k) => [L.cx(k), L.y(model.points[k].v)]);
    if (pts.length > 1) {
      pts.unshift([pts[0][0] - L.slot / 2, pts[0][1]]);
      pts.push([pts[pts.length - 1][0] + L.slot / 2, pts[pts.length - 1][1]]);
    }
    return pts;
  });

  // Soft glow under the line, tinted by the risk colours and fading towards the baseline.
  const areas = segments.filter((pts) => pts.length > 1).map((pts) => {
    const first = pts[0];
    const last = pts[pts.length - 1];
    return `<path d="${monotonePath(pts)}L${r2(last[0])},${L.base}L${r2(first[0])},${L.base}Z"/>`;
  });
  if (areas.length) out.push(`<g class="tl__glow" fill="url(#${id}-glow)" mask="url(#${id}-mask)">${areas.join('')}</g>`);

  // Bars: one per hour, coloured by level, height = value, tucked just under the line.
  const lift = L.slot >= 6 ? 3.5 : 1.5;
  const radius = Math.min(5, L.barW / 2);
  out.push('<g class="tl__bars">');
  for (const p of model.points) {
    if (p.v == null) continue;
    const topY = Math.min(L.base - 2, L.y(p.v) + lift);
    const cls = ['tl__bar', `tl__bar--${p.level ?? 'none'}`];
    if (model.nowK != null && p.k < model.nowK) cls.push('is-past');
    if (p.k === selK) cls.push('is-sel');
    out.push(`<path class="${cls.join(' ')}" data-k="${p.k}" d="${barPath(L.cx(p.k) - L.barW / 2, topY, L.barW, L.base - topY, radius)}"/>`);
  }
  out.push('</g>');
  out.push(`<line class="tl__baseline" x1="${r2(L.x0)}" x2="${r2(L.x1)}" y1="${L.base + 0.5}" y2="${L.base + 0.5}"/>`);

  // Highlight bands (e.g. the planner's windows): a tinted, outlined frame over their hours.
  for (const h of model.highlights) {
    const xa = L.x0 + h.k0 * L.slot + 0.75;
    const w = Math.max(2, (h.k1 - h.k0 + 1) * L.slot - 1.5);
    const yTop = L.topBand + 3;
    out.push(`<rect class="tl__hl-band" x="${r2(xa)}" y="${yTop}" width="${r2(w)}" height="${r2(L.base - yTop)}" rx="${r2(Math.min(6, w / 2))}"/>`);
  }

  // The value line (past hours drawn quieter).
  const lineD = segments.filter((pts) => pts.length > 1).map(monotonePath).join('');
  if (lineD) {
    if (hasPast) {
      out.push(`<path class="tl__line tl__line--past" clip-path="url(#${id}-past)" d="${lineD}"/>`);
      out.push(`<path class="tl__line" clip-path="url(#${id}-future)" d="${lineD}"/>`);
    } else {
      out.push(`<path class="tl__line" d="${lineD}"/>`);
    }
  }
  for (const pts of segments.filter((s) => s.length === 1)) {
    out.push(`<circle class="tl__point" cx="${r2(pts[0][0])}" cy="${r2(pts[0][1])}" r="2.5"/>`);
  }

  // Labels that must not overlap share one list of occupied boxes.
  const boxes = [];
  const collides = (b) => boxes.find((o) => b.x0 < o.x1 + 4 && o.x0 < b.x1 + 4 && b.y0 < o.y1 && o.y0 < b.y1);
  const pillH = Math.round(fs + 8);
  const row0 = 1;
  const row1 = L.topBand + 5;
  const pill = (cls, x, rowY, w, text, weight) => {
    boxes.push({ x0: x, x1: x + w, y0: rowY, y1: rowY + pillH });
    return `<g class="${cls}"><rect x="${r2(x)}" y="${rowY}" width="${r2(w)}" height="${pillH}" rx="${pillH / 2}"/>`
      + `<text x="${r2(x + w / 2)}" y="${r2(rowY + pillH / 2)}" dy="0.35em" font-weight="${weight}">${esc(text)}</text></g>`;
  };

  // "Now" marker: a line through the current hour, with a pill on the top row.
  if (nowX != null) {
    const w = textWidth('Now', fs, 700, family) + 14;
    const x = clamp(nowX - w / 2, 1, L.W - 1 - w);
    out.push(`<line class="tl__now-line" x1="${r2(nowX)}" x2="${r2(nowX)}" y1="${row0 + pillH}" y2="${L.base}"/>`);
    out.push(pill('tl__now', x, row0, w, 'Now', 700));
  }

  // Day names after each separator. One style per chart: friendly names ("Today", "Tomorrow",
  // "Wednesday") when every full day has room for them, else short weekdays ("Wed") throughout.
  const showDays = !(compact && model.days.length === 1);
  const dayWidth = (d) => (d.k1 - d.k0 + 1) * L.slot - 8;
  const longNames = model.days.every((d) => d.k1 - d.k0 < 11
    || textWidth(f.dayLabel(d.ts, model.nowTs), fs, 600, family) + 12 <= dayWidth(d));
  for (const d of showDays ? model.days : []) {
    const segStart = L.x0 + d.k0 * L.slot + (d.k0 === 0 ? 1 : 6);
    const segEnd = L.x0 + (d.k1 + 1) * L.slot - 2;
    // With friendly names, the day holding "Now" never falls back to a short weekday: "Tue" next to
    // "Tomorrow" would mix styles, and the Now pill already marks that day.
    const holdsNow = model.nowK != null && model.nowK >= d.k0 && model.nowK <= d.k1;
    const names = longNames
      ? [f.dayLabel(d.ts, model.nowTs), ...(holdsNow ? [] : [f.weekdayShort(d.ts)])]
      : [f.weekdayShort(d.ts)];
    for (const text of names) {
      const w = textWidth(text, fs, 600, family);
      let x = segStart;
      let box = { x0: x, x1: x + w, y0: row0, y1: row0 + pillH };
      const blocker = collides(box);
      if (blocker) {
        x = blocker.x1 + 7; // slide past the Now pill
        box = { x0: x, x1: x + w, y0: row0, y1: row0 + pillH };
      }
      if (x + w <= segEnd && !collides(box)) {
        boxes.push(box);
        out.push(`<text class="tl__day" x="${r2(x)}" y="${r2(row0 + pillH / 2)}" dy="0.35em">${esc(text)}</text>`);
        break;
      }
    }
  }

  // Highlight labels: centred over their frame on the top row, else just below it.
  for (const h of model.highlights) {
    if (!h.label) continue;
    const text = fitText(h.label, Math.min(180, L.x1 - L.x0 - 16), fs, 600, family);
    if (!text) continue;
    const w = textWidth(text, fs, 600, family) + 16;
    const centre = L.x0 + ((h.k0 + h.k1 + 1) / 2) * L.slot;
    const spot = placeLabel(w, centre, [row0, row1], collides, L, pillH);
    if (spot) out.push(pill('tl__hl-label', spot.x, spot.y, w, text, 600));
  }

  // Peak value labels with a dot on the line.
  for (const p of peakHours(model, L)) {
    const text = formatValue(model, p.raw, { unit: false });
    const w = textWidth(text, fs * 1.08, 700, family);
    const px = L.cx(p.k);
    const py = L.y(p.v);
    const tx = clamp(px, L.x0 + w / 2, L.x1 - w / 2);
    const box = { x0: tx - w / 2, x1: tx + w / 2, y0: py - 9 - fs, y1: py - 5 };
    if (collides(box)) continue;
    boxes.push(box);
    out.push(`<circle class="tl__peak-dot" cx="${r2(px)}" cy="${r2(py)}" r="3.5"/>`);
    out.push(`<text class="tl__peak" x="${r2(tx)}" y="${r2(py - 9)}">${esc(text)}</text>`);
  }

  // Hour labels along the bottom.
  const step = hourLabelStep(model, L, compact, font);
  let lastRight = -Infinity;
  for (const p of model.points) {
    const wanted = step === 24 ? p.localHour === 12 : p.localHour % step === 0;
    if (!wanted) continue;
    const text = f.hourShort(p.ts);
    const w = textWidth(text, fs, 400, family);
    const x = clamp(L.cx(p.k), L.x0 + w / 2, L.x1 - w / 2);
    if (x - w / 2 < lastRight + 6) continue;
    lastRight = x + w / 2;
    out.push(`<text class="tl__hour${p.k === model.nowK ? ' is-now' : ''}" x="${r2(x)}" y="${L.H - 6}">${esc(text)}</text>`);
  }

  // Selection overlay (positioned by syncSelection without re-rendering).
  out.push(`<g class="tl__sel"><line class="tl__cross" x1="0" x2="0" y1="${L.plotTop - 2}" y2="${L.base}"/><circle class="tl__dot" cx="0" cy="0" r="5"/></g>`);
  return out.join('');
}

/* ------------------------------------------------------------------------------------------------
 * Tooltip card, table view and legend (HTML strings; every dynamic value is escaped)
 * --------------------------------------------------------------------------------------------- */

/** Level chip: shape icon + words on the level's soft colour. */
function levelChip(metric, level) {
  return `<span class="tl__lvl tl__lvl--${level ?? 'none'}">${level != null ? levelIcon(level) : ''}<span>${esc(levelPhrase(metric, level))}</span></span>`;
}

/** Table cell: the level's shape icon (in its ink colour) + its name; quieter than a chip per row. */
function levelCell(metric, level) {
  if (level == null) return '<span class="tl__lvl-cell">No data</span>';
  return `<span class="tl__lvl-cell tl__lvl-cell--${level}">${levelIcon(level)}<span>${esc(levelName(metric, level))}</span></span>`;
}

function tipMarkup(model, k) {
  const p = model.points[k];
  const f = model.fmt;
  const h = p.hour;
  const feels = metricRaw('heat', h, p.hourRisk);
  let value = f.temp(feels);
  let caption = 'feels like';
  if (model.metric === 'air') {
    value = p.raw == null ? '–' : String(Math.round(p.raw));
    caption = p.raw == null ? 'no air-quality data' : `US AQI · ${aqiCategory(p.raw)}`;
  } else if (model.metric === 'uv') {
    value = formatUv(p.raw);
    caption = p.raw == null ? 'no UV data' : 'UV index';
  }
  const stats = [];
  if (model.metric !== 'heat') stats.push(['Feels like', f.temp(feels)]);
  stats.push(['Temp', f.temp(h.temp)], ['Humidity', f.percent(h.humidity)]);
  if (model.metric !== 'air') stats.push(['AQI', isNum(h.aqi) ? String(Math.round(h.aqi)) : '–']);
  if (model.metric !== 'uv') stats.push(['UV', formatUv(h.uv)]);
  const marks = highlightsAt(model, k).map((x) => x.label).filter(Boolean);
  const driverNote = model.metric === 'heat' && p.hourRisk?.driver === 'air' && p.level > 0
    ? '<p class="tl__tip-note">Raised by air quality</p>' : '';
  return `<div class="tl__tip-head"><span class="tl__tip-time">${esc(hourTitle(model, p.ts))}</span>`
    + `${k === model.nowK ? '<span class="tl__tip-now">Now</span>' : ''}</div>`
    + `<div class="tl__tip-main"><span class="tl__tip-value">${esc(value)}</span><span class="tl__tip-caption">${esc(caption)}</span></div>`
    + levelChip(model.metric, p.level) + driverNote
    + (marks.length ? `<p class="tl__tip-mark">${esc(marks.join(' · '))}</p>` : '')
    + `<dl class="tl__tip-stats">${stats.map(([label, text]) => `<div><dt>${esc(label)}</dt><dd>${esc(text)}</dd></div>`).join('')}</dl>`;
}

function tableMarkup(model, caption) {
  const f = model.fmt;
  const withMarks = model.highlights.some((h) => h.label);
  // Value columns; the one the chart is showing moves up next to the level.
  const columns = [
    { key: 'heat', head: 'Feels like', cell: (p) => f.temp(metricRaw('heat', p.hour, p.hourRisk)) },
    { key: 'temp', head: 'Temp', cell: (p) => f.temp(p.hour.temp) },
    { key: 'humidity', head: 'Humidity', cell: (p) => f.percent(p.hour.humidity) },
    { key: 'air', head: 'AQI', cell: (p) => (isNum(p.hour.aqi) ? String(Math.round(p.hour.aqi)) : '–') },
    { key: 'uv', head: 'UV', cell: (p) => formatUv(p.hour.uv) },
  ];
  columns.sort((a, b) => (b.key === model.metric) - (a.key === model.metric));
  const head = '<th scope="col">Time</th>'
    + `<th scope="col">${esc(METRICS[model.metric].levelHeader)}</th>`
    + columns.map((c) => `<th scope="col" class="tl__num">${esc(c.head)}</th>`).join('')
    + (withMarks ? '<th scope="col">Window</th>' : '');
  const span = columns.length + (withMarks ? 3 : 2);
  const groups = model.days.map((d) => {
    const rows = [];
    for (let k = d.k0; k <= d.k1; k++) {
      const p = model.points[k];
      const isNow = k === model.nowK;
      const marks = highlightsAt(model, k).map((x) => x.label).filter(Boolean).join(', ');
      const cls = [isNow ? 'is-now' : '', marks ? 'is-marked' : ''].filter(Boolean).join(' ');
      rows.push(`<tr${cls ? ` class="${cls}"` : ''}${isNow ? ' aria-current="time"' : ''}>`
        + `<th scope="row">${esc(f.time(p.ts))}${isNow ? ' <span class="tl__tag">Now</span>' : ''}</th>`
        + `<td>${levelCell(model.metric, p.level)}</td>`
        + columns.map((c) => `<td class="tl__num">${esc(c.cell(p))}</td>`).join('')
        + (withMarks ? `<td>${esc(marks)}</td>` : '')
        + '</tr>');
    }
    const title = `${f.dayLabel(d.ts, model.nowTs)} · ${f.dateShort(d.ts)}`;
    return `<tbody><tr class="tl__day-row"><th scope="rowgroup" colspan="${span}"><span>${esc(title)}</span></th></tr>${rows.join('')}</tbody>`;
  });
  return `<table class="tl__table"><caption class="tl__sr">${esc(caption)}</caption><thead><tr>${head}</tr></thead>${groups.join('')}</table>`;
}

function legendMarkup(model) {
  const unit = model.metric === 'heat' ? ` (${model.fmt.tempUnit})` : '';
  const items = [`<li class="tl__key tl__key--line">${esc(METRICS[model.metric].name + unit)}</li>`];
  for (const level of model.levels) {
    items.push(`<li class="tl__key"><span class="tl__swatch tl__swatch--${level}"></span>${esc(levelName(model.metric, level))}</li>`);
  }
  if (model.hasGap) items.push('<li class="tl__key"><span class="tl__swatch tl__swatch--gap"></span>No data</li>');
  return items.join('');
}

const TABLE_ICON = '<svg class="tl__icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M3.5 9.5h17M3.5 14.5h17M9.5 9.5v10"/></svg>';
const CHART_ICON = '<svg class="tl__icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 20h16M7 16v-4M12 16V7M17 16v-7"/></svg>';

/* ------------------------------------------------------------------------------------------------
 * Public API
 * --------------------------------------------------------------------------------------------- */

function normalizeOptions(o = {}) {
  return {
    bundle: o.bundle ?? null,
    risk: o.risk ?? null,
    fmt: o.fmt ?? null,
    startIndex: o.startIndex,
    count: isNum(o.count) ? o.count : 24,
    nowIndex: o.nowIndex ?? null,
    metric: METRICS[o.metric] ? o.metric : 'heat',
    highlights: Array.isArray(o.highlights) ? o.highlights : [],
    height: isNum(o.height) && o.height > 0 ? o.height : 180,
    onSelect: typeof o.onSelect === 'function' ? o.onSelect : null,
    showTableToggle: o.showTableToggle !== false,
    compact: Boolean(o.compact),
  };
}

/**
 * Mount an hour-by-hour risk timeline into `container` (its previous content is replaced).
 *
 * @param {HTMLElement} container
 * @param {object} options
 * @param {object} options.bundle ForecastBundle (hours drive the chart)
 * @param {object} options.risk RiskResult from computeRisk (levels, feels-like)
 * @param {object} options.fmt formatter from makeFormatter (units, clock and the place's time zone)
 * @param {number} [options.startIndex] first hour index (default: nowIndex, else 0)
 * @param {number} [options.count=24] number of hours (12–168 look best)
 * @param {number|null|false} [options.nowIndex=null] hour index of "now" (null → risk.nowIndex; false → no marker)
 * @param {'heat'|'air'|'uv'} [options.metric='heat'] what bar height shows: feels-like, US AQI or UV index
 * @param {Array<{startIndex:number, endIndex:number, label?:string}>} [options.highlights=[]] bands (inclusive hour indexes)
 * @param {number} [options.height=180] chart height in px (including the label rows)
 * @param {(index:number) => void} [options.onSelect] called with the hour index the user picks (click, tap, keys)
 * @param {boolean} [options.showTableToggle=true] show the "Show as table" button
 * @param {boolean} [options.compact=false] fewer labels, no legend (e.g. inside a week row)
 * @param {AbortSignal} [options.signal] optional: destroy the chart when this signal aborts (e.g. ctx.signal)
 * @returns {{ update(partialOptions: object): void, destroy(): void }}
 */
export function mountTimeline(container, options = {}) {
  if (!container || typeof container.appendChild !== 'function') return { update() {}, destroy() {} };

  const id = `tl${++instanceCount}`;
  const ui = {
    opts: normalizeOptions(options),
    model: null, layout: null, font: null, bars: [], cross: null, dot: null,
    sel: null, committed: null, hovering: false, touching: false,
    table: false, width: 0, revealed: false, frame: 0,
  };
  const controller = new AbortController();
  const { signal } = controller;

  const root = document.createElement('div');
  root.className = 'tl';
  root.innerHTML = `<div class="tl__chart">
      <div class="tl__plot" tabindex="0" role="slider" aria-orientation="horizontal" aria-describedby="${id}-hint">
        <svg class="tl__svg" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"></svg>
        <div class="tl__tip" aria-hidden="true" hidden></div>
      </div>
      <p class="tl__sr" id="${id}-hint">Use the left and right arrow keys to move between hours.</p>
    </div>
    <div class="tl__table-wrap" id="${id}-table" role="region" tabindex="0" hidden></div>
    <p class="tl__empty" hidden>No hourly forecast to show yet.</p>
    <div class="tl__foot">
      <ul class="tl__legend" aria-hidden="true"></ul>
      <button type="button" class="tl__toggle" aria-controls="${id}-table"></button>
    </div>`;
  const els = {
    chart: root.querySelector('.tl__chart'),
    plot: root.querySelector('.tl__plot'),
    svg: root.querySelector('.tl__svg'),
    tip: root.querySelector('.tl__tip'),
    tableWrap: root.querySelector('.tl__table-wrap'),
    empty: root.querySelector('.tl__empty'),
    foot: root.querySelector('.tl__foot'),
    legend: root.querySelector('.tl__legend'),
    toggle: root.querySelector('.tl__toggle'),
  };
  container.replaceChildren(root);

  const defaultK = (m) => m.nowK ?? 0;
  const measureWidth = () => root.clientWidth || container.clientWidth || 640;

  function readFont() {
    const style = getComputedStyle(els.svg);
    return { size: parseFloat(style.fontSize) || 11, family: style.fontFamily || 'system-ui, sans-serif' };
  }

  /** Full render: model → chart or table → footer → accessibility attributes → selection. */
  function render() {
    ui.model = buildModel(ui.opts);
    const m = ui.model;
    root.classList.toggle('tl--compact', ui.opts.compact);
    root.classList.toggle('tl--narrow', measureWidth() < 480);
    root.dataset.metric = ui.opts.metric;
    els.empty.hidden = Boolean(m);
    if (!m) {
      ui.sel = null;
      els.chart.hidden = true;
      els.tableWrap.hidden = true;
      els.foot.hidden = true;
      return;
    }
    const inWindow = (abs) => abs != null && abs >= m.start && abs < m.start + m.n;
    if (!inWindow(ui.sel)) ui.sel = null;
    if (!inWindow(ui.committed)) ui.committed = null;
    els.chart.hidden = ui.table;
    els.tableWrap.hidden = !ui.table;
    if (ui.table) {
      els.tableWrap.innerHTML = tableMarkup(m, summaryFromModel(m));
      // A unique name per table (several timelines can share a page): metric + time span.
      const lastTs = m.points[m.n - 1].ts + HOUR_MS;
      els.tableWrap.setAttribute('aria-label',
        `${METRICS[m.metric].name} by hour, ${m.fmt.dateTime(m.points[0].ts)} to ${m.fmt.dateTime(lastTs)}`);
    } else {
      els.tableWrap.innerHTML = '';
      drawChart();
    }
    renderFoot();
    els.plot.setAttribute('aria-label', summaryFromModel(m));
    els.plot.setAttribute('aria-valuemin', '0');
    els.plot.setAttribute('aria-valuemax', String(m.n - 1));
    syncSelection();
  }

  function drawChart() {
    const m = ui.model;
    ui.font = readFont();
    ui.width = measureWidth();
    const L = computeLayout(m, ui.width, ui.opts.height, ui.opts.compact, ui.font);
    ui.layout = L;
    els.svg.setAttribute('viewBox', `0 0 ${L.W} ${L.H}`);
    els.svg.setAttribute('width', String(L.W));
    els.svg.setAttribute('height', String(L.H));
    const selK = ui.sel == null ? null : ui.sel - m.start;
    els.svg.innerHTML = chartMarkup(m, L, { id, font: ui.font, selK, compact: ui.opts.compact });
    ui.bars = [];
    for (const el of els.svg.querySelectorAll('.tl__bar')) ui.bars[Number(el.dataset.k)] = el;
    ui.cross = els.svg.querySelector('.tl__cross');
    ui.dot = els.svg.querySelector('.tl__dot');
    if (!ui.revealed) {
      // First paint only: the chart draws itself left to right (CSS skips this for reduced motion).
      ui.revealed = true;
      els.svg.classList.add('tl__svg--reveal');
      setTimeout(() => els.svg.classList.remove('tl__svg--reveal'), 1200);
    }
  }

  function renderFoot() {
    const m = ui.model;
    const showLegend = !ui.opts.compact && !ui.table;
    els.legend.innerHTML = showLegend ? legendMarkup(m) : '';
    els.legend.hidden = !showLegend;
    els.toggle.hidden = !ui.opts.showTableToggle;
    els.toggle.innerHTML = `${ui.table ? CHART_ICON : TABLE_ICON}<span>${ui.table ? 'Show as chart' : 'Show as table'}</span>`;
    els.foot.hidden = !showLegend && !ui.opts.showTableToggle;
  }

  /** Reflect the selected hour: emphasised bar, crosshair, dot, tooltip card and aria-valuetext. */
  function syncSelection() {
    const m = ui.model;
    const L = ui.layout;
    if (!m) return;
    const k = ui.sel == null || ui.table ? null : ui.sel - m.start;
    const ariaK = k ?? defaultK(m);
    els.plot.setAttribute('aria-valuenow', String(ariaK));
    els.plot.setAttribute('aria-valuetext', describeHour(m, ariaK));
    root.classList.toggle('tl--selecting', k != null);
    ui.bars.forEach((el, i) => el && el.classList.toggle('is-sel', i === k));
    if (k == null || !L) {
      els.tip.hidden = true;
      return;
    }
    const p = m.points[k];
    const cx = r2(L.cx(k));
    ui.cross?.setAttribute('x1', cx);
    ui.cross?.setAttribute('x2', cx);
    if (ui.dot) {
      if (p.v == null) {
        ui.dot.setAttribute('display', 'none');
      } else {
        ui.dot.removeAttribute('display');
        ui.dot.setAttribute('cx', cx);
        ui.dot.setAttribute('cy', r2(L.y(p.v)));
      }
    }
    const appearing = els.tip.hidden;
    els.tip.innerHTML = tipMarkup(m, k);
    els.tip.hidden = false;
    placeTip(L.cx(k), appearing);
  }

  /** Put the card beside the selected hour: to the right in the left half, to the left in the right half. */
  function placeTip(cx, appearing) {
    const L = ui.layout;
    const tip = els.tip;
    const plotW = els.plot.clientWidth || L.W;
    const plotH = els.plot.clientHeight || L.H;
    const scale = plotW / L.W;
    const x = cx * scale;
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    const gap = 14;
    let left = x < plotW / 2 ? x + gap : x - gap - tw;
    left = clamp(left, 2, Math.max(2, plotW - tw - 2));
    const top = clamp(Math.round((L.topBand + 4) * scale), 0, Math.max(0, plotH - th - 2));
    if (appearing) tip.classList.add('is-instant');
    tip.style.transform = `translate(${Math.round(left)}px, ${top}px)`;
    if (appearing) {
      void tip.offsetWidth; // apply the position before re-enabling the glide
      tip.classList.remove('is-instant');
    }
  }

  function select(abs, { commit = false } = {}) {
    if (abs == null) return;
    if (abs !== ui.sel || els.tip.hidden) {
      ui.sel = abs;
      syncSelection();
    }
    if (commit && ui.sel !== ui.committed) {
      ui.committed = ui.sel;
      if (ui.opts.onSelect) {
        try {
          ui.opts.onSelect(ui.sel);
        } catch (error) {
          console.warn('Timeline onSelect handler failed:', error);
        }
      }
    }
  }

  function clearSelection() {
    if (ui.sel == null) return;
    ui.sel = null;
    syncSelection();
  }

  /** Hour index under a pointer event. */
  function indexAt(event) {
    const m = ui.model;
    const L = ui.layout;
    if (!m || !L) return null;
    const rect = els.svg.getBoundingClientRect();
    if (!rect.width) return null;
    const x = (event.clientX - rect.left) * (L.W / rect.width);
    return m.start + clamp(Math.floor((x - L.x0) / L.slot), 0, m.n - 1);
  }

  // Mouse: hover previews, click commits. Touch/pen: tap or drag sideways to scrub; a vertical
  // swipe still scrolls the page (touch-action: pan-y) and cancels the preview.
  els.plot.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const abs = indexAt(event);
    if (abs == null) return;
    if (event.pointerType === 'mouse') {
      select(abs, { commit: true });
    } else {
      ui.touching = true;
      select(abs);
    }
  }, { signal });
  els.plot.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'mouse') {
      ui.hovering = true;
      select(indexAt(event));
    } else if (ui.touching) {
      select(indexAt(event));
    }
  }, { signal });
  els.plot.addEventListener('pointerup', (event) => {
    if (event.pointerType !== 'mouse' && ui.touching) {
      ui.touching = false;
      select(ui.sel, { commit: true });
    }
  }, { signal });
  els.plot.addEventListener('pointercancel', () => {
    if (!ui.touching) return;
    ui.touching = false;
    clearSelection();
  }, { signal });
  els.plot.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'mouse') return;
    ui.hovering = false;
    if (document.activeElement === els.plot && ui.committed != null) select(ui.committed);
    else clearSelection();
  }, { signal });

  // Keyboard (slider pattern).
  els.plot.addEventListener('keydown', (event) => {
    const m = ui.model;
    if (!m || event.altKey || event.ctrlKey || event.metaKey) return;
    const current = ui.sel == null ? null : ui.sel - m.start;
    const from = current ?? defaultK(m);
    const page = m.n > 48 ? 24 : 6;
    let next;
    switch (event.key) {
      case 'ArrowRight': case 'ArrowUp': next = current == null ? from : from + 1; break;
      case 'ArrowLeft': case 'ArrowDown': next = current == null ? from : from - 1; break;
      case 'PageUp': next = from + page; break;
      case 'PageDown': next = from - page; break;
      case 'Home': next = 0; break;
      case 'End': next = m.n - 1; break;
      case 'Escape':
        if (ui.sel != null) {
          event.preventDefault();
          event.stopPropagation();
          clearSelection();
        }
        return;
      default: return;
    }
    event.preventDefault();
    select(m.start + clamp(next, 0, m.n - 1), { commit: true });
  }, { signal });
  els.plot.addEventListener('focus', () => {
    if (ui.sel == null && ui.model) select(ui.model.start + defaultK(ui.model));
  }, { signal });
  els.plot.addEventListener('blur', () => {
    if (!ui.hovering) clearSelection();
  }, { signal });
  document.addEventListener('pointerdown', (event) => {
    if (ui.sel != null && !root.contains(event.target)) {
      ui.hovering = false;
      clearSelection();
    }
  }, { signal, capture: true });

  els.toggle.addEventListener('click', () => {
    ui.table = !ui.table;
    ui.sel = null;
    render();
  }, { signal });

  // Redraw at the new width (coalesced to one frame); the SVG is never stretched.
  const onResize = () => {
    if (ui.frame) return;
    ui.frame = requestAnimationFrame(() => {
      ui.frame = 0;
      if (!ui.model || signal.aborted || !root.isConnected) return;
      const width = measureWidth();
      root.classList.toggle('tl--narrow', width < 480);
      if (ui.table || Math.abs(width - ui.width) < 1) return;
      drawChart();
      syncSelection();
    });
  };
  let observer = null;
  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(onResize);
    observer.observe(root);
  } else {
    window.addEventListener('resize', onResize, { signal });
  }

  /** Remove the chart and every listener it added. */
  function destroy() {
    if (signal.aborted) return;
    controller.abort();
    observer?.disconnect();
    if (ui.frame) cancelAnimationFrame(ui.frame);
    root.remove();
  }

  // Optional: tie the chart's lifetime to the view (e.g. { signal: ctx.signal }).
  if (options.signal && typeof options.signal.addEventListener === 'function') {
    if (options.signal.aborted) destroy();
    else options.signal.addEventListener('abort', destroy, { once: true, signal });
  }

  if (!signal.aborted) render();

  return {
    /** Merge new options (e.g. { nowIndex, startIndex } on a replay tick) and redraw in place. */
    update(partialOptions = {}) {
      if (signal.aborted) return;
      ui.opts = normalizeOptions({ ...ui.opts, ...partialOptions });
      render();
    },
    destroy,
  };
}
