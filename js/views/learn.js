/**
 * Learn — heat illness, who is at risk, staying cool, air quality, UV, how HeatWise works, sources.
 *
 * One long page with a sticky row of topic chips. Deep links (#/learn/symptoms, #/learn/method, …)
 * scroll to that section and move keyboard focus to its heading. The chips follow your scroll position.
 *
 * The "Is this an emergency?" checker keeps its answers in module scope, so the shell can re-render
 * the page (it does that on every state change) without losing your place.
 *
 * Content lives in js/content/: health.js (CDC), topics.js, method.js and sources.js.
 */
import { html, raw, setHTML, icon, delegate } from '../ui.js';
import { heatIllnesses, checkerQuestions, checkerResults, emergencySigns, CDC_URL } from '../content/health.js';
import { riskSection, homeSection, airSection, uvSection } from '../content/topics.js';
import { methodSection } from '../content/method.js';
import { sourcesSection } from '../content/sources.js';
import { telHref, externalLink, focusableScrollers } from '../content/text.js';

/** The page's sections, in order. `id` is the deep-link name: #/learn/<id>. */
export const SECTIONS = Object.freeze([
  { id: 'symptoms', chip: 'Symptoms', title: 'Signs of heat illness', icon: 'first-aid', intro: 'How to spot heat illness and what to do, from the CDC.' },
  { id: 'risk', chip: 'Who’s at risk', title: 'Who is most at risk', icon: 'users', intro: 'Heat affects some people sooner and more seriously.' },
  { id: 'home', chip: 'Stay cool', title: 'Keep your home and body cool', icon: 'home', intro: 'Simple ways to keep heat out and cool down.' },
  { id: 'air', chip: 'Air & smoke', title: 'Air quality and smoke', icon: 'air', intro: 'What the Air Quality Index means, and how to protect yourself from smoke.' },
  { id: 'uv', chip: 'UV', title: 'Sun and UV', icon: 'uv', intro: 'How strong the sun is, and how to protect your skin and eyes.' },
  { id: 'method', chip: 'How it works', title: 'How HeatWise works', icon: 'sliders', intro: 'The risk model in plain words, with the real numbers.' },
  { id: 'sources', chip: 'Sources', title: 'Sources and privacy', icon: 'book', intro: 'Where our facts and data come from, and what stays private.' },
]);

const sectionById = (id) => SECTIONS.find((s) => s.id === id) ?? null;

/** The section the route asks for ('#/learn/air' → 'air'), or null. */
const routeSection = (ctx) => sectionById(String(ctx?.route?.params?.[0] ?? '').toLowerCase())?.id ?? null;

export const meta = {
  title: (ctx) => {
    const section = sectionById(routeSection(ctx));
    return section ? `${section.title} · Learn` : 'Learn';
  },
};

/** Section asked for by the last render, so a plain re-render doesn't jump the page. */
let lastSection = null;

/** Checker answers so far ('yes' | 'no'), kept across re-renders. */
const checker = { answers: [] };

/* ================================================================================================
 * Render
 * ============================================================================================== */

/**
 * @param {HTMLElement} root the <main> element
 * @param {object} ctx view context from app.js
 */
export function render(root, ctx) {
  const section = routeSection(ctx);
  const fresh = !root.querySelector(':scope > .view--learn');
  const moved = fresh || section !== lastSection;
  lastSection = section;

  setHTML(root, page(ctx, section));
  renderChecker(root.querySelector('#learn-checker-stage'), ctx, { focus: false });
  wire(root, ctx);

  // Only a navigation (not a re-render after a settings change) moves the page.
  if (moved && section) scrollToSection(section, { focus: true });
}

/**
 * Fast path when only "now" moved (replay tick or a new hour). Nothing on this page depends on the
 * time, so keep the page as it is rather than rebuilding it (and the checker) every tick.
 * @param {HTMLElement} root the <main> element
 * @param {object} ctx view context from app.js
 */
export function update(root, ctx) {
  if (!root.querySelector(':scope > .view--learn')) render(root, ctx);
}

