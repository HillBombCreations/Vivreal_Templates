/**
 * CONSENT-TPL, Templates' legs over two origins and one jar (ds-consent.md
 * section 11). The harness (`__testing__/domHarness.ts`, `cookieScopes` and
 * `visit`) holds one cookie jar with real `Domain` scoping and one
 * `localStorage` per origin.
 *
 * `vivreal.io` is Vivreal's own site (marketing and help share that origin).
 * `app.vivreal.io` is the second Vivreal host: these tests run Templates' own
 * controller there as a stand-in for the portal, whose `consentRecord.ts` logic
 * is byte equal (C-T15). The one input that differs, `adoptsLegacy` (true only
 * on the real app host), matters only for a t = 0 record met by an origin with
 * no choice, and no sequence here relies on it there; the portal's own legs
 * cover the app host.
 */
import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { installDom, type DomHarness } from './__testing__/domHarness.ts';
import { runAttributionCapture } from './attributionCapture.ts';
import { choiceOf, CONSENT_TRUST_FLOOR, type ReconcileInputs, type EffectiveConsent } from './consentRecord.ts';
import {
  CONSENT_READBACK_MS,
  denyConsent,
  grantConsent,
  readEffectiveConsent,
  readStoredConsentChoice,
  resetConsentApplied,
  runConsentMount,
  runConsentVisible,
  withdrawConsent,
  type VendorScript,
} from './consent.ts';

const VIVREAL = 'vivreal.io';
const APP = 'app.vivreal.io';
const OWN = true;
const VENDORS: VendorScript[] = [{ domId: 'fake-vendor-a', innerHTML: 'window.__fakeVendorA = true;' }];
const GA: VendorScript[] = [{ domId: 'fake-ga-init', innerHTML: 'window.__fakeGa = true;' }];
const VID = '0123456789abcdef0123456789abcdef';

let dom: DomHarness;
let clock = 1_000;

beforeEach(() => {
  dom = installDom({ hostname: VIVREAL, cookieScopes: true });
  resetConsentApplied();
  clock = 1_000;
  mock.method(Date, 'now', () => clock);
});

afterEach(() => {
  mock.restoreAll();
  mock.timers.reset();
  resetConsentApplied();
  dom.restore();
});

/** A new document on `hostname`, same browser: the per-page guard resets with it. */
function visit(hostname: string, path = '/'): void {
  dom.visit(hostname, path);
  resetConsentApplied();
}

/** The wide record, as any Vivreal host writes it. */
function plantRecord(value: string): void {
  document.cookie = `vr_cc=${value}; Domain=.vivreal.io; Path=/`;
}

const record = (): string | null => dom.cookie('vr_cc');
const tagsLoaded = (): boolean => dom.scripts().some((s) => s.id === 'fake-vendor-a' || s.id === 'fake-ga-init');
/** Every cookie line `run` writes, in order. */
function cookieWrites(run: () => void): string[] {
  const before = dom.cookieWrites().length;
  run();
  return dom.cookieWrites().slice(before);
}

function blockStorage(): void {
  const blocked = () => {
    throw new Error('SecurityError: storage is disabled');
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: blocked, setItem: blocked, removeItem: blocked },
    configurable: true,
    writable: true,
  });
}

// ── C-T3, C-T5: a withdrawal on another Vivreal host holds here (note 1, C-B1) ──

test('C-T3 ALLOW: accept on vivreal.io, withdraw on the other host, and vivreal.io is undecided with no tag', () => {
  grantConsent(OWN, VENDORS, GA);
  visit(APP);
  clock = 3_000;
  assert.equal(runConsentMount(OWN, VENDORS, GA).choice, 'accepted', 'control: the other host adopted the accept');
  withdrawConsent(OWN, () => {});
  visit(VIVREAL);
  const state = runConsentMount(OWN, VENDORS, GA);
  assert.equal(state.choice, null);
  assert.equal(state.showBanner, true);
  assert.equal(tagsLoaded(), false);
});

