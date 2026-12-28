// TPL-ENGINE-PIN (release E): the site engine is pinned EXACTLY, in package.json, in the lockfile's root
// entry and in the lockfile's installed entry, with the published integrity. A lock that resolves any other
// version (a caret pin, a regenerated lock, a hand edit of one of the three places) fails here, before an
// Amplify or origin build installs something nobody reviewed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENGINE = '@hillbombcreations/site-renderer';

/** The pinned engine: 1.112.0, the batch after Justin's iPhone VoiceOver test (engine-1112; GO-SITE-CHANGES-NO-LOOK and GO-DEPLOY-STANDING; the cart's buttons name their line, the jump offset sits on the root, captions under a clip, no text left unreadable on a site with no colors; registry gitHead 6ef6a9d2, the merge of engine PR #170, shasum 53b6468c). Before it: 1.111.0, the accessibility batch (a11y-2026-12-23; the engine draws no main area, this app draws the one; registry gitHead a480cd1a, the merge of engine PR #169, shasum 0859b1fd). Before it: 1.110.0, the Plans hotfix (plans-trial-walk-2026-12-20 plan.md section 8, T-1; GO Justin 2026-12-20T21:44:54Z, mockups approved 2026-12-20T22:28:07Z: the pricing section's optional starting-price fields and settings, absent fields drawing 1.109.0's bytes; registry gitHead 631c692f, the merge of engine PR #168, shasum 9d419262). Before it: 1.109.0, the paid sign-up batch (paid-signup plan.md 5.5 and 5.6, T1; ENGINE-1109-PUBLISH, Justin 2026-12-18T23:47:30Z: the pricing yearly button link R1 and R2 with the 1.109.0 fold-in rows; registry gitHead 872a9de3, the merge of engine PR #167, shasum 4acb76c3). Before it: 1.108.1, release E fix round R4 (fix-round-r4-plan.md 2.9 and 7; ENGINE-1081-PUBLISH-GO: the name standing in for a failed header logo keeps the logo's box and is never cut on its first line (RW-w3-17, RW-w3-18), and the phone menu and the filter sheets open in Safari's engine at 768 to 775 px (RW-w3-19 and its FacetFilterBar fold); registry gitHead 81c13346, the merge of engine PR #166 whose tree equals 9afc9fa, shasum 45462c99). Before it: 1.108.0, release E fix round (fix-round-r-plan.md 7.5; OWNER-LOOK-1108-APPROVED: F3 a footer column with no link is never drawn, F4 a failed picture hidden in place and a failed logo giving way to the name, F5 the Editorial and Mega header fit, the sign-up popup and gallery as keyboard windows, the pause answer carrying `selling`, the date-line year; registry gitHead 066af1b5, the merge of engine PR #165 whose tree equals fea4254, shasum b9f3b24b). Before it: 1.107.1 on the ORDER-PAUSE side branch (ENGINE-1071-PUBLISH, PAUSE-EXTRAS-1107-1: two paused-shop fixes, a sized item keeps Choose, and the phone buy bar stays with the message and no Call button; registry gitHead 1acdf95a, shasum 6bb31015). Before it: release E's 1.107.0 (ENGINE-1107-PUBLISH-AND-BUMPS: the re-walk's R1 to R6 fixes and the ORDER-PAUSE engine part, which draws nothing without a pause value; registry gitHead 5bd69168, shasum fbf3eb3d), and before that 1.106.3 (TPL-6: WF-ENG's walk fixes, ENG-17's booking results among them; gitHead f353a912), 1.106.0's CONTRAST-GUARD (the readability verdict, the live corrections and the media net that reads a picture's `tone`), 1.106.1 corrects the dock's muted-line record, and 1.106.2 makes the product look check, hasLookProductPage, safe to call on the server. */
const ENGINE_PIN = Object.freeze({
  version: '1.112.0',
  integrity: 'sha512-OW0W9T/PLW56I7mqzPYlspDve4IIPEjhMyhc7LmMStTe4oN//qzeEBHpp/OAKSjGYSgSE/EOM/K7v/BzYeOsnw==',
});

