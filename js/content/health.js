/**
 * Heat illness: signs and what to do, and the questions of the "Is this an emergency?" checker.
 *
 * The wording follows the CDC page "Heat-related illnesses" (what to look for / what to do):
 *   https://www.cdc.gov/extreme-heat/signs-symptoms/index.html
 * Keep the meaning exactly as CDC gives it. Do not add new medical claims here.
 *
 * Text that needs the local emergency number or the user's units is built by functions that take
 * `{ number, fmt }`.
 */
import { preciseTemp } from './text.js';

export const CDC_URL = 'https://www.cdc.gov/extreme-heat/signs-symptoms/index.html';

/** CDC: heat stroke can mean a body temperature of 103 °F (39.4 °C) or higher. */
export const HEAT_STROKE_BODY_TEMP_C = 39.4;

/**
 * Body temperature for heat stroke in the user's units: '39.4°C' or '103°F'.
 * @param {object} fmt
 */
export const heatStrokeTemp = (fmt) => preciseTemp(fmt, HEAT_STROKE_BODY_TEMP_C);

/**
 * When to call the emergency number right away (signs of heat stroke), worded once so Learn, People,
 * the printed plan and the calendar reminders all say the same. It follows a singular subject:
 * `Call ${number} if someone ${emergencySigns(fmt)}.`
 * @param {object} fmt
 * @returns {string} 'is confused, faints, has a seizure, has a body temperature of 39.4°C or higher, or has hot skin and seems very unwell'
 */
export const emergencySigns = (fmt) => 'is confused, faints, has a seizure, '
  + `has a body temperature of ${heatStrokeTemp(fmt)} or higher, or has hot skin and seems very unwell`;

/**
 * The five heat-related illnesses on the CDC page, most serious first.
 * `tone` is the risk colour used for the card accent (3 = red … null = neutral).
 * @param {{ number: string, fmt: object }} input
 * @returns {Array<{ id: string, name: string, emergency: boolean, tone: number|null, icon: string,
 *   lead: string, signs: string[], actions: string[], getHelp: string[] }>}
 */
export function heatIllnesses({ number, fmt }) {
  return [
    {
      id: 'heat-stroke',
      name: 'Heat stroke',
      emergency: true,
      tone: 3,
      icon: 'alert-octagon',
      lead: 'The most serious heat illness. It is a medical emergency.',
      signs: [
        `High body temperature (${heatStrokeTemp(fmt)} or higher)`,
        'Hot, red, dry or damp skin',
        'Fast, strong pulse',
        'Headache',
        'Dizziness',
        'Nausea',
        'Confusion',
        'Losing consciousness (passing out)',
      ],
      actions: [
        `Call ${number} right away. Heat stroke is a medical emergency.`,
        'Move the person to a cooler place.',
        'Help lower their temperature with cool cloths or a cool bath.',
        'Do not give the person anything to drink.',
      ],
      getHelp: [],
    },
    {
      id: 'heat-exhaustion',
      name: 'Heat exhaustion',
      emergency: false,
      tone: 2,
      icon: 'thermometer',
      lead: 'The body’s response to losing too much water and salt, usually through heavy sweating.',
      signs: [
        'Heavy sweating',
        'Cold, pale and clammy skin',
        'Fast, weak pulse',
        'Nausea or vomiting',
        'Muscle cramps',
        'Tiredness or weakness',
        'Dizziness',
        'Headache',
        'Fainting (passing out)',
      ],
      actions: [
        'Move to a cool place.',
        'Loosen your clothes.',
        'Put cool, wet cloths on your body or take a cool bath.',
        'Sip water.',
      ],
      getHelp: [
        'You are throwing up',
        'Your symptoms get worse',
        'Your symptoms last longer than 1 hour',
      ],
    },
    {
      id: 'heat-cramps',
      name: 'Heat cramps',
      emergency: false,
      tone: 1,
      icon: 'activity',
      lead: 'Painful muscle cramps that come with hard work or exercise in the heat.',
      signs: [
        'Heavy sweating during intense exercise',
        'Muscle pain or spasms',
      ],
      actions: [
        'Stop physical activity and move to a cool place.',
        'Drink water or a sports drink.',
        'Wait for the cramps to go away before you do any more physical activity.',
      ],
      getHelp: [
        'Cramps last longer than 1 hour',
        'You’re on a low-sodium diet',
        'You have heart problems',
      ],
    },
    {
      id: 'heat-rash',
      name: 'Heat rash',
      emergency: false,
      tone: null,
      icon: 'droplet',
      lead: 'Skin irritation from sweating in hot weather.',
      signs: [
        'Red clusters of small blisters that look like pimples, usually on the neck, chest or groin, or in elbow creases',
      ],
      actions: [
        'Stay in a cool, dry place.',
        'Keep the rash dry.',
        'Use powder (like baby powder) to soothe the rash.',
      ],
      getHelp: [],
    },
    {
      id: 'sunburn',
      name: 'Sunburn',
      emergency: false,
      tone: null,
      icon: 'sun',
      lead: 'Skin damage from the sun’s ultraviolet (UV) rays.',
      signs: [
        'Painful, red and warm skin',
        'Blisters on the skin',
      ],
      actions: [
        'Stay out of the sun until your sunburn heals.',
        'Put cool cloths on sunburnt areas or take a cool bath.',
        'Put moisturising lotion on sunburnt areas.',
        'Do not break blisters.',
      ],
      getHelp: [],
    },
  ];
}

