/** Tests for js/emergency.js: emergency numbers by country, with a user override. */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { emergencyFor } from '../js/emergency.js';

const UNKNOWN_NOTE = '112 works from mobile phones in many countries. Check your local emergency number.';

/** Every number the app knows, with its expected label. */
const EXPECTED = {
  US: ['911', 'Emergency services'], CA: ['911', 'Emergency services'], MX: ['911', 'Emergency services'],
  PH: ['911', 'Emergency services'], GB: ['999', 'Emergency services'], TR: ['112', 'Emergency services'],
  NG: ['112', 'Emergency services'], IN: ['112', 'Emergency services'], AU: ['000', 'Emergency services'],
  NZ: ['111', 'Emergency services'], JP: ['119', 'Ambulance'], KR: ['119', 'Ambulance'], TW: ['119', 'Ambulance'],
  CN: ['120', 'Ambulance'], HK: ['999', 'Emergency services'], MY: ['999', 'Emergency services'],
  BD: ['999', 'Emergency services'], SG: ['995', 'Ambulance'], TH: ['1669', 'Ambulance'], VN: ['115', 'Ambulance'],
  AE: ['998', 'Ambulance'], SA: ['997', 'Ambulance'], ZA: ['10177', 'Ambulance'], BR: ['192', 'Ambulance'],
  AR: ['107', 'Ambulance'], CL: ['131', 'Ambulance'], CO: ['123', 'Emergency services'], EG: ['123', 'Ambulance'],
  KE: ['999', 'Emergency services'],
};

const EU_STATES = [
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE',
  'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
];

describe('emergencyFor', () => {
  test('returns the known number and label for every listed country', () => {
    for (const [code, [number, label]] of Object.entries(EXPECTED)) {
      const result = emergencyFor(code);
      assert.equal(result.number, number, code);
      assert.equal(result.label, label, code);
      assert.equal(result.known, true, code);
    }
  });

  test('uses 112 across the European Union', () => {
    for (const code of EU_STATES) {
      assert.deepEqual(emergencyFor(code), { number: '112', label: 'Emergency services', known: true, note: null }, code);
    }
  });

  test('has the exact result shape', () => {
    assert.deepEqual(emergencyFor('US'), { number: '911', label: 'Emergency services', known: true, note: null });
    assert.deepEqual(Object.keys(emergencyFor('ZZ')), ['number', 'label', 'known', 'note']);
    assert.match(emergencyFor('AU').note, /112/);
  });

  test('accepts lower-case and padded country codes', () => {
    assert.equal(emergencyFor('us').number, '911');
    assert.equal(emergencyFor(' gb ').number, '999');
    assert.equal(emergencyFor('nz').number, '111');
  });

  test('falls back to 112 with advice for unknown countries', () => {
    for (const code of ['ZZ', 'XK', '', '   ', null, undefined, 42, 'toString', '__proto__']) {
      assert.deepEqual(
        emergencyFor(code),
        { number: '112', label: 'Emergency services', known: false, note: UNKNOWN_NOTE },
        String(code),
      );
    }
  });

  test('a non-empty override always wins', () => {
    assert.deepEqual(
      emergencyFor('US', '0800 123'),
      { number: '0800 123', label: 'Emergency services', known: true, note: 'Your own number, set in Settings.' },
    );
    assert.equal(emergencyFor('ZZ', '  999  ').number, '999', 'trimmed');
    assert.equal(emergencyFor('ZZ', '999').known, true);
    assert.equal(emergencyFor(null, 911).number, '911', 'numbers are accepted');
  });

  test('an empty or blank override is ignored', () => {
    assert.equal(emergencyFor('JP', '').number, '119');
    assert.equal(emergencyFor('JP', '   ').number, '119');
    assert.equal(emergencyFor('JP', null).number, '119');
    assert.equal(emergencyFor('JP').number, '119');
  });

  test('every number is dialable digits', () => {
    for (const code of [...Object.keys(EXPECTED), ...EU_STATES, 'PR', 'GU', 'VI', 'AS', 'MP', 'ZZ']) {
      assert.match(emergencyFor(code).number, /^\d{3,5}$/, code);
    }
  });
});
