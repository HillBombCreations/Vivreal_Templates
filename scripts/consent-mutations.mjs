#!/usr/bin/env node
/**
 * CONSENT-TPL's kept mutations (ds-consent.md section 11: "each REFUSE has a
 * kept mutation that turns it red"), the shape of the portal's
 * `scripts/consent-mutations.mjs` for this repo's `node --test` runner.
 *
 * Each mutation is a text change to one file, made in a COPY of `src/`,
 * `tests/fixtures/` and the test guards in the system temp folder, so the
 * working tree is never touched. No package is copied: these tests import
 * none, and the control leg would go `error` if one did. The consent test
 * files run once unmutated (the control leg, which must be green) and once per
 * mutation (which must go red). Exit 1 when the control is red or any mutation
 * stays green.
 *
 *   node scripts/consent-mutations.mjs              every mutation
 *   node scripts/consent-mutations.mjs tie-flaps    one, by name
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TESTS = [
  'src/lib/consentRecord.test.ts',
  'src/lib/consentTwoOrigins.test.ts',
  'src/lib/leadAttribution.test.ts',
  'src/lib/gaInitScript.test.ts',
];
const FILES = {
  record: 'src/lib/consentRecord.ts',
  consent: 'src/lib/consent.ts',
  lead: 'src/lib/leadAttribution.ts',
  ga: 'src/lib/gaInitScript.ts',
  ads: 'src/lib/adsTag.ts',
  fixture: 'tests/fixtures/consent-record-cases.json',
};

/** name: [file, [find, replace], ...]; each find must occur exactly once. */
const MUTATIONS = {
  // consentRecord.ts: the same text as the portal's, so the same finds.
  'adopt-always': ['record', ['if (record && outranks(record, local)) {', 'if (record) {']],
  'tie-accept-wins': ['record', ['{ a: 0, r: 1, u: 2 }', '{ a: 3, r: 1, u: 2 }']],
  'tie-flaps': ['record', ['{ a: 0, r: 1, u: 2 }', '{ a: 0, r: 1, u: 1 }']],
  'parse-loose': ['record', ["const T = '(0|[1-9][0-9]{0,14})';", "const T = '([0-9]+)';"]],
  'parse-refuses-zero': ['record', ["const T = '(0|[1-9][0-9]{0,14})';", "const T = '([1-9][0-9]{0,14})';"]],
  'press-uses-clock': ['record', ['return Math.max(Math.floor(now), seenT + 1, floor + 1);', 'return Math.floor(now);']],
  'press-below-floor': ['record', ['return Math.max(Math.floor(now), seenT + 1, floor + 1);', 'return Math.max(Math.floor(now), seenT + 1);']],
  'legacy-adopt-everywhere': ['record', ['if (record && (record.t > 0 || inputs.adoptsLegacy)) {', 'if (record) {']],
  'withdrawn-at-zero': ['record', ["local = { s: 'u', t: Math.max(recordT, floor) + 1 };", "local = { s: 'u', t: 0 };"]],
  'withdrawn-read-forever': ['record', ['  if (stamp) {\n', "  if (stamp && storage.withdrawn !== '1') {\n"]],
  'at-without-state': ['record', ['const trusted = stampState === value && storage.sentinel === CONSENT_SENTINEL;', 'const trusted = storage.sentinel === CONSENT_SENTINEL;']],
  'ignore-sentinel': ['record', ['const trusted = stampState === value && storage.sentinel === CONSENT_SENTINEL;', 'const trusted = stampState === value;']],
  'distrust-always': ['record', ['const trusted = stampState === value && storage.sentinel === CONSENT_SENTINEL;', 'const trusted = false && stampState === value;']],
  'old-accept-keeps-time': ['record', ["      local = { s: 'a', t: 0 };\n      converted = true;", "      local = { s: 'a', t: floored(stamp.t, floor) };\n      converted = true;"]],
  'unstamped-reject-at-zero': ['record', ["local = { s: 'r', t: Math.max(recordT, floor) + 1 };", "local = { s: 'r', t: 0 };"]],
  'ignore-trust-floor': ['record', ['return t < floor ? 0 : t;', 'return t;']],
  'floor-refuses-all': ['record', ['return t < floor ? 0 : t;', 'return 0;']],
  'floor-on-records-only': ['record', ['local = { s: stamp.s, t: floored(stamp.t, floor) };', 'local = { s: stamp.s, t: stamp.t };']],
  'convert-without-stamp': ['record', ['local: converted ? localWrite(local) : null,', 'local: null,']],
  // consent.ts, Templates' controller.
  'blocked-adopts': ['consent', ["  } catch {\n    return 'unreadable';\n  }", '  } catch {\n    return { value: null, stamp: null, sentinel: null, withdrawn: null };\n  }']],
  'blocked-deletes-wide': ['consent', ["  if (state.kind === 'X') {\n    lastApplied = state;", "  if (state.kind === 'X') {\n    applyStateEffects({ kind: 'U', t: 0 }, vendors, ga);\n    lastApplied = state;"]],
  'withdraw-no-publish': ['consent', ['  writeRecordCookie(mark);\n  scheduleReadback(mark);', "  if (s !== 'u') writeRecordCookie(mark);\n  scheduleReadback(mark);"]],
  'withdraw-removes-record': ['consent', ['  writeRecordCookie(mark);\n  scheduleReadback(mark);', "  if (s === 'u') document.cookie = 'vr_cc=; Domain=.vivreal.io; Path=/; Max-Age=0';\n  else writeRecordCookie(mark);\n  scheduleReadback(mark);"]],
  'mount-deletes-on-adopt': ['consent', ['    applyConsentedState(vendors, ga);\n  } else {\n    deleteVisitorId(true);', '    deleteVisitorId(true);\n    applyConsentedState(vendors, ga);\n  } else {\n    deleteVisitorId(true);']],
  'mount-mints': ['consent', ['    applyConsentedState(vendors, ga);\n  } else {\n    deleteVisitorId(true);', '    applyConsentedState(vendors, ga);\n    mintVisitorId(true);\n  } else {\n    deleteVisitorId(true);']],
  'vivreal-keeps-own-accept': ['consent', ['  if (toPublish) final = stateOfMark(publishMark(toPublish));', "  if (toPublish) final = stateOfMark(publishMark(toPublish));\n  if (readLocalConsentChoice() === COOKIE_CONSENT_ACCEPTED) final = { kind: 'A', t: 0 };"]],
  'visible-always-reloads': ['consent', ['  if (sameState(before, state)) return null;\n', '  void sameState;\n  void state;\n'], ["if (before?.kind === 'A' && after.choice !== COOKIE_CONSENT_ACCEPTED) {", 'if (true) {']],
  'reader-reads-local-only': [
    'consent',
    ['export function readStoredConsentChoice(): ConsentChoice | null {\n  return choiceOf(reconcileNow().state);', 'export function readStoredConsentChoice(): ConsentChoice | null {\n  return choiceOf(reconcileConsent({ storage: readConsentStorage(), record: null, mirrorAccepted: false, adoptsLegacy: false }).state);'],
    ['  if (ownSite) return reconcileNow().state;', '  if (ownSite) return reconcileConsent({ storage: readConsentStorage(), record: null, mirrorAccepted: false, adoptsLegacy: false }).state;'],
  ],
  'publish-without-reread': ['consent', ['function publishMark(mark: ConsentMark): ConsentMark {\n  const now = readJarRecord();', 'function publishMark(mark: ConsentMark): ConsentMark {\n  const now = null as ConsentMark | null;']],
  'press-no-readback': ['consent', ['    const now = readJarRecord();\n    if (now && outranks(mark, now)) writeRecordCookie(mark);', '    void outranks;']],
  'customer-reads-record': [
    'consent',
    ['return consentStateFor((opts.ownSite ?? true) ? readStoredConsentChoice() : readLocalConsentChoice());', 'return consentStateFor(readStoredConsentChoice());'],
    ['const state = consentStateFor(readLocalConsentChoice());', 'const state = consentStateFor(readStoredConsentChoice());'],
  ],
  // The two readers that moved off the `vr_consent` mirror (7.6).
  'lead-reads-mirror': ['lead', ["  if (parseConsentRecord(readCookieFromHeader(cookieHeader, CONSENT_RECORD_COOKIE))?.s !== 'a') return null;", "  if (readCookieFromHeader(cookieHeader, 'vr_consent') !== 'accepted') return null;"]],
  'ga-init-reads-mirror': ['ga', ['${CONSENT_RECORD_COOKIE}=${CONSENT_WORDS_VERSION}[.]a[.](0|[1-9][0-9]{0,14})', 'vr_consent=accepted']],
  // Templates #240 review 1 B1 (I5): a customer site's GA init never reads the record `vr_cc`.
  'customer-ga-reads-record': ['ga', ['const cookieFallback = ownSite\n', 'const cookieFallback = true || ownSite\n']],
  'customer-door-own-site': ['ads', ['resolveConsentGaScripts(analytics, { ownSite: false })', 'resolveConsentGaScripts(analytics, { ownSite: true })']],
  // C-T15: one byte of the shared cases file.
  'fixture-drift': ['fixture', ['"trustFloor": 0,', '"trustFloor": 0 ,']],
};