test('C-T3 REFUSE: the withdrawal writes the record v2.u.<t> and the stamp u.<t>, and never removes the record', () => {
  grantConsent(OWN, VENDORS, GA);
  visit(APP);
  clock = 3_000;
  runConsentMount(OWN, VENDORS, GA);
  const lines = cookieWrites(() => withdrawConsent(OWN, () => {}));
  assert.equal(record(), 'v2.u.3000');
  assert.equal(dom.storage.get('cookie_consent_v2_at'), 'u.3000');
  assert.equal(dom.storage.has('cookie_consent_v2'), false, 'the local value is removed');
  assert.deepEqual(lines.filter((l) => l.startsWith('vr_cc=') && /Max-Age=0/.test(l)), [], 'no write deletes vr_cc');
  assert.deepEqual(dom.cookieScopes('vr_cc').map((c) => [c.domain, c.value]), [['vivreal.io', 'v2.u.3000']]);
});

test('C-T5 REFUSE: vivreal.io never stays accepted once the latest choice anywhere is not an accept', () => {
  grantConsent(OWN, VENDORS, GA);
  visit(APP);
  clock = 2_000;
  runConsentMount(OWN, VENDORS, GA);
  clock = 3_000;
  denyConsent(OWN);
  visit(VIVREAL);
  assert.equal(readStoredConsentChoice(), 'rejected', 'the reader, before the mount');
  assert.equal(runConsentMount(OWN, VENDORS, GA).choice, 'rejected');
  assert.equal(tagsLoaded(), false);
});

// ── C-T4, C-T8: one vr_vid, never minted or deleted by a mount that adopts an accept ──

test('C-T4 ALLOW: an accept on vivreal.io is adopted by the other host with the same id, and nothing is deleted', () => {
  grantConsent(OWN, VENDORS, GA);
  const id = dom.cookie('vr_vid');
  assert.match(id ?? '', /^[0-9a-f]{32}$/);
  visit(APP);
  const lines = cookieWrites(() => runConsentMount(OWN, VENDORS, GA));
  assert.deepEqual(lines.filter((l) => l.startsWith('vr_vid=')), [], 'the mount neither deletes nor rewrites vr_vid');
  assert.deepEqual(dom.cookieScopes('vr_vid').map((c) => c.value), [id]);
});

test('C-T8 REFUSE: no mount mints vr_vid, adopting an accept included', () => {
  plantRecord('v2.a.900');
  assert.equal(runConsentMount(OWN, VENDORS, GA).choice, 'accepted', 'control: the newer record is adopted');
  assert.equal(tagsLoaded(), true);
  assert.deepEqual(dom.cookieScopes('vr_vid'), []);
});

// ── C-T7: a customer site never reads, writes or deletes vr_cc (I5) ──

const CUSTOMER = { ownSite: false } as const;

test('C-T7 ALLOW: a customer site with Google tags keeps its own host key and host-only mirror, as before', () => {
  dom.restore();
  dom = installDom({ hostname: 'bakery.vivreal.io', cookieScopes: true });
  grantConsent(OWN, [], GA, CUSTOMER);
  assert.equal(dom.storage.get('cookie_consent_v2'), 'accepted');
  assert.deepEqual(dom.cookieScopes('vr_consent').map((c) => [c.domain, c.value]), [[null, 'accepted']]);
  assert.equal(dom.storage.has('cookie_consent_v2_at'), false, 'no stamp on a customer site');
});

test('C-T7 REFUSE: a customer site ignores a planted Vivreal record and never writes or deletes vr_cc', () => {
  dom.restore();
  dom = installDom({ hostname: 'bakery.vivreal.io', cookieScopes: true });
  plantRecord('v2.a.1');
  const lines = cookieWrites(() => {
    const state = runConsentMount(OWN, [], GA, CUSTOMER);
    assert.equal(state.showBanner, true, 'the customer site asks: Vivreal\'s record is not its choice');
    assert.equal(state.choice, null);
    assert.equal(runConsentVisible(OWN, [], GA, CUSTOMER, () => assert.fail('no reload')), null);
    grantConsent(OWN, [], GA, CUSTOMER);
    denyConsent(OWN, CUSTOMER);
    withdrawConsent(OWN, () => {}, CUSTOMER);
  });
  assert.ok(lines.length >= 4, 'control: the customer site wrote its own cookies');
  assert.deepEqual(lines.filter((l) => l.startsWith('vr_cc=')), []);
  assert.deepEqual(dom.cookieScopes('vr_cc').map((c) => c.value), ['v2.a.1'], 'the record is untouched');
});

// ── C-T10: storage unreadable (X) ──

