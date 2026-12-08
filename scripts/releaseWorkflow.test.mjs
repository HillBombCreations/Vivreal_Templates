// The release workflow (.github/workflows/promote-stable.yml), release E 9.2.9 B3, pinned as text: LiveSlot moves only
// by the flip; the build runs on arm64 and the package's start proof runs before the upload; the flip needs the read
// diff; stable moves only after the autobuild read; no name that is not this repository's is written in it (F-TPL-1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW = readFileSync(path.join(ROOT, '.github', 'workflows', 'promote-stable.yml'), 'utf8');

/** Each step's text, by its `- name:`. */
function steps(text) {
  const out = new Map();
  const parts = text.split(/\n {6}- (?=name: |uses: )/);
  for (const part of parts.slice(1)) {
    const name = /^name: (.+)$/m.exec(part)?.[1] ?? /^uses: (\S+)/.exec(part)?.[1];
    out.set(name.trim(), part);
  }
  return out;
}

/** Every place the workflow could change LiveSlot: an override, a parameter value, or a deploy that names it. */
function liveSlotWrites(text) {
  return [...steps(text)].flatMap(([name, body]) =>
    [...body.matchAll(/LiveSlot=([a-z$]+)|ParameterKey=LiveSlot,ParameterValue=([^"\s]+)/g)].map((m) => ({ name, value: m[1] ?? m[2] })),
  );
}

const S = steps(WORKFLOW);

test('LiveSlot ALLOW: the flip sets it from the idle slot, on the current template, every other parameter kept', () => {
  const flip = S.get('Flip the live slot (parameter-only, current template)');
  assert.ok(flip);
  assert.match(flip, /if: inputs\.action == 'flip' \|\| inputs\.action == 'flip-back'/);
  assert.match(flip, /--use-previous-template/);
  assert.match(flip, /"ParameterKey=LiveSlot,ParameterValue=\$IDLE"/);
  const template = readFileSync(path.join(ROOT, 'infra', 'vivreal-sites-origin.yaml'), 'utf8');
  const params = [...template.split('\nParameters:\n')[1].split('\nRules:\n')[0].matchAll(/^ {2}([A-Za-z0-9]+):$/gm)].map((m) => m[1]);
  for (const p of params.filter((p) => p !== 'LiveSlot')) assert.match(flip, new RegExp(`\\b${p}\\b`), `${p} is kept by the flip`);
});

test('LiveSlot REFUSE: no build step can move it; the only other write is the first create (blue), and a build that moved it fails', () => {
  const writes = liveSlotWrites(WORKFLOW);
  const outsideFlip = writes.filter((w) => w.name !== 'Flip the live slot (parameter-only, current template)');
  assert.deepEqual(outsideFlip.map((w) => w.value), ['blue']);
  const publish = S.get('Publish the package into the idle slot');
  assert.match(publish, /if \[ "\$LIVE" = none \]; then\n\s+aws cloudformation deploy [^\n]+\\\n[^\n]+\\\n\s+--parameter-overrides LiveSlot=blue/);
  assert.match(publish, /LiveSlot moved during a build/);
  assert.doesNotMatch(publish, /update-stack/);
});

test('flip ALLOW and REFUSE: flip needs a 64-hex diff_sha256; flip-back needs none', () => {
  const flip = S.get('Flip the live slot (parameter-only, current template)');
  assert.match(flip, /if \[ "\$ACTION" = flip \]; then\n\s+\[\[ "\$DIFF_SHA256" =~ \^\[0-9a-f\]\{64\}\$ \]\] \|\| \{ echo "::error::flip needs diff_sha256/);
});

test('build-idle: arm64 runner, the pack (start proof inside) before the upload, the idle slot only', () => {
  assert.match(WORKFLOW, /runs-on: ubuntu-24\.04-arm\n/);
  const names = [...S.keys()];
  const at = (n) => names.indexOf(n);
  assert.ok(at('Build the shared server at the commit') < at('Pack and prove the package (links dereferenced, start proof)'));
  assert.ok(at('Pack and prove the package (links dereferenced, start proof)') < at('Publish the package into the idle slot'));
  assert.match(S.get('Pack and prove the package (links dereferenced, start proof)'), /bash scripts\/pack-origin\.sh "\$GITHUB_SHA"/);
  assert.doesNotMatch(S.get('Build the shared server at the commit'), /VIVREAL_SITE_MODE/);
});

// F286r item 4: with no release named at build, the SDK falls back to AWS_COMMIT_ID at runtime, which the origin
// function does not carry. The build names the commit (next.config.ts sentryReleaseName takes AWS_COMMIT_ID only
// when it is 40 hex, else `git rev-parse HEAD` of the full checkout), so every event of the shared server is filed
// under the commit the slot serves.
test('F286r (4) ALLOW: the shared server build names its release from the commit, on a full checkout', () => {
  assert.match(S.get('Build the shared server at the commit'), /\n {10}AWS_COMMIT_ID: \$\{\{ github\.sha \}\}\n/);
  assert.match(WORKFLOW, /fetch-depth: 0/);
});

test('F286r (4) REFUSE: no other value, and never a branch or a word, is passed as the release', () => {
  const build = S.get('Build the shared server at the commit');
  assert.equal([...build.matchAll(/AWS_COMMIT_ID:/g)].length, 1);
  assert.doesNotMatch(build, /SENTRY_RELEASE|AWS_COMMIT_ID: (?!\$\{\{ github\.sha \}\})/);
});

test('release-frontdoors: stable moves only after the autobuild read, which refuses an empty read', () => {
  const names = [...S.keys()];
  const read = 'Refuse unless every old site app has autobuild off on stable';
  assert.ok(names.indexOf(read) < names.indexOf('Fast-forward stable to the commit'));
  assert.match(S.get(read), /\[ "\$READ" -ge 1 \]/);
  assert.match(S.get(read), /\[ "\$ON" -eq 0 \]/);
  assert.match(S.get('Fast-forward stable to the commit'), /git merge-base --is-ancestor origin\/stable "\$GITHUB_SHA"/);
  assert.match(S.get('Start the two front-door builds pinned to the commit'), /--job-type RELEASE --commit-id "\$GITHUB_SHA"/);
});

test('the refusal of a non-main dispatch comes before the AWS role', () => {
  const names = [...S.keys()];
  assert.equal(names[0], 'Refuse a dispatch from a branch other than main');
  assert.equal(names[1], 'Configure AWS credentials (OIDC, Templates\' release role)');
});

test('F-TPL-1 REFUSE: no secret path, account id, app id or the retired fan-out in the workflow', () => {
  for (const literal of ['vivreal/prod', 'fleet-build.mjs', 'fleet-concurrency', 'demo-catchup', 'TEMPLATES_FLEET_BUILD_ROLE_ARN']) {
    assert.ok(!WORKFLOW.includes(literal), literal);
  }
  assert.doesNotMatch(WORKFLOW, /\b\d{12}\b/);
  assert.doesNotMatch(WORKFLOW, /\bd[0-9a-z]{12,13}\b/, 'an Amplify app id');
  assert.match(WORKFLOW, /concurrency:\n {2}group: templates-release\n {2}cancel-in-progress: false/);
});
