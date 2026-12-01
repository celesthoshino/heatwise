/**
 * The personal profile: the questions we ask, the form controls for them (shared by the Welcome
 * flow and Settings) and the "Your personal thresholds" table.
 *
 * All the numbers come from js/risk.js itself (BASE_THRESHOLDS, vulnerability(), personalThresholds()),
 * so what we show people can never drift from what the risk engine actually does.
 *
 * Controls carry `data-profile="<field>"`; views turn a change into a profile patch with
 * profilePatchFrom() and save it with ctx.actions.updateProfile(patch).
 */
import { html, raw, icon, riskBadge } from '../ui.js';
import { BASE_THRESHOLDS, personalThresholds, vulnerability } from '../risk.js';
import { preciseTemp, preciseDelta, shownDifference, listSentence } from './text.js';

/* ------------------------------------------------------------------------------------------------
 * The questions
 * ---------------------------------------------------------------------------------------------- */

/** Age groups (risk.js values) with short chip labels and longer descriptions. */
export const AGE_GROUPS = Object.freeze([
  { value: 'baby', label: 'Under 5', long: 'Baby or young child (under 5)' },
  { value: 'child', label: '5–12', long: 'Child (5–12)' },
  { value: 'teen', label: '13–17', long: 'Teenager (13–17)' },
  { value: 'adult', label: '18–64', long: 'Adult (18–64)' },
  { value: 'older', label: '65–74', long: 'Older adult (65–74)' },
  { value: 'senior', label: '75+', long: 'Older adult (75+)' },
]);

/** Home cooling options. */
export const COOLING_OPTIONS = Object.freeze([
  { value: 'ac', label: 'Air-conditioning', icon: 'snowflake' },
  { value: 'fan', label: 'Fan only', icon: 'fan' },
  { value: 'none', label: 'No cooling', icon: 'home' },
]);

/** Long-term health conditions (risk.js: any condition adds a point; heart and lung also affect air). */
export const CONDITIONS = Object.freeze([
  { value: 'heart', label: 'Heart condition' },
  { value: 'lung', label: 'Lung condition, such as asthma or COPD' },
  { value: 'kidney', label: 'Kidney disease' },
  { value: 'diabetes', label: 'Diabetes' },
  { value: 'mental', label: 'Mental health condition' },
  { value: 'other', label: 'Another long-term condition' },
]);

/** Yes/no questions, shown as switches. */
export const PROFILE_SWITCHES = Object.freeze({
  hasCondition: {
    title: 'Long-term health condition',
    hint: 'Such as heart, lung or kidney disease, diabetes or a mental health condition.',
  },
  medications: {
    title: 'Medicines that make heat harder to handle',
    hint: 'Such as water pills (diuretics), some blood pressure medicines, antidepressants, antipsychotics or antihistamines.',
  },
  livesAlone: {
    title: 'Lives alone',
    hint: 'No one else at home who would notice if something is wrong.',
  },
  outdoorWork: {
    title: 'Works or exercises outdoors',
    hint: 'Adds a heat-stress (WBGT) check during working hours and earlier air-quality warnings.',
  },
  pregnant: {
    title: 'Pregnant',
    hint: '',
  },
  acclimatized: {
    title: 'Used to the heat',
    hint: 'Has spent the last 1–2 weeks in hot weather. Turn this off for visitors or early in the season.',
  },
});

/** Pregnancy is not asked for babies and children (risk.js ignores it for them too). */
export const canBePregnant = (profile) => !['baby', 'child'].includes(profile?.ageGroup);

/* ------------------------------------------------------------------------------------------------
 * Model constants, read from risk.js so they always match the engine
 * ---------------------------------------------------------------------------------------------- */

/**
 * { perPoint: °C per vulnerability point, maxPoints, maxShift: °C, cautionFloor: °C }
 * Worked out by asking risk.js about two example profiles.
 */
export const MODEL = (() => {
  const onePoint = vulnerability({ acclimatized: false }); // exactly one factor worth 1 point
  const maxed = personalThresholds({
    ageGroup: 'senior', homeCooling: 'none', medications: true, acclimatized: false, conditions: ['other'],
  });
  return Object.freeze({
    perPoint: onePoint.points ? onePoint.shift / onePoint.points : 1.5,
    maxPoints: maxed.points,
    maxShift: maxed.shift,
    cautionFloor: maxed.caution,
  });
})();

/** The four thresholds in level order. */
export const THRESHOLD_ROWS = Object.freeze([
  { key: 'caution', level: 1 },
  { key: 'high', level: 2 },
  { key: 'veryHigh', level: 3 },
  { key: 'extreme', level: 4 },
]);

/* ------------------------------------------------------------------------------------------------
 * Form controls
 * ---------------------------------------------------------------------------------------------- */

