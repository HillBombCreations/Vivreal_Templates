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

/** The pinned engine: 1.108.0, release E fix round (fix-round-r-plan.md 7.5; OWNER-LOOK-1108-APPROVED: F3 a footer column with no link is never drawn, F4 a failed picture hidden in place and a failed logo giving way to the name, F5 the Editorial and Mega header fit, the sign-up popup and gallery as keyboard windows, the pause answer carrying `selling`, the date-line year; registry gitHead 066af1b5, the merge of engine PR #165 whose tree equals fea4254, shasum b9f3b24b). Before it: 1.107.1 on the ORDER-PAUSE side branch (ENGINE-1071-PUBLISH, PAUSE-EXTRAS-1107-1: two paused-shop fixes, a sized item keeps Choose, and the phone buy bar stays with the message and no Call button; registry gitHead 1acdf95a, shasum 6bb31015). Before it: release E's 1.107.0 (ENGINE-1107-PUBLISH-AND-BUMPS: the re-walk's R1 to R6 fixes and the ORDER-PAUSE engine part, which draws nothing without a pause value; registry gitHead 5bd69168, shasum fbf3eb3d), and before that 1.106.3 (TPL-6: WF-ENG's walk fixes, ENG-17's booking results among them; gitHead f353a912), 1.106.0's CONTRAST-GUARD (the readability verdict, the live corrections and the media net that reads a picture's `tone`), 1.106.1 corrects the dock's muted-line record, and 1.106.2 makes the product look check, hasLookProductPage, safe to call on the server. */
const ENGINE_PIN = Object.freeze({
  version: '1.108.0',
  integrity: 'sha512-bgXU/+UglqAnpKxigTyFcr9qNwJ4UA9kQMXrMCaiqhWZ0xV0LWMDJ5Z9BoHlGlutNgK8oS55QN9r48imSJg0jg==',
});

type Manifest = { dependencies?: Record<string, string> };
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

test('ALLOW: package.json and the lockfile pin the engine exactly at the published 1.108.0', () => {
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