test('C-T10 ALLOW: with storage unreadable a press still writes vr_cc', () => {
  blockStorage();
  grantConsent(OWN, VENDORS, GA);
  assert.equal(record(), 'v2.a.1000');
});

test('C-T10 REFUSE: with storage unreadable a mount adopts nothing, loads nothing, and writes or deletes no cookie', () => {
  plantRecord('v2.a.900');
  document.cookie = `vr_vid=${VID}; Domain=.vivreal.io; Path=/`;
  document.cookie = 'vr_attr=x; Domain=.vivreal.io; Path=/';
  document.cookie = 'vr_internal=1; Domain=.vivreal.io; Path=/';
  document.cookie = 'vr_consent=accepted; Domain=.vivreal.io; Path=/';
  blockStorage();
  const lines = cookieWrites(() => {
    const state = runConsentMount(OWN, VENDORS, GA);
    assert.equal(state.choice, null);
    assert.equal(state.showBanner, true);
  });
  assert.deepEqual(lines, []);
  assert.equal(tagsLoaded(), false);
  assert.deepEqual(readEffectiveConsent(OWN), { kind: 'X' });
});

// ── C-T13: VISIBLE ──

test('C-T13 ALLOW: a VISIBLE that moves A to U reloads; one that moves N to A applies in place', () => {
  grantConsent(OWN, VENDORS, GA);
  runConsentMount(OWN, VENDORS, GA);
  clock = 4_000;
  plantRecord('v2.u.4000');
  let reloads = 0;
  assert.equal(runConsentVisible(OWN, VENDORS, GA, {}, () => (reloads += 1))?.choice, null);
  assert.equal(reloads, 1);

  visit(APP);
  assert.equal(runConsentMount(OWN, VENDORS, GA).choice, null, 'control: undecided here');
  assert.equal(tagsLoaded(), false);
  plantRecord('v2.a.5000');
  assert.equal(runConsentVisible(OWN, VENDORS, GA, {}, () => (reloads += 1))?.choice, 'accepted');
  assert.equal(reloads, 1, 'becoming an accept does not reload');
  assert.equal(tagsLoaded(), true, 'it applies in place');
});

test('C-T13 REFUSE: a VISIBLE with no change neither reloads nor rewrites', () => {
  grantConsent(OWN, VENDORS, GA);
  runConsentMount(OWN, VENDORS, GA);
  let reloads = 0;
  const lines = cookieWrites(() => assert.equal(runConsentVisible(OWN, VENDORS, GA, {}, () => (reloads += 1)), null));
  assert.deepEqual(lines, []);
  assert.equal(reloads, 0);
});

// ── C-T16: every reader reads what the mount persists (C-B3, I7) ──

test('C-T16 ALLOW: with record a and no local choice, the early reader captures attribution and the mount keeps it', () => {
  plantRecord('v2.a.900');
  visit(VIVREAL, '/?utm_source=newsletter&utm_campaign=launch');
  const state = readEffectiveConsent(OWN);
  assert.deepEqual(state, { kind: 'A', t: 900 });
  runAttributionCapture({ vivrealOwnSite: OWN, consented: state.kind === 'A', consentDenied: state.kind === 'R' });
  assert.notEqual(dom.cookie('vr_attr'), null, 'the reader before the mount wrote vr_attr');
  assert.equal(runConsentMount(OWN, VENDORS, GA).choice, 'accepted', 'the mount persists the same state');
});

test('C-T16 REFUSE: with local A(t1) and a newer record u.t3, the early reader captures nothing', () => {
  grantConsent(OWN, VENDORS, GA);
  clock = 3_000;
  plantRecord('v2.u.3000');
  visit(VIVREAL, '/?utm_source=newsletter&utm_campaign=launch');
  document.cookie = 'vr_attr=; Domain=.vivreal.io; Path=/; Max-Age=0';
  const state = readEffectiveConsent(OWN);
  assert.deepEqual(state, { kind: 'U', t: 3000 });
  assert.equal(readStoredConsentChoice(), null);
  runAttributionCapture({ vivrealOwnSite: OWN, consented: state.kind === 'A', consentDenied: state.kind === 'R' });
  assert.equal(dom.cookie('vr_attr'), null);
  assert.equal(runConsentMount(OWN, VENDORS, GA).choice, null, 'the mount persists the same state');
});