/**
 * Age group as a row of chip-style radio buttons.
 * @param {object} profile
 * @param {{ idPrefix?: string, legend?: string, hint?: string }} [options]
 */
export function ageField(profile, { idPrefix = 'pf', legend = 'Age', hint = '' } = {}) {
  const hintId = hint ? `${idPrefix}-age-hint` : '';
  return html`<fieldset class="fieldset pf-field" ${hintId ? raw(`aria-describedby="${hintId}"`) : ''}>
    <legend class="label">${legend}</legend>
    ${hint ? html`<p class="help pf-field__hint" id="${hintId}">${hint}</p>` : ''}
    <div class="pf-choices">
      ${AGE_GROUPS.map((g) => html`<label class="pf-choice" title="${g.long}">
        <input type="radio" name="${idPrefix}-ageGroup" id="${idPrefix}-age-${g.value}" value="${g.value}" data-profile="ageGroup" ${profile.ageGroup === g.value ? 'checked' : ''}>
        <span class="pf-choice__text" aria-hidden="true">${g.label}</span><span class="visually-hidden">${g.long}</span>
      </label>`)}
    </div>
  </fieldset>`;
}

/**
 * Home cooling as three option cards (real radio buttons with an icon each).
 * @param {object} profile
 * @param {{ idPrefix?: string, legend?: string }} [options]
 */
export function coolingField(profile, { idPrefix = 'pf', legend = 'Cooling at home' } = {}) {
  return html`<fieldset class="fieldset pf-field">
    <legend class="label">${legend}</legend>
    <div class="pf-options">
      ${COOLING_OPTIONS.map((o) => html`<label class="pf-option">
        <input type="radio" name="${idPrefix}-homeCooling" id="${idPrefix}-cool-${o.value}" value="${o.value}" data-profile="homeCooling" ${profile.homeCooling === o.value ? 'checked' : ''}>
        <span class="pf-option__icon">${icon(o.icon, { size: 18 })}</span>
        <span class="pf-option__label">${o.label}</span>
        <span class="pf-option__check" aria-hidden="true">${icon('check', { size: 14 })}</span>
      </label>`)}
    </div>
  </fieldset>`;
}

/**
 * One yes/no question as a switch.
 * @param {string} field profile field ('medications', 'livesAlone', …) or 'hasCondition'
 * @param {boolean} checked
 * @param {{ idPrefix?: string, title?: string, hint?: string }} [options]
 */
export function switchField(field, checked, { idPrefix = 'pf', title, hint } = {}) {
  const copy = PROFILE_SWITCHES[field] ?? { title: field, hint: '' };
  const id = `${idPrefix}-${field}`;
  const hintText = hint ?? copy.hint;
  return html`<label class="switch pf-switch" for="${id}">
    <span class="switch__text">
      <span class="switch__title">${title ?? copy.title}</span>
      ${hintText ? html`<span class="switch__hint" id="${id}-hint">${hintText}</span>` : ''}
    </span>
    <input type="checkbox" role="switch" id="${id}" data-profile="${field}" ${checked ? 'checked' : ''} ${hintText ? raw(`aria-describedby="${id}-hint"`) : ''}>
  </label>`;
}

/**
 * Health conditions as a group of checkboxes (Settings).
 * @param {object} profile
 * @param {{ idPrefix?: string }} [options]
 */
export function conditionsField(profile, { idPrefix = 'pf' } = {}) {
  const chosen = new Set(Array.isArray(profile.conditions) ? profile.conditions : []);
  return html`<fieldset class="fieldset pf-field" aria-describedby="${idPrefix}-conditions-hint">
    <legend class="label">Long-term health conditions</legend>
    <p class="help pf-field__hint" id="${idPrefix}-conditions-hint">Any condition lowers your heat levels. Heart and lung conditions also make air-quality warnings start earlier.</p>
    <div class="pf-checks">
      ${CONDITIONS.map((c) => html`<label class="check pf-check" for="${idPrefix}-cond-${c.value}">
        <input type="checkbox" id="${idPrefix}-cond-${c.value}" value="${c.value}" data-profile="conditions" ${chosen.has(c.value) ? 'checked' : ''}>
        <span class="check__text">${c.label}</span>
      </label>`)}
    </div>
  </fieldset>`;
}

/**
 * Turn a changed control into a profile patch.
 * @param {HTMLInputElement} input the control that changed (has data-profile)
 * @param {object} profile the current saved profile
 * @param {ParentNode} root where to look for sibling checkboxes (conditions)
 * @returns {object|null} patch for actions.updateProfile, or null when nothing should change
 */
