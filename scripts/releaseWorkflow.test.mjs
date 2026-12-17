// The release workflow (.github/workflows/promote-stable.yml), release E 9.2.9 B3, pinned as text: LiveSlot moves only
// by the flip; the build runs on arm64 and the package's start proof runs before the upload; the flip needs the read
// diff; stable moves only after the autobuild read; no name that is not this repository's is written in it (F-TPL-1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
  // PR-E-21: a flip of the live slot never resets the unknown-host alarm's threshold or turns its actions back off.
  for (const p of ['UnknownHostThreshold', 'UnknownHostActions']) assert.ok(params.includes(p), `${p} is a template parameter`);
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

// The autobuild read, run as the workflow runs it: the step's own `run:` text under bash, with `aws` a shell function
// that answers from the case (a function wins over any CLI on PATH, so nothing here reaches AWS). An app's answer is
// its autobuild value, or `NotFoundException`, `AccessDeniedException` or `ThrottlingException` as the CLI writes it.
const AUTOBUILD_READ = 'Refuse unless every old site app has autobuild off on stable';
const FAKE_AWS = `
aws() {
  case "$2" in
    list-apps)
      if [ -n "\${FAKE_LIST_ERROR:-}" ]; then echo "An error occurred ($FAKE_LIST_ERROR) when calling the ListApps operation: no" >&2; return 254; fi
      echo "$FAKE_APPS" ;;
    get-branch)
      local answer; answer=$(printf '%s\\n' $FAKE_BRANCHES | grep "^$4=" | cut -d= -f2)
      case "$answer" in
        *Exception) echo "An error occurred ($answer) when calling the GetBranch operation: User: arn:aws:sts::invented-account:assumed-role/invented is not authorized" >&2; return 254 ;;
        *) echo "$answer" ;;
      esac ;;
    *) echo "unexpected aws $*" >&2; return 99 ;;
  esac
}
`;
function runAutobuildRead({ apps, branches, listError = '' }) {
  const body = S.get(AUTOBUILD_READ);
  const run = body.split('run: |\n')[1].split('\n').map((l) => l.slice(10)).join('\n');
  const temp = mkdtempSync(path.join(tmpdir(), 'autobuild-read-'));
  try {
    const r = spawnSync('bash', ['-c', FAKE_AWS + run], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        RUNNER_TEMP: temp,
        FRONTDOOR_APP_IDS: 'frontdoor1 frontdoor2',
        FAKE_APPS: apps.join('\t'),
        FAKE_BRANCHES: Object.entries(branches).map(([app, v]) => `${app}=${v}`).join(' '),
        FAKE_LIST_ERROR: listError,
      },
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

test('B2 ALLOW: an app with no stable branch (NotFoundException) is skipped; autobuild off everywhere passes', () => {
  const r = runAutobuildRead({ apps: ['frontdoor1', 'oldone', 'oldtwo', 'frontdoor2'], branches: { oldone: 'False', oldtwo: 'NotFoundException' } });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /old apps with a stable branch: 1; autobuild on: 0/);
});

test('B2 REFUSE: any other get-branch error (AccessDenied, a throttle) stops the step, naming only the error code', () => {
  for (const error of ['AccessDeniedException', 'ThrottlingException']) {
    const r = runAutobuildRead({ apps: ['oldone', 'oldtwo'], branches: { oldone: 'False', oldtwo: error } });
    assert.notEqual(r.status, 0, `${error}: ${r.out}`);
    assert.match(r.out, new RegExp(`::error::reading app oldtwo's stable branch failed \\(${error}\\); stable is not moved`));
    assert.doesNotMatch(r.out, /old apps with a stable branch|arn:aws/, 'stops before the count; never prints the message');
  }
});

test('B2 REFUSE: autobuild on, a failed app list and an empty read each stop the step; the list is read whole', () => {
  assert.notEqual(runAutobuildRead({ apps: ['oldone'], branches: { oldone: 'True' } }).status, 0);
  const listed = runAutobuildRead({ apps: ['oldone'], branches: { oldone: 'False' }, listError: 'ThrottlingException' });
  assert.notEqual(listed.status, 0);
  assert.doesNotMatch(listed.out, /old apps with a stable branch/);
  assert.notEqual(runAutobuildRead({ apps: ['frontdoor1'], branches: {} }).status, 0);
  assert.doesNotMatch(S.get(AUTOBUILD_READ), /--max-items|2>\/dev\/null|echo absent/);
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