type Manifest = { dependencies?: Record<string, string> };
type Installed = { name?: string; version?: string };
type Lock = { packages: Record<string, { version?: string; integrity?: string; dependencies?: Record<string, string> }> };

/** Every place the pin can drift, as one list of named mismatches (empty means pinned). */
function enginePinMismatches(pkg: Manifest, lock: Lock): string[] {
  const out: string[] = [];
  const declared = pkg.dependencies?.[ENGINE];
  if (declared !== ENGINE_PIN.version) out.push(`package.json declares ${String(declared)}`);
  const root = lock.packages['']?.dependencies?.[ENGINE];
  if (root !== ENGINE_PIN.version) out.push(`lock root declares ${String(root)}`);
  const entry = lock.packages[`node_modules/${ENGINE}`];
  if (entry?.version !== ENGINE_PIN.version) out.push(`lock resolves ${String(entry?.version)}`);
  if (entry?.integrity !== ENGINE_PIN.integrity) out.push('lock integrity is not the published one');
  return out;
}

const readJson = <T,>(file: string): T => JSON.parse(readFileSync(path.join(ROOT, file), 'utf8')) as T;

/**
 * What `npm ci` actually installed, against the pin (fix-round-r4-plan.md 5, the consumer proof): the build and every
 * test run the engine under node_modules, so a pin the install never reached (a stale node_modules, an install from
 * another lock) is named here, not found later on a site.
 */
function installedEngineMismatches(installed: Installed): string[] {
  const out: string[] = [];
  if (installed.name !== ENGINE) out.push(`installed package is ${String(installed.name)}`);
  if (installed.version !== ENGINE_PIN.version) out.push(`installed ${String(installed.version)}`);
  return out;
}

test('ALLOW: package.json and the lockfile pin the engine exactly at the published 1.112.0', () => {
  assert.deepEqual(enginePinMismatches(readJson<Manifest>('package.json'), readJson<Lock>('package-lock.json')), []);
});

test('REFUSE: a lock resolving any other version, a caret pin or another integrity fails the pin', () => {
  const pkg = readJson<Manifest>('package.json');
  const lock = readJson<Lock>('package-lock.json');
  const clone = (): Lock => JSON.parse(JSON.stringify(lock)) as Lock;

  const otherVersion = clone();
  otherVersion.packages[`node_modules/${ENGINE}`].version = '1.104.0';
  assert.deepEqual(enginePinMismatches(pkg, otherVersion), ['lock resolves 1.104.0']);

  const otherIntegrity = clone();
  otherIntegrity.packages[`node_modules/${ENGINE}`].integrity = 'sha512-AAAA';
  assert.deepEqual(enginePinMismatches(pkg, otherIntegrity), ['lock integrity is not the published one']);

  const caret = { dependencies: { ...pkg.dependencies, [ENGINE]: `^${ENGINE_PIN.version}` } };
  assert.deepEqual(enginePinMismatches(caret, lock), [`package.json declares ^${ENGINE_PIN.version}`]);
});

test('ALLOW: the engine npm ci installed is the pinned 1.112.0', () => {
  assert.deepEqual(installedEngineMismatches(readJson<Installed>(`node_modules/${ENGINE}/package.json`)), []);
});

test('REFUSE: an installed engine at another version, or another package in its place, fails the pin', () => {
  assert.deepEqual(installedEngineMismatches({ name: ENGINE, version: '1.108.1' }), ['installed 1.108.1']);
  assert.deepEqual(installedEngineMismatches({ name: ENGINE }), ['installed undefined']);
  assert.deepEqual(installedEngineMismatches({ name: '@hillbombcreations/other', version: ENGINE_PIN.version }), ['installed package is @hillbombcreations/other']);
});
