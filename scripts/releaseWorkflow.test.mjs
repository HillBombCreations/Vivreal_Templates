// The release workflow (.github/workflows/promote-stable.yml), release E 9.2.9 B3, pinned as text: LiveSlot moves only
// by the flip; the build runs on arm64 and the package's start proof runs before the upload; the flip needs the read
// diff; stable moves only after the autobuild read; no name that is not this repository's is written in it (F-TPL-1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

// STOP-B6: the slot read, the publish and the flip, run as the workflow runs them (the steps' own `run:` text under
// bash, each step's env from its own `env:` block and the slot step's outputs), with `aws` a shell function answering
// from the case. A stack's parameter reads `None` when absent; a deploy marks the stack made; update-stack records
// the LiveSlot it sets. Nothing here reaches AWS.
const COMMIT = 'c'.repeat(40);
const H = (c) => `${c.repeat(43)}=`;
const READ_SLOT = "Read the stack's live slot";
const PUBLISH = 'Publish the package into the idle slot';
const FLIP = 'Flip the live slot (parameter-only, current template)';
const FAKE_CFN = `
aws() {
  echo "aws $*" >> "$RUNNER_TEMP/calls.log"
  case "$1 $2" in
    "cloudformation describe-stacks")
      if [ -n "\${FAKE_NO_STACK:-}" ] && [ ! -f "$RUNNER_TEMP/made" ]; then
        echo "An error occurred (ValidationError) when calling the DescribeStacks operation: Stack does not exist" >&2; return 254
      fi
      local k var
      for k in LiveSlot BlueCodeSha256 GreenCodeSha256 ArtifactBucket; do
        case "$6" in *"'$k'"*)
          if [ -f "$RUNNER_TEMP/$k" ]; then cat "$RUNNER_TEMP/$k"; return 0; fi
          var="FAKE_$k"
          if [ -n "\${!var+x}" ]; then echo "\${!var}"; else echo None; fi
          return 0 ;;
        esac
      done
      echo "unexpected query $6" >&2; return 99 ;;
    "cloudformation deploy") touch "$RUNNER_TEMP/made" ;;
    "cloudformation update-stack")
      local a
      for a in "$@"; do
        case "$a" in ParameterKey=LiveSlot,ParameterValue=*) echo "\${a#ParameterKey=LiveSlot,ParameterValue=}" > "$RUNNER_TEMP/LiveSlot" ;; esac
      done ;;
    "cloudformation wait") ;;
    "ssm get-parameter") echo "arn:aws:sns:us-east-1:000000000000:invented-topic" ;;
    "s3 cp") ;;
    *) echo "unexpected aws $*" >&2; return 99 ;;
  esac
}
`;

/** A step's env, from its own `env:` block: the slot step's outputs, the dispatch inputs, invented variables. */
function stepEnv(body, outputs, inputs) {
  const block = body.split('\n        env:\n')[1]?.split('\n        run: |\n')[0] ?? '';
  const env = {};
  for (const m of block.matchAll(/^ {10}([A-Z0-9_]+): \$\{\{ (steps\.slot\.outputs|inputs|vars)\.([A-Za-z0-9_]+) \}\}$/gm)) {
    env[m[1]] = m[2] === 'vars' ? `invented-${m[3].toLowerCase()}` : ((m[2] === 'inputs' ? inputs : outputs)[m[3]] ?? '');
  }
  return env;
}

