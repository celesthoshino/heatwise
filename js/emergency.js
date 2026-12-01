/**
 * Emergency (ambulance / medical) phone numbers by country.
 *
 * Only numbers we are confident about are listed. Everywhere else we suggest 112, which
 * works from mobile phones in many countries, and ask people to check their local number.
 * Users can always set their own number in Settings (the `override`).
 */

const EMERGENCY_SERVICES = 'Emergency services';
const AMBULANCE = 'Ambulance';

const UNKNOWN_NOTE = '112 works from mobile phones in many countries. Check your local emergency number.';
const OVERRIDE_NOTE = 'Your own number, set in Settings.';

/** The 27 EU member states (ISO codes). 112 reaches emergency services in all of them. */
const EU_STATES = [
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE',
  'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
];

/** countryCode → [number, label, note?] */
const NUMBERS = {
  // North America, Caribbean, Pacific
  US: ['911', EMERGENCY_SERVICES],
  CA: ['911', EMERGENCY_SERVICES],
  MX: ['911', EMERGENCY_SERVICES],
  PR: ['911', EMERGENCY_SERVICES],
  GU: ['911', EMERGENCY_SERVICES],
  VI: ['911', EMERGENCY_SERVICES],
  AS: ['911', EMERGENCY_SERVICES],
  MP: ['911', EMERGENCY_SERVICES],
  PH: ['911', EMERGENCY_SERVICES],
  // Europe and nearby
  GB: ['999', EMERGENCY_SERVICES, '112 also works.'],
  ...Object.fromEntries(EU_STATES.map((code) => [code, ['112', EMERGENCY_SERVICES]])),
  TR: ['112', EMERGENCY_SERVICES],
  // Africa
  NG: ['112', EMERGENCY_SERVICES],
  KE: ['999', EMERGENCY_SERVICES],
  ZA: ['10177', AMBULANCE, 'From a mobile phone you can also call 112.'],
  EG: ['123', AMBULANCE],
  // Asia and Middle East
  IN: ['112', EMERGENCY_SERVICES],
  CN: ['120', AMBULANCE],
  JP: ['119', AMBULANCE],
  KR: ['119', AMBULANCE],
  TW: ['119', AMBULANCE],
  HK: ['999', EMERGENCY_SERVICES],
  MY: ['999', EMERGENCY_SERVICES],
  BD: ['999', EMERGENCY_SERVICES],
  SG: ['995', AMBULANCE],
  TH: ['1669', AMBULANCE],
  VN: ['115', AMBULANCE],
  AE: ['998', AMBULANCE],
  SA: ['997', AMBULANCE],
  // Oceania
  AU: ['000', EMERGENCY_SERVICES, 'From a mobile phone you can also call 112.'],
  NZ: ['111', EMERGENCY_SERVICES],
  // South America
  BR: ['192', AMBULANCE],
  AR: ['107', AMBULANCE],
  CL: ['131', AMBULANCE],
  CO: ['123', EMERGENCY_SERVICES],
};

/**
 * Emergency number to show for a country.
 * @param {string|null|undefined} countryCode ISO 3166-1 alpha-2 (any case)
 * @param {string} [override] a number the user typed in Settings. When it is not empty, it wins.
 * @returns {{ number: string, label: 'Emergency services'|'Ambulance', known: boolean, note: string|null }}
 */
export function emergencyFor(countryCode, override = '') {
  const own = typeof override === 'string' || typeof override === 'number' ? String(override).trim() : '';
  if (own) return { number: own, label: EMERGENCY_SERVICES, known: true, note: OVERRIDE_NOTE };

  const code = typeof countryCode === 'string' ? countryCode.trim().toUpperCase() : '';
  const entry = Object.hasOwn(NUMBERS, code) ? NUMBERS[code] : null;
  if (!entry) return { number: '112', label: EMERGENCY_SERVICES, known: false, note: UNKNOWN_NOTE };

  const [number, label, note = null] = entry;
  return { number, label, known: true, note };
}