export function profilePatchFrom(input, profile, root) {
  const field = input?.dataset?.profile;
  switch (field) {
    case 'ageGroup':
    case 'homeCooling':
      return input.checked ? { [field]: input.value } : null;
    case 'pregnant':
    case 'medications':
    case 'livesAlone':
    case 'outdoorWork':
    case 'acclimatized':
      return { [field]: input.checked };
    case 'conditions':
      return {
        conditions: [...root.querySelectorAll('input[data-profile="conditions"]:checked')].map((el) => el.value),
      };
    case 'hasCondition': {
      // The quick question: keep any specific conditions already chosen in Settings.
      const current = Array.isArray(profile?.conditions) ? profile.conditions : [];
      return { conditions: input.checked ? (current.length ? current : ['other']) : [] };
    }
    default:
      return null;
  }
}

/* ------------------------------------------------------------------------------------------------
 * Thresholds: "Standard vs Yours"
 * ---------------------------------------------------------------------------------------------- */

/**
 * Table of the feels-like temperature where each level starts, standard vs personal.
 * @param {object} profile
 * @param {object} fmt
 * @param {{ caption?: string, compact?: boolean }} [options]
 */
export function thresholdsTable(profile, fmt, { caption = 'Feels-like temperature where each level starts', compact = false } = {}) {
  const mine = personalThresholds(profile);
  return html`<div class="table-wrap pf-thresholds${compact ? ' pf-thresholds--compact' : ''}">
    <table class="table">
      <caption class="visually-hidden">${caption}</caption>
      <thead><tr><th scope="col">Level</th><th scope="col" class="num">Standard</th><th scope="col" class="num">Yours</th></tr></thead>
      <tbody>
        ${THRESHOLD_ROWS.map(({ key, level }) => {
          const base = BASE_THRESHOLDS[key];
          const own = mine[key];
          const lower = base - own;
          return html`<tr>
            <th scope="row">${riskBadge(level, { size: 'sm' })}</th>
            <td class="num pf-thresholds__std">${preciseTemp(fmt, base)}</td>
            <td class="num pf-thresholds__own">
              <strong>${preciseTemp(fmt, own)}</strong>
              ${lower > 0.05 ? html`<span class="pf-thresholds__diff">${shownDifference(fmt, base, own)} lower</span>` : html`<span class="pf-thresholds__diff pf-thresholds__diff--same">same</span>`}
            </td>
          </tr>`;
        })}
      </tbody>
    </table>
  </div>`;
}

/**
 * What lowers this person's levels (with points), and how polluted air is judged for them.
 * @param {object} profile
 * @param {object} fmt
 */
export function factorSummary(profile, fmt) {
  const v = vulnerability(profile);
  const t = personalThresholds(profile);
  const capped = v.totalPoints > v.points;
  const heat = v.factors.length
    ? html`<p class="pf-summary__lead">Your levels start <strong>${shownDifference(fmt, BASE_THRESHOLDS.high, t.high)} lower</strong> than standard because of:</p>
      <ul class="pf-factors" role="list">
        ${v.factors.map((f) => html`<li class="pf-factors__item"><span>${f.label}</span><span class="pf-factors__points">+${f.points} ${f.points === 1 ? 'point' : 'points'}</span></li>`)}
      </ul>
      <p class="help">${capped
        ? `That adds up to ${v.totalPoints} points, so it is capped at ${MODEL.maxPoints}.`
        : `${v.points} of ${MODEL.maxPoints} points.`} Each point lowers every level by ${preciseDelta(fmt, MODEL.perPoint)}${t.caution > BASE_THRESHOLDS.caution - t.shift + 0.05 ? `, but Caution never starts below ${preciseTemp(fmt, MODEL.cautionFloor)}` : ''}.</p>`
    : html`<p class="pf-summary__lead">No extra risk factors, so HeatWise uses the <strong>standard levels</strong>.</p>`;
  const air = v.sensitiveAir
    ? html`<p class="pf-air">${icon('air', { size: 18 })}<span><strong>Sensitive to polluted air</strong> (${listSentence(v.airFactors.map((x, i) => (i ? x.toLowerCase() : x)))}). Air-quality warnings start one band earlier.</span></p>`
    : html`<p class="pf-air">${icon('air', { size: 18 })}<span>Air quality is judged with the <strong>standard bands</strong>.</span></p>`;
  return html`<div class="pf-summary">${heat}${air}</div>`;
}

/**
 * One friendly sentence: where warnings start for this person.
 * @param {object} profile
 * @param {object} fmt
 * @returns {string}
 */
export function cautionSentence(profile, fmt) {
  const t = personalThresholds(profile);
  const earlier = BASE_THRESHOLDS.caution - t.caution;
  return earlier > 0.05
    ? `HeatWise will start to warn you at a feels-like of ${preciseTemp(fmt, t.caution)}, ${shownDifference(fmt, BASE_THRESHOLDS.caution, t.caution)} earlier than the standard ${preciseTemp(fmt, BASE_THRESHOLDS.caution)}.`
    : `HeatWise will start to warn you at a feels-like of ${preciseTemp(fmt, t.caution)}, the standard level.`;
}