function page(ctx, active) {
  const number = ctx.emergency?.number || '112';
  return html`<div class="view view--learn">
    <header class="page-header">
      <p class="page-header__eyebrow">${icon('book', { size: 14 })}<span>Learn</span></p>
      <h1 class="page-header__title" tabindex="-1">Stay safe in heat and smoke</h1>
      <p class="page-header__intro">Plain-language guidance from the CDC, WHO and EPA, and exactly how HeatWise works out your risk.</p>
    </header>

    <nav class="lrn-nav" aria-label="Learn topics">
      <ul class="lrn-nav__list" role="list">
        ${SECTIONS.map((s) => html`<li><a class="chip lrn-nav__chip" href="#/learn/${s.id}" data-section="${s.id}" ${s.id === active ? raw('aria-current="true"') : ''}>${icon(s.icon, { size: 16 })}<span>${s.chip}</span></a></li>`)}
      </ul>
    </nav>

    ${section('symptoms', symptomsBody(ctx, number))}
    ${section('risk', riskSection())}
    ${section('home', homeSection({ fmt: ctx.fmt }))}
    ${section('air', airSection())}
    ${section('uv', uvSection())}
    ${section('method', methodSection({ fmt: ctx.fmt, profile: ctx.profile, bundle: ctx.bundle, place: ctx.place }))}
    ${section('sources', sourcesSection({ number }))}
  </div>`;
}

/** A Learn section card with its heading (focusable, for deep links). */
function section(id, body) {
  const s = sectionById(id);
  return html`<section class="card lrn-section" id="learn-${id}" data-section="${id}" aria-labelledby="learn-${id}-title">
    <header class="lrn-section__header">
      <span class="icon-circle lrn-section__icon">${icon(s.icon, { size: 22 })}</span>
      <div class="lrn-section__heading">
        <h2 class="lrn-section__title" id="learn-${id}-title" tabindex="-1">${s.title}</h2>
        <p class="lrn-section__intro">${s.intro}</p>
      </div>
    </header>
    <div class="lrn-section__body">${body}</div>
  </section>`;
}

/* ================================================================================================
 * Symptoms: emergency card, checker, CDC cards
 * ============================================================================================== */

function symptomsBody(ctx, number) {
  const emergency = ctx.emergency ?? {};
  const label = emergency.label || 'Emergency services';
  const note = emergency.note;
  return html`<div class="lrn-emergency risk-3">
      <div class="lrn-emergency__body">
        <div class="lrn-emergency__head">
          <span class="lrn-emergency__icon">${icon('alert-octagon', { size: 26 })}</span>
          <h3 class="lrn-emergency__title">Heat stroke is a medical emergency</h3>
        </div>
        <p class="lrn-emergency__text">Call ${number} if someone in the heat ${emergencySigns(ctx.fmt)}.</p>
        <p class="lrn-emergency__note">${label}${note ? ` · ${note}` : ''} <a href="#/settings/safety">Change number</a></p>
      </div>
      <a class="btn btn--lg lrn-call" href="${telHref(number)}">${icon('phone', { size: 20 })}<span>Call ${number}</span></a>
    </div>

    <div class="lrn-checker" role="group" aria-labelledby="learn-checker-title">
      <div class="lrn-checker__head">
        <span class="icon-circle">${icon('help-circle', { size: 22 })}</span>
        <div>
          <h3 class="lrn-checker__title" id="learn-checker-title">Is this an emergency?</h3>
          <p class="lrn-checker__intro">Answer a few yes-or-no questions about the person who feels unwell. If in doubt, call ${number}.</p>
        </div>
      </div>
      <div class="lrn-checker__stage" id="learn-checker-stage"></div>
    </div>

    <h3 class="lrn-subtitle">Know the signs</h3>
    <div class="lrn-illnesses">
      ${heatIllnesses({ number, fmt: ctx.fmt }).map(illnessCard)}
    </div>
    <p class="lrn-muted lrn-source">Source: ${externalLink(CDC_URL, 'CDC, Heat-related illnesses')}</p>`;
}

function illnessCard(item) {
  const tone = item.tone == null ? 'lrn-illness--neutral' : `risk-${item.tone}`;
  return html`<article class="lrn-illness ${tone}${item.emergency ? ' lrn-illness--emergency' : ''}" aria-labelledby="ill-${item.id}">
    <header class="lrn-illness__head">
      <span class="lrn-illness__icon">${icon(item.icon, { size: 20 })}</span>
      <h4 class="lrn-illness__name" id="ill-${item.id}">${item.name}</h4>
      ${item.emergency ? html`<span class="tag lrn-illness__tag">Emergency</span>` : ''}
    </header>
    <p class="lrn-illness__lead">${item.lead}</p>
    <div class="lrn-illness__cols">
      <div>
        <h5 class="lrn-illness__label">What to look for</h5>
        <ul class="lrn-list lrn-list--tight">${item.signs.map((s) => html`<li>${s}</li>`)}</ul>
      </div>
      <div>
        <h5 class="lrn-illness__label">What to do</h5>
        <ol class="lrn-steps-list">${item.actions.map((s) => html`<li>${s}</li>`)}</ol>
      </div>
    </div>
    ${item.getHelp.length ? html`<div class="lrn-illness__help">
      <h5 class="lrn-illness__label">${icon('alert-triangle', { size: 16 })}<span>Get medical help right away if</span></h5>
      <ul class="lrn-list lrn-list--tight">${item.getHelp.map((s) => html`<li>${s}</li>`)}</ul>
    </div>` : ''}
  </article>`;
}