/**
 * One run of the consent tests in the copy. Red counts only when tests ran and
 * one FAILED on an assertion; a load error is reported as `error`, never as a
 * red, so a broken swap cannot pass for a killed mutation.
 */
function run(dir) {
  const args = ['--import', './scripts/aws-test-guard.mjs', '--experimental-strip-types', '--test', ...TESTS];
  let out = '';
  try {
    out = execFileSync(process.execPath, args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  } catch (err) {
    out = `${err.stdout ?? ''}${err.stderr ?? ''}`;
  }
  const pass = Number(/^# pass (\d+)/m.exec(out)?.[1] ?? 0);
  const fail = Number(/^# fail (\d+)/m.exec(out)?.[1] ?? -1);
  if (/ERR_MODULE_NOT_FOUND|SyntaxError|ERR_INVALID_TYPESCRIPT_SYNTAX/.test(out) || pass === 0) return 'error';
  if (fail === 0) return 'green';
  const failedNames = [...out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
  return `red (${fail} failed: ${failedNames.join(' | ')})`;
}

const only = process.argv[2];
if (only && !MUTATIONS[only]) throw new Error(`no mutation named ${only}`);
const names = only ? [only] : Object.keys(MUTATIONS);
const dir = mkdtempSync(path.join(tmpdir(), 'tpl-consent-mutations-'));
let failed = false;
try {
  cpSync(path.join(ROOT, 'src'), path.join(dir, 'src'), { recursive: true });
  cpSync(path.join(ROOT, 'tests', 'fixtures'), path.join(dir, 'tests', 'fixtures'), { recursive: true });
  for (const guard of ['aws-test-guard.mjs', 'network-test-guard.mjs']) {
    cpSync(path.join(ROOT, 'scripts', guard), path.join(dir, 'scripts', guard));
  }
  cpSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));

  const control = run(dir);
  console.log(`control (unmutated): ${control}`);
  if (control !== 'green') failed = true;
  for (const name of names) {
    const [key, ...edits] = MUTATIONS[name];
    const file = path.join(dir, FILES[key]);
    const original = readFileSync(file, 'utf8');
    let text = original;
    for (const [find, replace] of edits) {
      const count = text.split(find).length - 1;
      if (count !== 1) throw new Error(`${name}: expected one match in ${FILES[key]}, found ${count}`);
      text = text.replace(find, () => replace);
    }
    writeFileSync(file, text);
    let result;
    try {
      result = run(dir);
    } finally {
      writeFileSync(file, original);
    }
    console.log(`${name}: ${result}`);
    if (!result.startsWith('red')) failed = true;
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