function runStep(name, temp, env) {
  const lines = S.get(name).split('run: |\n')[1].split('\n');
  const end = lines.findIndex((l) => l.trim() !== '' && !l.startsWith(' '.repeat(10)));
  const run = lines.slice(0, end < 0 ? undefined : end).map((l) => l.slice(10)).join('\n');
  const r = spawnSync('bash', ['-c', FAKE_CFN + run], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH, RUNNER_TEMP: temp, GITHUB_SHA: COMMIT, STACK: 'invented-stack',
      GITHUB_OUTPUT: path.join(temp, 'output'), GITHUB_STEP_SUMMARY: path.join(temp, 'summary'), ...env,
    },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

/** The slot read, then the publish (build-idle) or the flip, on one invented stack. */
function release({ action, fakes, code = '', diff = '' }) {
  const temp = mkdtempSync(path.join(tmpdir(), 'release-slots-'));
  try {
    mkdirSync(path.join(temp, 'origin'));
    writeFileSync(path.join(temp, 'origin', `origin-${COMMIT}.sha256`), `${code}\n`);
    const slot = runStep(READ_SLOT, temp, fakes);
    assert.equal(slot.status, 0, slot.out);
    const outputs = Object.fromEntries(readFileSync(path.join(temp, 'output'), 'utf8').trim().split('\n')
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    rmSync(path.join(temp, 'calls.log'), { force: true });
    const name = action === 'build-idle' ? PUBLISH : FLIP;
    const r = runStep(name, temp, { ...fakes, ...stepEnv(S.get(name), outputs, { action, diff_sha256: diff }) });
    const log = path.join(temp, 'calls.log');
    const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    return {
      ...r, outputs,
      writes: calls.filter((c) => /^aws cloudformation (deploy|update-stack) /.test(c)),
      uploads: calls.filter((c) => c.startsWith('aws s3 cp ')),
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

const BOTH_SLOTS = (c) => [`BlueArtifactKey=artifact/${COMMIT}.zip`, `BlueCodeSha256=${H(c)}`, `GreenArtifactKey=artifact/${COMMIT}.zip`, `GreenCodeSha256=${H(c)}`];

test('STOP-B6 ALLOW: a stack with no server (its first slot deploy rolled back) takes the both-slot publish, no create, LiveSlot untouched', () => {
  // The rolled-back stack: blue live, both hashes empty as read, or absent (`None`).
  for (const hashes of [{ FAKE_BlueCodeSha256: '', FAKE_GreenCodeSha256: '' }, {}]) {
    const r = release({ action: 'build-idle', code: H('a'), fakes: { FAKE_LiveSlot: 'blue', FAKE_ArtifactBucket: 'invented-bucket', ...hashes } });
    assert.equal(r.status, 0, r.out);
    assert.equal(r.writes.length, 1, 'one deploy: the stack exists, so no create');
    for (const p of BOTH_SLOTS('a')) assert.ok(r.writes[0].includes(p), `both slots are published: ${p}`);
    assert.doesNotMatch(r.writes[0], /LiveSlot=/);
    assert.equal(r.outputs.live, 'blue');
    assert.equal(r.outputs.first, 'true');
    assert.equal(r.uploads.length, 1);
  }
});

test('STOP-B6 ALLOW: no stack at all creates it (buckets only, blue live), then the both-slot publish', () => {
  const r = release({ action: 'build-idle', code: H('a'), fakes: { FAKE_NO_STACK: '1', FAKE_LiveSlot: 'blue', FAKE_ArtifactBucket: 'invented-bucket' } });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.outputs.live, 'none');
  assert.equal(r.outputs.first, 'true');
  assert.equal(r.writes.length, 2);
  assert.match(r.writes[0], /--parameter-overrides LiveSlot=blue /);
  assert.doesNotMatch(r.writes[0], /ArtifactKey|CodeSha256/);
  for (const p of BOTH_SLOTS('a')) assert.ok(r.writes[1].includes(p), p);
});

test('STOP-B6 REFUSE: a later release writes only the idle slot, and a build whose code equals the live slot\'s is refused before the upload', () => {
  const blueLive = { FAKE_LiveSlot: 'blue', FAKE_BlueCodeSha256: H('a'), FAKE_GreenCodeSha256: H('b'), FAKE_ArtifactBucket: 'invented-bucket' };
  const built = release({ action: 'build-idle', code: H('c'), fakes: blueLive });
  assert.equal(built.status, 0, built.out);
  assert.equal(built.outputs.first, 'false');
  assert.equal(built.writes.length, 1);
  assert.ok(built.writes[0].includes(`GreenArtifactKey=artifact/${COMMIT}.zip GreenCodeSha256=${H('c')} `), built.writes[0]);
  assert.doesNotMatch(built.writes[0], /BlueArtifactKey|BlueCodeSha256|LiveSlot=/);

  for (const [fakes, code, live] of [[blueLive, H('a'), 'blue'], [{ ...blueLive, FAKE_LiveSlot: 'green' }, H('b'), 'green']]) {
    const r = release({ action: 'build-idle', code, fakes });
    assert.notEqual(r.status, 0, r.out);
    assert.ok(r.out.includes(`::error::this build's code equals the live slot's (${live})`), r.out);
    assert.deepEqual([r.writes, r.uploads], [[], []], 'nothing uploaded, nothing deployed');
  }
  // The idle slot's own old code is not the live slot's: allowed.
  const idleSame = release({ action: 'build-idle', code: H('a'), fakes: { ...blueLive, FAKE_LiveSlot: 'green' } });
  assert.equal(idleSame.status, 0, idleSame.out);
  assert.match(idleSame.writes[0], /BlueCodeSha256=/);
});

test('STOP-B6 flip ALLOW and REFUSE: equal slots flip nothing (exit 0, no update); different slots move LiveSlot; no server refuses', () => {
  const diff = 'f'.repeat(64);
  const equal = release({ action: 'flip', diff, fakes: { FAKE_LiveSlot: 'blue', FAKE_BlueCodeSha256: H('a'), FAKE_GreenCodeSha256: H('a') } });
  assert.equal(equal.status, 0, equal.out);
  assert.match(equal.out, /both slots hold the same code; the live alias already serves it, live slot stays blue/);
  assert.deepEqual(equal.writes, [], 'no update-stack');

  const different = release({ action: 'flip', diff, fakes: { FAKE_LiveSlot: 'blue', FAKE_BlueCodeSha256: H('a'), FAKE_GreenCodeSha256: H('b') } });
  assert.equal(different.status, 0, different.out);
  assert.equal(different.writes.length, 1);
  assert.match(different.writes[0], /ParameterKey=LiveSlot,ParameterValue=green /);

  for (const action of ['flip', 'flip-back']) {
    const none = release({ action, diff, fakes: { FAKE_LiveSlot: 'blue', FAKE_BlueCodeSha256: '', FAKE_GreenCodeSha256: '' } });
    assert.notEqual(none.status, 0, none.out);
    assert.match(none.out, /::error::no server yet; run build-idle first/);
    assert.deepEqual(none.writes, []);
  }
});