/* ================================================================================================
 * The checker
 * ============================================================================================== */

/** The result so far: a result key once a "yes" (or all "no"s) decides it, else null. */
function outcome(questions) {
  const firstYes = checker.answers.indexOf('yes');
  if (firstYes >= 0) return questions[firstYes]?.yes ?? 'emergency';
  return checker.answers.length >= questions.length ? 'none' : null;
}

/**
 * Draw the current question or the result into the checker's stage.
 * @param {HTMLElement|null} stage
 * @param {object} ctx
 * @param {{ focus?: boolean }} [options] move focus to the new question/result heading
 */
function renderChecker(stage, ctx, { focus = true } = {}) {
  if (!stage) return;
  const number = ctx.emergency?.number || '112';
  const questions = checkerQuestions({ fmt: ctx.fmt });
  const result = outcome(questions);
  setHTML(stage, result ? resultMarkup(checkerResults({ number })[result], result, number) : questionMarkup(questions, number));
  if (focus) stage.querySelector('[data-checker-focus]')?.focus({ preventScroll: false });
}

function questionMarkup(questions, number) {
  const index = checker.answers.length;
  const q = questions[index];
  const progress = Math.round((index / questions.length) * 100);
  return html`<div class="lrn-q">
    <div class="lrn-q__progress">
      <span class="lrn-q__count">Question ${index + 1} of ${questions.length}</span>
      <span class="lrn-q__bar" aria-hidden="true"><span style="width:${Math.max(6, progress)}%"></span></span>
    </div>
    <h4 class="lrn-q__text" id="learn-checker-question" tabindex="-1" data-checker-focus>${q.text}</h4>
    ${q.list ? html`<ul class="lrn-q__list" role="list">${q.list.map((x) => html`<li>${icon('check', { size: 16 })}<span>${x}</span></li>`)}</ul>` : ''}
    <div class="lrn-q__answers">
      <button type="button" class="btn btn--lg lrn-q__answer" id="learn-checker-yes" data-answer="yes">Yes</button>
      <button type="button" class="btn btn--lg lrn-q__answer" id="learn-checker-no" data-answer="no">No</button>
    </div>
    <div class="lrn-q__footer">
      ${index > 0 ? html`<button type="button" class="btn btn--ghost btn--sm" id="learn-checker-back" data-checker="back">${icon('chevron-left', { size: 16 })}<span>Back</span></button>` : html`<span></span>`}
      <a class="lrn-q__call" href="${telHref(number)}">${icon('phone', { size: 16 })}<span>Not sure? Call ${number}</span></a>
    </div>
  </div>`;
}

function resultMarkup(r, key, number) {
  const tone = r.tone == null ? 'lrn-result--neutral' : `risk-${r.tone}`;
  const callButton = html`<a class="btn btn--lg lrn-call lrn-result__call" href="${telHref(number)}">${icon('phone', { size: 20 })}<span>Call ${number} now</span></a>`;
  return html`<div class="lrn-result ${tone} lrn-result--${key}" data-result="${key}">
    <div class="lrn-result__head">
      <span class="lrn-result__icon">${icon(r.icon, { size: 24 })}</span>
      <div>
        <h4 class="lrn-result__title" id="learn-checker-result" tabindex="-1" data-checker-focus>${r.title}</h4>
        <p class="lrn-result__lead">${r.lead}</p>
      </div>
    </div>
    ${r.call === 'primary' ? callButton : ''}
    <h5 class="lrn-result__label">${r.stepsTitle}</h5>
    <ol class="lrn-steps-list">${r.steps.map((s) => html`<li>${s}</li>`)}</ol>
    ${r.help?.length ? html`<h5 class="lrn-result__label">${r.helpTitle}</h5>
      <ul class="lrn-list lrn-list--tight">${r.help.map((s) => html`<li>${s}</li>`)}</ul>` : ''}
    <div class="lrn-result__actions">
      ${r.call === 'secondary' ? html`<a class="btn btn--secondary" href="${telHref(number)}">${icon('phone', { size: 18 })}<span>Call ${number}</span></a>` : ''}
      <button type="button" class="btn btn--ghost" id="learn-checker-restart" data-checker="restart">${icon('refresh', { size: 18 })}<span>Start again</span></button>
    </div>
    <p class="lrn-muted">This check can’t diagnose illness. It follows CDC first-aid advice and always errs on the side of calling for help.</p>
  </div>`;
}