const FIXTURE = JSON.parse(
  fs.readFileSync(new URL('../../tests/fixtures/consent-record-cases.json', import.meta.url), 'utf8'),
) as { cases: { id: string; inputs: ReconcileInputs; expect: { state: EffectiveConsent } }[] }; // shape pinned in consentRecord.test.ts

test('C-T16 REFUSE: over the shared cases, every reader returns before the mount the state the mount then persists', () => {
  // Templates' inputs only: readable storage, no app-host legacy, the deployed floor.
  const cases = FIXTURE.cases.filter(
    (c) => c.inputs.storage !== 'unreadable' && !c.inputs.adoptsLegacy && (c.inputs.floor ?? 0) === CONSENT_TRUST_FLOOR,
  );
  assert.ok(cases.length >= 15, `control: ${cases.length} cases`);
  for (const c of cases) {
    dom.restore();
    dom = installDom({ hostname: VIVREAL, cookieScopes: true });
    resetConsentApplied();
    const s = c.inputs.storage as Exclude<ReconcileInputs['storage'], 'unreadable'>; // filtered just above
    if (s.value !== null) dom.storage.set('cookie_consent_v2', s.value);
    if (s.stamp !== null) dom.storage.set('cookie_consent_v2_at', s.stamp);
    if (s.sentinel !== null) dom.storage.set('cookie_consent_v1', s.sentinel);
    if (c.inputs.record !== null) plantRecord(c.inputs.record);
    if (c.inputs.mirrorAccepted) document.cookie = 'vr_consent=accepted; Domain=.vivreal.io; Path=/';
    const before = readEffectiveConsent(OWN);
    assert.deepEqual(before, c.expect.state, `${c.id}: readEffectiveConsent`);
    assert.equal(readStoredConsentChoice(), choiceOf(c.expect.state), `${c.id}: readStoredConsentChoice`);
    const mounted = runConsentMount(OWN, VENDORS, GA);
    assert.equal(mounted.choice, choiceOf(c.expect.state), `${c.id}: the mount`);
    resetConsentApplied();
    assert.deepEqual(readEffectiveConsent(OWN), c.expect.state, `${c.id}: the persisted state reads the same`);
  }
});

// ── C-T17: vivreal.io never adopts a t = 0 record while it holds no choice (C-B2) ──

test('C-T17 REFUSE: vivreal.io with no choice and only the legacy mirror, or v2.a.0, stays undecided and writes no record', () => {
  for (const plant of ['vr_consent=accepted; Domain=.vivreal.io; Path=/', 'vr_cc=v2.a.0; Domain=.vivreal.io; Path=/']) {
    dom.restore();
    dom = installDom({ hostname: VIVREAL, cookieScopes: true });
    resetConsentApplied();
    document.cookie = plant;
    const lines = cookieWrites(() => {
      const state = runConsentMount(OWN, VENDORS, GA);
      assert.equal(state.showBanner, true, plant);
    });
    assert.equal(tagsLoaded(), false, plant);
    assert.deepEqual(lines.filter((l) => l.startsWith('vr_cc=')), [], plant);
  }
});

test('C-T17 ALLOW: a record a.<t> with t > 0 is still adopted there', () => {
  plantRecord('v2.a.5');
  assert.equal(runConsentMount(OWN, VENDORS, GA).choice, 'accepted');
  assert.equal(tagsLoaded(), true);
});

// ── C-T18: re-read before every write (N2) ──

test('C-T18 ALLOW: a publish whose re-read finds a record that outranks the local state adopts it and writes no record', () => {
  dom.storage.set('cookie_consent_v2', 'accepted');
  dom.storage.set('cookie_consent_v2_at', 'a.5');
  dom.storage.set('cookie_consent_v1', 'v2-sentinel');
  const doc = globalThis.document as unknown as object; // the harness document, an accessor holder
  const real = Object.getOwnPropertyDescriptor(doc, 'cookie');
  assert.ok(real?.get && real.set, 'control: the harness cookie is an accessor');
  let reads = 0;
  const written: string[] = [];
  // Another host's press lands between the mount's read and its publish.
  Object.defineProperty(doc, 'cookie', {
    configurable: true,
    get: () => (reads++ === 0 ? 'vr_cc=v2.a.5' : 'vr_cc=v2.r.9'),
    set: (v: string) => {
      written.push(v);
      real.set?.call(doc, v);
    },
  });
  try {
    assert.equal(runConsentMount(OWN, VENDORS, GA).choice, 'rejected');
  } finally {
    Object.defineProperty(doc, 'cookie', real);
  }
  assert.deepEqual(written.filter((l) => l.startsWith('vr_cc=')), []);
  assert.equal(dom.storage.get('cookie_consent_v2'), 'rejected');
  assert.equal(dom.storage.get('cookie_consent_v2_at'), 'r.9');
});