/* ------------------------------------------------------------------------------------------------
 * "Is this an emergency?" checker — deliberately cautious: any sign of heat stroke means "call now".
 * ---------------------------------------------------------------------------------------------- */

/**
 * The questions, asked in order. The first "yes" decides the result; "no" to all → 'none'.
 * @param {{ fmt: object }} input
 * @returns {Array<{ id: string, text: string, list?: string[], yes: string }>}
 */
export function checkerQuestions({ fmt }) {
  return [
    {
      id: 'alert',
      text: 'Is the person confused, slurring their words, having a seizure, fainting or not responding?',
      yes: 'emergency',
    },
    {
      id: 'temperature',
      text: `Is their body temperature ${heatStrokeTemp(fmt)} or higher, or is their skin hot and red while they seem very unwell?`,
      yes: 'emergency',
    },
    {
      id: 'exhaustion',
      text: 'Do they have any of these signs?',
      list: [
        'Heavy sweating',
        'Cold, pale and clammy skin',
        'Dizziness, weakness or tiredness',
        'Nausea or vomiting',
        'Headache',
        'A fast, weak pulse',
      ],
      yes: 'exhaustion',
    },
    {
      id: 'cramps',
      text: 'Do they have painful muscle cramps or spasms during or after physical activity?',
      yes: 'cramps',
    },
    {
      id: 'rash',
      text: 'Do they have small red bumps or tiny blisters on their skin that look like pimples?',
      yes: 'rash',
    },
  ];
}

/**
 * What each checker result says. Steps follow the CDC "what to do" lists.
 * @param {{ number: string }} input
 * @returns {Record<string, { tone: number|null, icon: string, title: string, lead: string,
 *   stepsTitle: string, steps: string[], helpTitle?: string, help?: string[], call: 'primary'|'secondary'|'none' }>}
 */
export function checkerResults({ number }) {
  return {
    emergency: {
      tone: 3,
      icon: 'alert-octagon',
      title: `Call ${number} now`,
      lead: 'These can be signs of heat stroke, which is a medical emergency.',
      stepsTitle: 'While you wait for help',
      steps: [
        'Move them somewhere cooler.',
        'Cool them with cool water, cool cloths or a cool bath.',
        'Do not give them anything to drink.',
      ],
      call: 'primary',
    },
    exhaustion: {
      tone: 2,
      icon: 'thermometer',
      title: 'This sounds like heat exhaustion',
      lead: 'Help them cool down now.',
      stepsTitle: 'What to do',
      steps: [
        'Move them to a cool place.',
        'Loosen their clothes.',
        'Put cool, wet cloths on their body or have them take a cool bath.',
        'Have them sip water.',
      ],
      helpTitle: 'Get medical help right away if',
      help: ['They are throwing up', 'Their symptoms get worse', 'Their symptoms last longer than 1 hour'],
      call: 'secondary',
    },
    cramps: {
      tone: 1,
      icon: 'activity',
      title: 'This sounds like heat cramps',
      lead: 'Rest and cool down before doing anything active again.',
      stepsTitle: 'What to do',
      steps: [
        'Stop physical activity and move to a cool place.',
        'Drink water or a sports drink.',
        'Wait for the cramps to go away before doing any more physical activity.',
      ],
      helpTitle: 'Get medical help right away if',
      help: ['Cramps last longer than 1 hour', 'They are on a low-sodium diet', 'They have heart problems'],
      call: 'secondary',
    },
    rash: {
      tone: null,
      icon: 'droplet',
      title: 'This sounds like heat rash',
      lead: 'Keep the skin cool and dry.',
      stepsTitle: 'What to do',
      steps: [
        'Stay in a cool, dry place.',
        'Keep the rash dry.',
        'Use powder (like baby powder) to soothe the rash.',
      ],
      call: 'none',
    },
    none: {
      tone: 0,
      icon: 'check-circle',
      title: 'No clear signs of heat illness',
      lead: 'Keep them cool and check again in a little while.',
      stepsTitle: 'Keep them safe',
      steps: [
        'Rest somewhere cool, out of the sun.',
        'Sip water regularly.',
        `If they get worse or you are worried, call ${number}.`,
      ],
      call: 'secondary',
    },
  };
}