/* ================================================================================================
 * Events, scrolling and the chip row
 * ============================================================================================== */

function wire(root, ctx) {
  const { signal } = ctx;
  const stage = root.querySelector('#learn-checker-stage');

  delegate(stage, 'click', '[data-answer]', (event, button) => {
    checker.answers.push(button.dataset.answer === 'yes' ? 'yes' : 'no');
    renderChecker(stage, ctx);
  }, { signal });
  delegate(stage, 'click', '[data-checker]', (event, button) => {
    if (button.dataset.checker === 'back') checker.answers.pop();
    else checker.answers = [];
    renderChecker(stage, ctx);
  }, { signal });

  // A chip for the section already in the address bar: the router won't fire, so scroll here.
  delegate(root, 'click', '.lrn-nav a[data-section]', (event, link) => {
    if (location.hash !== link.getAttribute('href')) return;
    event.preventDefault();
    scrollToSection(link.dataset.section, { focus: true, smooth: true });
  }, { signal });

  followScroll(root, signal);
  focusableScrollers(root, signal);
}

const prefersReducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Height of everything stuck to the top of the window (header, replay bar, topic chips). */
function stickyOffset() {
  let offset = 0;
  const header = document.getElementById('app-header');
  if (header) offset += header.getBoundingClientRect().height;
  const banners = document.getElementById('app-banners');
  if (banners && getComputedStyle(banners).position === 'sticky') offset += banners.getBoundingClientRect().height;
  const nav = document.querySelector('.view--learn .lrn-nav');
  if (nav && getComputedStyle(nav).position === 'sticky') offset += nav.getBoundingClientRect().height;
  return offset + 12;
}

/**
 * Scroll a section to just below the sticky bars and (optionally) focus its heading.
 * @param {string} id section id
 * @param {{ focus?: boolean, smooth?: boolean }} [options]
 */
function scrollToSection(id, { focus = true, smooth = false } = {}) {
  const el = document.getElementById(`learn-${id}`);
  if (!el) return;
  const top = Math.max(0, el.getBoundingClientRect().top + window.scrollY - stickyOffset());
  // Glide over short distances; jump straight there when the section is several screens away.
  const near = Math.abs(top - window.scrollY) < window.innerHeight * 3;
  window.scrollTo({ top, left: 0, behavior: smooth && near && !prefersReducedMotion() ? 'smooth' : 'instant' });
  setActiveChip(id);
  if (focus) el.querySelector('.lrn-section__title')?.focus({ preventScroll: true });
}

/** Mark one chip as current and make sure it is visible in the (scrollable) chip row. */
function setActiveChip(id) {
  const list = document.querySelector('.view--learn .lrn-nav__list');
  if (!list) return;
  let active = null;
  for (const chip of list.querySelectorAll('a[data-section]')) {
    const on = chip.dataset.section === id;
    if (on) {
      chip.setAttribute('aria-current', 'true');
      active = chip;
    } else {
      chip.removeAttribute('aria-current');
    }
  }
  if (!active) return;
  const left = active.offsetLeft - list.offsetLeft;
  const right = left + active.offsetWidth;
  if (left < list.scrollLeft || right > list.scrollLeft + list.clientWidth) {
    list.scrollTo({ left: Math.max(0, left - 16), behavior: prefersReducedMotion() ? 'instant' : 'smooth' });
  }
}

/** Highlight the chip of the section being read (the first one crossing the top part of the window). */
function followScroll(root, signal) {
  if (typeof IntersectionObserver !== 'function') return;
  const sections = [...root.querySelectorAll('.lrn-section[data-section]')];
  const inView = new Map();
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) inView.set(entry.target.dataset.section, entry.isIntersecting);
    const current = SECTIONS.find((s) => inView.get(s.id));
    if (current) setActiveChip(current.id);
  }, { rootMargin: `-${Math.round(stickyOffset())}px 0px -55% 0px` });
  sections.forEach((el) => observer.observe(el));
  signal?.addEventListener('abort', () => observer.disconnect(), { once: true });
}