test('C-T18 ALLOW: a press whose record an older one replaced within 1000 ms writes its own again', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  clock = 5_000;
  grantConsent(OWN, VENDORS, GA);
  plantRecord('v2.r.10');
  mock.timers.tick(CONSENT_READBACK_MS);
  assert.equal(record(), 'v2.a.5000');
});

test('C-T18 REFUSE: a press whose record still stands, or a newer one replaced, writes nothing more', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  clock = 5_000;
  grantConsent(OWN, VENDORS, GA);
  assert.deepEqual(cookieWrites(() => mock.timers.tick(CONSENT_READBACK_MS)), []);
  grantConsent(OWN, VENDORS, GA);
  plantRecord('v2.u.9000');
  mock.timers.tick(CONSENT_READBACK_MS);
  assert.equal(record(), 'v2.u.9000');
});

// ── C-T19, C-T20: changes old code made after a rollback (I11, I12) ──

test("C-T19 REFUSE: the review's trace (old code removed the sentinel and wrote an accept) ends undecided on both origins", () => {
  grantConsent(OWN, VENDORS, GA);
  visit(APP);
  clock = 2_000;
  runConsentMount(OWN, VENDORS, GA);
  clock = 3_000;
  withdrawConsent(OWN, () => {});
  visit(VIVREAL);
  runConsentMount(OWN, VENDORS, GA);
  // Old code on vivreal.io: an old Accept writes the value and its mount removed the sentinel; `_at` and `vr_cc` stay.
  dom.storage.delete('cookie_consent_v1');
  dom.storage.set('cookie_consent_v2', 'accepted');
  visit(VIVREAL);
  assert.equal(runConsentMount(OWN, VENDORS, GA).choice, null);
  assert.equal(tagsLoaded(), false);
  visit(APP);
  assert.equal(runConsentMount(OWN, VENDORS, GA).choice, null);
});

test('C-T19 ALLOW: after an I11 conversion the stamp and sentinel are written, and a later record accept is adopted', () => {
  grantConsent(OWN, VENDORS, GA); // a.1000
  clock = 3_000;
  plantRecord('v2.a.3000'); // a later accept on another host
  // Old code on vivreal.io: Withdraw (value removed, sentinel gone); the stamp a.1000 stays.
  dom.storage.delete('cookie_consent_v2');
  dom.storage.delete('cookie_consent_v1');
  visit(VIVREAL);
  assert.equal(runConsentMount(OWN, VENDORS, GA).choice, null, 'untrusted withdrawal: u at 3001');
  assert.equal(record(), 'v2.u.3001');
  assert.equal(dom.storage.get('cookie_consent_v2_at'), 'u.3001');
  assert.equal(dom.storage.get('cookie_consent_v1'), 'v2-sentinel');
  plantRecord('v2.a.7000');
  visit(VIVREAL);
  assert.equal(runConsentMount(OWN, VENDORS, GA).choice, 'accepted', 'no new conversion: the later accept wins');
});

test('C-T20 REFUSE: an unstamped reject under record a.t3 publishes r.(t3+1), stamps it, and a later accept is still adopted', () => {
  plantRecord('v2.a.3000');
  dom.storage.set('cookie_consent_v2', 'rejected'); // old code, an origin new code never stamped
  assert.equal(runConsentMount(OWN, VENDORS, GA).choice, 'rejected');
  assert.equal(record(), 'v2.r.3001');
  assert.equal(dom.storage.get('cookie_consent_v2_at'), 'r.3001');
  assert.equal(dom.storage.get('cookie_consent_v1'), 'v2-sentinel');
  visit(APP);
  assert.equal(runConsentMount(OWN, VENDORS, GA).choice, 'rejected', 'the other host takes the refusal');
  plantRecord('v2.a.7000');
  visit(VIVREAL);
  assert.equal(runConsentMount(OWN, VENDORS, GA).choice, 'accepted');
});
