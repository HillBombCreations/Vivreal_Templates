/**
 * CONSENT-TPL, the pure half (ds-consent.md 7.1 to 7.4, 9.2, section 11): the
 * reconcile over the shared cases fixture (C-T1, C-T2, C-T10, C-T11, C-T17,
 * C-T19, C-T20 at the function), the strict parse (C-T9), the press time
 * (C-T14), the trust floor pinned to the fixture, and the fixture's planned
 * value (C-T15).
 *
 * C-T15 here pins the planned sha256, as `cartStock.parity.test.ts` pins its
 * shared table: no test in this repo reads another repo. The portal's leg reads
 * THIS file at Templates' deployed line and compares it byte for byte with its
 * own copy, so a drift on either side is red in the portal, and a drift here is
 * red here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import {
  CONSENT_TRUST_FLOOR,
  consentPressTime,
  parseConsentRecord,
  reconcileConsent,
  type ReconcileInputs,
} from './consentRecord.ts';

const RAW = fs.readFileSync(new URL('../../tests/fixtures/consent-record-cases.json', import.meta.url));
// The planned value both repos pin (ds-consent.md 9.2, C-T15). The file is `-text` (.gitattributes), so no
// checkout rewrites its bytes and the hash is taken raw, as the portal takes it.
const PLANNED_FIXTURE_SHA256 = 'c8c6d649b9cff29c3c31964b9b4186f1b399537716822a1a084b2058c6a7f1b6';
const FIXTURE = JSON.parse(RAW.toString('utf8')) as {
  trustFloor: number;
  pressTimes: { id: string; now: number; seen: number[]; floor: number; t: number }[];
  cases: { id: string; inputs: ReconcileInputs; expect: unknown }[];
}; // the shape is asserted by the tests below

test('C-T15 ALLOW: the fixture hashes to the planned value both repos pin', () => {
  assert.equal(createHash('sha256').update(RAW).digest('hex'), PLANNED_FIXTURE_SHA256);
});

test('C-T15 REFUSE: one byte changed no longer hashes to the planned value', () => {
  const changed = Buffer.from(RAW);
  changed[changed.length - 2] ^= 1;
  assert.notEqual(createHash('sha256').update(changed).digest('hex'), PLANNED_FIXTURE_SHA256);
});

test('ALLOW: every shared case reconciles to its expected state and writes', () => {
  assert.ok(FIXTURE.cases.length >= 25, `only ${FIXTURE.cases.length} cases`);
  for (const c of FIXTURE.cases) assert.deepEqual(reconcileConsent(c.inputs), c.expect, c.id);
});

test('REFUSE: a case changed by one field no longer matches (the table is not vacuous)', () => {
  const c = FIXTURE.cases.find((x) => x.id === 'c-t2-tie-a-never-replaces-r');
  assert.ok(c, 'control: the case is in the table');
  assert.notDeepEqual(reconcileConsent({ ...c.inputs, record: 'v2.a.6' }), c.expect);
});

test("ALLOW: the trust floor is the fixture's, 0 at the first deploy (I13)", () => {
  assert.equal(CONSENT_TRUST_FLOOR, FIXTURE.trustFloor);
  assert.equal(CONSENT_TRUST_FLOOR, 0);
});

test('C-T9 ALLOW: v2.a.1 to v2.u.<15 digits>, and v2.a.0', () => {
  assert.deepEqual(parseConsentRecord('v2.a.1'), { s: 'a', t: 1 });
  assert.deepEqual(parseConsentRecord('v2.u.999999999999999'), { s: 'u', t: 999999999999999 });
  assert.deepEqual(parseConsentRecord('v2.r.1734567890123'), { s: 'r', t: 1734567890123 });
  assert.deepEqual(parseConsentRecord('v2.a.0'), { s: 'a', t: 0 });
});

test('C-T9 REFUSE: every other shape is no record', () => {
  const bad = ['v1.a.1', 'v3.a.1', 'v2.x.1', 'v2.a.', 'v2.a.1.2', 'v2.a.-1', 'v2.a.1e3', '', 'v2.a.01', `v2.a.${'1'.repeat(16)}`, null, undefined];
  for (const value of bad) assert.equal(parseConsentRecord(value), null, String(value));
});

test('C-T14 ALLOW: each fixture press time', () => {
  for (const p of FIXTURE.pressTimes) assert.equal(consentPressTime(p.now, p.seen, p.floor), p.t, p.id);
});

test('C-T14 REFUSE: a press never writes a t at or below a seen t, whatever the clock says', () => {
  assert.equal(consentPressTime(5, [9]), 10);
  assert.equal(consentPressTime(9, [9]), 10);
  assert.equal(consentPressTime(0, [], 0), 1);
});
