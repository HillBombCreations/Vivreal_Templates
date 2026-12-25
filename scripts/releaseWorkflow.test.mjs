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
  // PR-E-21: a flip of the live slot never resets the unknown-host alarm's threshold or turns its actions back off, nor
  // the server's reservation and its alarm (raised on the stack, below).
  for (const p of ['UnknownHostThreshold', 'UnknownHostActions', 'ServerReservedConcurrency', 'ServerConcurrencyAlarmThreshold']) {
    assert.ok(params.includes(p), `${p} is a template parameter`);
  }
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

test('release-frontdoors: stable moves only after the autobuild read, which refuses a read missing a front door', () => {
  const names = [...S.keys()];
  const read = 'Refuse unless every old site app has autobuild off on stable';
  const doors = 'Refuse unless both front doors are this repository\'s apps, built in the fixed mode';
  assert.ok(names.indexOf(read) < names.indexOf(doors));
  assert.ok(names.indexOf(doors) < names.indexOf('Mint GitHub App installation token'));
  assert.ok(names.indexOf(doors) < names.indexOf('Fast-forward stable to the commit'));
  assert.ok(names.indexOf(read) < names.indexOf('Fast-forward stable to the commit'));
  assert.match(S.get(read), /front door \$DOOR is not in the app list/);
  assert.doesNotMatch(S.get(read), /\[ "\$READ" -ge 1 \]/);
  assert.match(S.get(read), /\[ "\$ON" -eq 0 \]/);
  assert.match(S.get('Fast-forward stable to the commit'), /git merge-base --is-ancestor origin\/stable "\$GITHUB_SHA"/);
  assert.match(S.get('Start the two front-door builds pinned to the commit'), /--job-type RELEASE --commit-id "\$GITHUB_SHA"/);
});

// The autobuild read, run as the workflow runs it: the step's own `run:` text under bash, with `aws` a shell function
// that answers from the case (a function wins over any CLI on PATH, so nothing here reaches AWS). An app's answer is
// its autobuild value, or `NotFoundException`, `AccessDeniedException` or `ThrottlingException` as the CLI writes it.
const AUTOBUILD_READ = 'Refuse unless every old site app has autobuild off on stable';
const THIS_REPOSITORY = 'Invented-Org/Invented_Templates';
const THIS_REPO_URL = `https://github.com/${THIS_REPOSITORY}`;
const FAKE_AWS = `
aws() {
  echo "aws $*" >> "$RUNNER_TEMP/calls.log"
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
/** `apps`: an id (built from this repository) or [id, repository as Amplify stores it]. */
function runAutobuildRead({ apps, branches, listError = '', doorIds = 'frontdoor1 frontdoor2' }) {
  // The step's `run:` block only: a comment above the next step belongs to this step's text, and is not its script.
  const lines = S.get(AUTOBUILD_READ).split('run: |\n')[1].split('\n');
  const end = lines.findIndex((l) => l.trim() !== '' && !l.startsWith(' '.repeat(10)));
  const run = lines.slice(0, end < 0 ? undefined : end).map((l) => l.slice(10)).join('\n');
  const temp = mkdtempSync(path.join(tmpdir(), 'autobuild-read-'));
  try {
    const r = spawnSync('bash', ['-c', FAKE_AWS + run], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        RUNNER_TEMP: temp,
        GITHUB_REPOSITORY: THIS_REPOSITORY,
        FRONTDOOR_APP_IDS: doorIds,
        FAKE_APPS: apps.map((a) => (Array.isArray(a) ? a : [a, THIS_REPO_URL]).join('\t')).join('\n'),
        FAKE_BRANCHES: Object.entries(branches).map(([app, v]) => `${app}=${v}`).join(' '),
        FAKE_LIST_ERROR: listError,
      },
    });
    const log = path.join(temp, 'calls.log');
    const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    return { status: r.status, out: `${r.stdout}${r.stderr}`, calls };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

// PROMOTE-STABLE-REPO-FILTER and PORTAL-AUTOBUILD-SCRIPT: the release read its own apps only. The portal's app (another
// repository, autobuild on) was counted, so its build had to be paused by hand for the release.
test('repo filter ALLOW: an app of another repository with autobuild on is skipped, never read; this repository\'s apps count in every spelling', () => {
  const r = runAutobuildRead({
    apps: [['portalapp', 'https://github.com/Invented-Org/Invented_Portal'], 'oldone',
      ['oldtwo', `${THIS_REPO_URL.toLowerCase()}.git`], ['oldthree', `${THIS_REPO_URL}/`], ['unlinked', 'None'], 'frontdoor1', 'frontdoor2'],
    branches: { portalapp: 'True', oldone: 'False', oldtwo: 'False', oldthree: 'False', unlinked: 'True' },
  });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /old apps with a stable branch: 3; autobuild on: 0; apps of another repository skipped: 2/);
  assert.deepEqual(r.calls.filter((c) => /portalapp|unlinked/.test(c)), [], 'no call names the other apps');
});

test('repo filter REFUSE: this repository\'s app with autobuild on still stops the step; a lookalike repository is not this one', () => {
  const on = runAutobuildRead({ apps: [['portalapp', 'https://github.com/Invented-Org/Invented_Portal'], 'oldone', 'frontdoor1', 'frontdoor2'], branches: { portalapp: 'False', oldone: 'True' } });
  assert.notEqual(on.status, 0, on.out);
  assert.match(on.out, /::error::1 old app\(s\) still build on a push to stable/);
  // A lookalike (a fork's address) is another repository: skipped, never read, so its autobuild cannot pass or refuse.
  const fork = runAutobuildRead({ apps: [['lookalike', `${THIS_REPO_URL}-fork`], 'oldone', 'frontdoor1', 'frontdoor2'], branches: { lookalike: 'False', oldone: 'True' } });
  assert.notEqual(fork.status, 0, fork.out);
  assert.match(fork.out, /apps of another repository skipped: 1/);
  assert.deepEqual(fork.calls.filter((c) => /lookalike/.test(c)), []);
});

// PS18-FRONTDOOR-PROOF: since the hosting move deleted the old per-site apps, the true list is the two front doors and
// other repositories' apps, so "at least one app read" refused every release. The proof the list was really read is
// that it holds both front doors; every other app is read (autobuild off) or another repository's, and none builds.
test('PS18 ALLOW: only the two front doors and other repositories\' apps (autobuild on there) pass, nothing read', () => {
  const r = runAutobuildRead({
    apps: ['frontdoor1', ['portalapp', 'https://github.com/Invented-Org/Invented_Portal'], ['lookalike', `${THIS_REPO_URL}-fork`], 'frontdoor2'],
    branches: { portalapp: 'True', lookalike: 'True' },
  });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /old apps with a stable branch: 0; autobuild on: 0; apps of another repository skipped: 2/);
  assert.deepEqual(r.calls.filter((c) => /get-branch/.test(c)), [], 'no app is read: the front doors and other repositories\' apps are skipped');
});

test('PS18 REFUSE: an empty list, or one missing either front door, stops the step, whatever else it holds', () => {
  const cases = {
    empty: { apps: [], missing: 'frontdoor1' },
    'no second door': { apps: ['frontdoor1', 'oldone', ['portalapp', 'https://github.com/Invented-Org/Invented_Portal']], missing: 'frontdoor2' },
    'no first door': { apps: ['oldone', 'frontdoor2'], missing: 'frontdoor1' },
    'another account': { apps: ['someapp', ['portalapp', 'https://github.com/Invented-Org/Invented_Portal']], missing: 'frontdoor1' },
  };
  for (const [name, { apps, missing }] of Object.entries(cases)) {
    const r = runAutobuildRead({ apps, branches: { oldone: 'False', someapp: 'False' } });
    assert.notEqual(r.status, 0, `${name}: ${r.out}`);
    assert.match(r.out, new RegExp(`::error::front door ${missing} is not in the app list`), name);
  }
});

test('PS18 REFUSE: front-door id variables that do not name two different apps stop the step before the list is read', () => {
  for (const doorIds of ['', 'frontdoor1', ' frontdoor1 ', 'frontdoor1 frontdoor1', 'frontdoor1 frontdoor2 frontdoor3']) {
    const r = runAutobuildRead({ apps: ['frontdoor1', 'frontdoor2'], branches: {}, doorIds });
    assert.notEqual(r.status, 0, `${JSON.stringify(doorIds)}: ${r.out}`);
    assert.match(r.out, /::error::the front-door app id variables do not name two apps/);
    assert.deepEqual(r.calls, [], 'refused before any aws call');
  }
});

test('B2 ALLOW: an app with no stable branch (NotFoundException) is skipped; autobuild off everywhere passes', () => {
  const r = runAutobuildRead({ apps: ['frontdoor1', 'oldone', 'oldtwo', 'frontdoor2'], branches: { oldone: 'False', oldtwo: 'NotFoundException' } });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /old apps with a stable branch: 1; autobuild on: 0/);
});

test('B2 REFUSE: any other get-branch error (AccessDenied, a throttle) stops the step, naming only the error code', () => {
  for (const error of ['AccessDeniedException', 'ThrottlingException']) {
    const r = runAutobuildRead({ apps: ['frontdoor1', 'oldone', 'oldtwo', 'frontdoor2'], branches: { oldone: 'False', oldtwo: error } });
    assert.notEqual(r.status, 0, `${error}: ${r.out}`);
    assert.match(r.out, new RegExp(`::error::reading app oldtwo's stable branch failed \\(${error}\\); stable is not moved`));
    assert.doesNotMatch(r.out, /old apps with a stable branch|arn:aws/, 'stops before the count; never prints the message');
  }
});

test('B2 REFUSE: autobuild on, a failed app list and an empty read each stop the step; the list is read whole', () => {
  const on = runAutobuildRead({ apps: ['frontdoor1', 'oldone', 'frontdoor2'], branches: { oldone: 'True' } });
  assert.notEqual(on.status, 0, on.out);
  assert.match(on.out, /::error::1 old app\(s\) still build on a push to stable/);
  const listed = runAutobuildRead({ apps: ['frontdoor1', 'oldone', 'frontdoor2'], branches: { oldone: 'False' }, listError: 'ThrottlingException' });
  assert.notEqual(listed.status, 0);
  assert.doesNotMatch(listed.out, /old apps with a stable branch/);
  assert.notEqual(runAutobuildRead({ apps: [], branches: {} }).status, 0);
  assert.doesNotMatch(S.get(AUTOBUILD_READ), /--max-items|2>\/dev\/null|echo absent/);
});

// PROMOTE-STABLE-CHECKOUT-TOKEN: a kept GITHUB_TOKEN went out ahead of the App token on the push to stable (403).
test('checkout token ALLOW and REFUSE: the release checkout keeps no token; the push names the App token alone', () => {
  const checkout = S.get('Checkout the release commit');
  assert.match(checkout, /\n {10}persist-credentials: false\n/);
  assert.doesNotMatch(WORKFLOW, /persist-credentials: true/);
  const push = S.get('Fast-forward stable to the commit');
  assert.match(push, /git push "https:\/\/x-access-token:\$\{TOKEN\}@github\.com\/\$\{GITHUB_REPOSITORY\}\.git"/);
  assert.match(push, /TOKEN: \$\{\{ steps\.app-token\.outputs\.token \}\}/);
  assert.doesNotMatch(push, /GITHUB_TOKEN|github\.token|extraheader/i);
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
// the LiveSlot it sets. As CloudFormation does, update-stack refuses a parameter the running template does not have
// (FAKE_KEYS, this template's own names unless a case says otherwise). Nothing here reaches AWS.
const TEMPLATE = readFileSync(path.join(ROOT, 'infra', 'vivreal-sites-origin.yaml'), 'utf8');
const TEMPLATE_KEYS = [...TEMPLATE.split('\nParameters:\n')[1].split('\nRules:\n')[0].matchAll(/^ {2}([A-Za-z0-9]+):$/gm)].map((m) => m[1]);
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
      if [ "$6" = 'Stacks[0].Parameters[].ParameterKey' ]; then printf '%s\\n' "$FAKE_KEYS" | tr ' ' '\\t'; return 0; fi
      local k var
      for k in LiveSlot BlueCodeSha256 GreenCodeSha256 ArtifactBucket ServerReservedConcurrency ServerConcurrencyAlarmThreshold; do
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
      local a name
      for a in "$@"; do
        case "$a" in ParameterKey=*)
          name="\${a#ParameterKey=}"; name="\${name%%,*}"
          case " $FAKE_KEYS " in *" $name "*) ;; *)
            echo "An error occurred (ValidationError) when calling the UpdateStack operation: Parameters: [$name] do not exist in the template" >&2; return 254 ;;
          esac ;;
        esac
      done
      for a in "$@"; do
        case "$a" in ParameterKey=LiveSlot,ParameterValue=*) echo "\${a#ParameterKey=LiveSlot,ParameterValue=}" > "$RUNNER_TEMP/LiveSlot" ;; esac
      done ;;
    "cloudformation wait") ;;
    "ssm get-parameter") echo "arn:aws:sns:us-east-1:000000000000:invented-topic" ;;
    "s3 cp") ;;
    "lambda get-function"|"lambda get-account-settings")
      if [ "\${FAKE_DENY:-}" = "$2" ]; then
        echo "An error occurred (AccessDeniedException) when calling the operation: User: arn:aws:sts::invented-account:assumed-role/invented is not authorized" >&2; return 254
      fi
      if [ "$2" = get-function ]; then echo "$FAKE_HELD"; else printf '%s\\n' "$FAKE_ACCOUNT" | tr ' ' '\\t'; fi ;;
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

function runStep(name, temp, env, { text = WORKFLOW, cwd = ROOT } = {}) {
  const lines = steps(text).get(name).split('run: |\n')[1].split('\n');
  const end = lines.findIndex((l) => l.trim() !== '' && !l.startsWith(' '.repeat(10)));
  const run = lines.slice(0, end < 0 ? undefined : end).map((l) => l.slice(10)).join('\n');
  const r = spawnSync('bash', ['-c', FAKE_CFN + run], {
    encoding: 'utf8',
    cwd,
    env: {
      PATH: process.env.PATH, RUNNER_TEMP: temp, GITHUB_SHA: COMMIT, STACK: 'invented-stack', FAKE_KEYS: TEMPLATE_KEYS.join(' '),
      GITHUB_OUTPUT: path.join(temp, 'output'), GITHUB_STEP_SUMMARY: path.join(temp, 'summary'), ...env,
    },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

/** The slot read, then the publish (build-idle) or the flip, on one invented stack. */
function release({ action, fakes, code = '', diff = '', idleCode = '', text = WORKFLOW }) {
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
    const env = stepEnv(steps(text).get(name), outputs, { action, diff_sha256: diff, idle_code_sha256: idleCode });
    const r = runStep(name, temp, { ...fakes, ...env }, { text });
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
  const equal = release({ action: 'flip', diff, idleCode: H('a'), fakes: { FAKE_LiveSlot: 'blue', FAKE_BlueCodeSha256: H('a'), FAKE_GreenCodeSha256: H('a') } });
  assert.equal(equal.status, 0, equal.out);
  assert.match(equal.out, /both slots hold the same code; the live alias already serves it, live slot stays blue/);
  assert.deepEqual(equal.writes, [], 'no update-stack');

  const different = release({ action: 'flip', diff, idleCode: H('b'), fakes: { FAKE_LiveSlot: 'blue', FAKE_BlueCodeSha256: H('a'), FAKE_GreenCodeSha256: H('b') } });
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

// TPL-234-NOTES N4 and PORTAL-AUTOBUILD-SCRIPT: the front-door check, run as the workflow runs it. `list-apps` answers an
// app's repository or its app-level VIVREAL_SITE_MODE (by the query it is asked); `get-branch` its stable branch's.
// `get-app` is refused as the release role refuses it (it grants no amplify:GetApp; Templates #240 review 1 B2), so a
// step that calls it fails here as it would on the first real run. `list-apps` answers as the CLI does in text output
// (review 1 pass 2 B1): the query runs on each of three pages and the app sits on page 2, so a `| [0]` query prints
// None for pages 1 and 3 and a plain one prints nothing for them.
const FRONT_DOORS = 'Refuse unless both front doors are this repository\'s apps, built in the fixed mode';
const FAKE_DOORS = `
aws() {
  echo "aws $*" >> "$RUNNER_TEMP/calls.log"
  local id app="" var="" first="" list="" page present
  case "$*" in
    "amplify get-app "*) echo "An error occurred (AccessDeniedException) when calling the GetApp operation: User: arn:aws:sts::invented-account:assumed-role/invented is not authorized to perform: amplify:GetApp" >&2; return 254 ;;
  esac
  for id in mkt help; do
    case "$*" in
      "amplify list-apps --query apps[?appId=='$id'].repository --output text") app=$id var="FAKE_REPO_$id" list=1 ;;
      "amplify list-apps --query apps[?appId=='$id'].repository | [0] --output text") app=$id var="FAKE_REPO_$id" list=1 first=1 ;;
      "amplify list-apps --query apps[?appId=='$id'].environmentVariables.VIVREAL_SITE_MODE --output text") app=$id var="FAKE_APPMODE_$id" list=1 ;;
      "amplify list-apps --query apps[?appId=='$id'].environmentVariables.VIVREAL_SITE_MODE | [0] --output text") app=$id var="FAKE_APPMODE_$id" list=1 first=1 ;;
      "amplify get-branch --app-id $id --branch-name stable --query branch.environmentVariables.VIVREAL_SITE_MODE --output text") app=$id var="FAKE_BRANCHMODE_$id" ;;
    esac
  done
  [ -n "$var" ] || { echo "unexpected aws $*" >&2; return 99; }
  if [ -n "$list" ]; then
    case "\${!var:-}" in
      *Exception) echo "An error occurred (\${!var}) when calling the ListApps operation: not authorized" >&2; return 254 ;;
    esac
    present="FAKE_REPO_$app"
    for page in 1 2 3; do
      if [ "$page" = 2 ] && [ -n "\${!present:-}" ]; then echo "\${!var:-None}"
      elif [ -n "$first" ]; then echo None
      fi
    done
    return 0
  fi
  case "\${!var:-None}" in
    *Exception) echo "An error occurred (\${!var}) when calling the operation: User: arn:aws:sts::invented-account:assumed-role/invented is not authorized" >&2; return 254 ;;
    *) echo "\${!var:-None}" ;;
  esac
}
`;
function runFrontDoors(fakes) {
  const lines = S.get(FRONT_DOORS).split('run: |\n')[1].split('\n');
  const end = lines.findIndex((l) => l.trim() !== '' && !l.startsWith(' '.repeat(10)));
  const run = lines.slice(0, end < 0 ? undefined : end).map((l) => l.slice(10)).join('\n');
  const temp = mkdtempSync(path.join(tmpdir(), 'front-doors-'));
  try {
    const r = spawnSync('bash', ['-c', FAKE_DOORS + run], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, RUNNER_TEMP: temp, GITHUB_REPOSITORY: THIS_REPOSITORY, MARKETING: 'mkt', HELP: 'help', ...fakes },
    });
    const log = path.join(temp, 'calls.log');
    return { status: r.status, out: `${r.stdout}${r.stderr}`, calls: existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [] };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
const OURS = { FAKE_REPO_mkt: THIS_REPO_URL, FAKE_REPO_help: `${THIS_REPO_URL.toLowerCase()}.git` };

test('N4 ALLOW: both front doors read fixed, from the branch or (branch unset) from the app; one setting read, by name', () => {
  const r = runFrontDoors({ ...OURS, FAKE_BRANCHMODE_mkt: 'fixed', FAKE_APPMODE_help: 'fixed' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /front door mkt: this repository, fixed mode\nfront door help: this repository, fixed mode/);
  assert.equal(r.calls.length, 5, 'help read its branch, then the app-level value');
  for (const c of r.calls) {
    assert.match(c, /^aws amplify (list-apps --query apps\[\?appId=='(mkt|help)'\]\.(repository|environmentVariables\.VIVREAL_SITE_MODE)|get-branch --app-id (mkt|help) --branch-name stable --query branch\.environmentVariables\.VIVREAL_SITE_MODE) --output text$/, c);
  }
  const step = S.get(FRONT_DOORS);
  assert.doesNotMatch(step, /environmentVariables'|environmentVariables\)|keys\(/, 'never the whole settings map');
});

test('N4 REFUSE: a front door in the shared mode (unset, or a branch value over the app\'s) stops before stable moves, the value unprinted', () => {
  for (const fakes of [
    { ...OURS, FAKE_BRANCHMODE_mkt: 'fixed' },
    { ...OURS, FAKE_BRANCHMODE_mkt: 'fixed', FAKE_BRANCHMODE_help: 'shared-secret-looking-value', FAKE_APPMODE_help: 'fixed' },
    { ...OURS, FAKE_BRANCHMODE_mkt: 'fixed', FAKE_BRANCHMODE_help: 'AccessDeniedException' },
  ]) {
    const r = runFrontDoors(fakes);
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /::error::(front door help is not built in the fixed mode \(VIVREAL_SITE_MODE\)|reading front door help's stable branch failed \(AccessDeniedException\)); stable is not moved/);
    assert.doesNotMatch(r.out, /shared-secret-looking-value|arn:aws/);
  }
});

test('PORTAL-AUTOBUILD-SCRIPT REFUSE: a front-door id naming another repository\'s app is refused before its settings are read or any build starts', () => {
  const r = runFrontDoors({ FAKE_REPO_mkt: 'https://github.com/Invented-Org/Invented_Portal', FAKE_BRANCHMODE_mkt: 'fixed', FAKE_REPO_help: THIS_REPO_URL, FAKE_BRANCHMODE_help: 'fixed' });
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /::error::front door mkt is not built from this repository; stable is not moved and no build starts/);
  assert.deepEqual(r.calls, ["aws amplify list-apps --query apps[?appId=='mkt'].repository --output text"]);
  const names = [...S.keys()];
  assert.ok(names.indexOf(FRONT_DOORS) < names.indexOf('Start the two front-door builds pinned to the commit'));
  assert.equal([...WORKFLOW.matchAll(/start-job/g)].length, 1, 'the one start-job, on the two front doors');
});

test('B2 ALLOW: every aws amplify call in the workflow is one the release role grants (list-apps, get-branch, start-job, get-job, list-jobs)', () => {
  const GRANTED = new Set(['list-apps', 'get-branch', 'start-job', 'get-job', 'list-jobs']);
  const verbs = [...WORKFLOW.matchAll(/aws amplify ([a-z-]+)/g)].map((m) => m[1]);
  for (const known of ['list-apps', 'get-branch', 'start-job']) assert.ok(verbs.includes(known), `control: the workflow calls ${known}`);
  assert.deepEqual(verbs.filter((v) => !GRANTED.has(v)), [], 'no amplify call the role refuses (no get-app)');
});

test('B4 ALLOW and REFUSE: list-apps in text output answers per page; the step reads the app on page 2, and no list-apps read in it takes the first of a page', () => {
  const temp = mkdtempSync(path.join(tmpdir(), 'front-doors-'));
  try {
    const page = (query) => spawnSync('bash', ['-c', `${FAKE_DOORS}aws amplify list-apps --query "${query}" --output text`], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, RUNNER_TEMP: temp, FAKE_REPO_mkt: THIS_REPO_URL },
    }).stdout;
    assert.equal(page("apps[?appId=='mkt'].repository | [0]"), `None\n${THIS_REPO_URL}\nNone\n`, 'control: the fake pages as the CLI does');
    assert.equal(page("apps[?appId=='mkt'].repository"), `${THIS_REPO_URL}\n`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  const r = runFrontDoors({ ...OURS, FAKE_BRANCHMODE_mkt: 'fixed', FAKE_APPMODE_help: 'fixed' });
  assert.equal(r.status, 0, r.out);
  const reads = S.get(FRONT_DOORS).split('\n').filter((l) => /aws amplify list-apps/.test(l));
  assert.equal(reads.length, 2, 'control: the repository read and the app-level setting read');
  for (const l of reads) assert.doesNotMatch(l, /\|\s*\[0\][^\n]*--output text/, l.trim());
});

test('B4 REFUSE: two non-empty lines for one id (or none) is not one of this account\'s apps', () => {
  const two = runFrontDoors({ ...OURS, FAKE_REPO_mkt: `${THIS_REPO_URL}\n${THIS_REPO_URL}`, FAKE_BRANCHMODE_mkt: 'fixed', FAKE_BRANCHMODE_help: 'fixed' });
  assert.notEqual(two.status, 0, two.out);
  assert.match(two.out, /::error::front door mkt is not one of this account's apps; stable is not moved/);
  assert.deepEqual(two.calls.filter((c) => /get-branch/.test(c)), [], 'refused before its settings are read');
});

test('B2 REFUSE: the fake answers get-app as the role does; an id that is not an app, or one that names no app, stops before stable moves', () => {
  const temp = mkdtempSync(path.join(tmpdir(), 'front-doors-'));
  try {
    const r = spawnSync('bash', ['-c', `${FAKE_DOORS}aws amplify get-app --app-id mkt --query app.repository --output text`], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, RUNNER_TEMP: temp, FAKE_REPO_mkt: THIS_REPO_URL },
    });
    assert.equal(r.status, 254, 'get-app is refused even for an app the fake knows');
    assert.match(r.stderr, /AccessDeniedException/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  const bad = runFrontDoors({ ...OURS, MARKETING: "mkt'].repository | [0] || apps[0", FAKE_BRANCHMODE_help: 'fixed' });
  assert.notEqual(bad.status, 0, bad.out);
  assert.match(bad.out, /::error::a front-door app id variable is not an app id; stable is not moved/);
  assert.deepEqual(bad.calls, [], 'refused before any read');
  const missing = runFrontDoors({ FAKE_REPO_mkt: THIS_REPO_URL, FAKE_BRANCHMODE_mkt: 'fixed' });
  assert.notEqual(missing.status, 0, missing.out);
  assert.match(missing.out, /::error::front door help is not one of this account's apps; stable is not moved/);
});

// TPL-234-NOTES N5: the flip names the idle code its diff was read against, and refuses unless the idle slot holds it.
test('N5 ALLOW: a flip whose idle_code_sha256 is the idle slot\'s CodeSha256 moves LiveSlot; flip-back needs neither input', () => {
  const diff = 'f'.repeat(64);
  const green = release({ action: 'flip', diff, idleCode: H('b'), fakes: { FAKE_LiveSlot: 'blue', FAKE_BlueCodeSha256: H('a'), FAKE_GreenCodeSha256: H('b') } });
  assert.equal(green.status, 0, green.out);
  assert.match(green.writes[0], /ParameterKey=LiveSlot,ParameterValue=green /);
  const blue = release({ action: 'flip', diff, idleCode: H('a'), fakes: { FAKE_LiveSlot: 'green', FAKE_BlueCodeSha256: H('a'), FAKE_GreenCodeSha256: H('b') } });
  assert.equal(blue.status, 0, blue.out);
  assert.match(blue.writes[0], /ParameterKey=LiveSlot,ParameterValue=blue /);
  const back = release({ action: 'flip-back', fakes: { FAKE_LiveSlot: 'green', FAKE_BlueCodeSha256: H('a'), FAKE_GreenCodeSha256: H('b') } });
  assert.equal(back.status, 0, back.out);
  assert.match(back.writes[0], /ParameterKey=LiveSlot,ParameterValue=blue /);
});

test('N5 REFUSE: a flip with the live slot\'s code, another build\'s, none, or a hex digest is refused before update-stack', () => {
  const diff = 'f'.repeat(64);
  const fakes = { FAKE_LiveSlot: 'blue', FAKE_BlueCodeSha256: H('a'), FAKE_GreenCodeSha256: H('b') };
  for (const [idleCode, words] of [
    [H('a'), /the diff was read against other code than the green slot holds/],
    [H('c'), /the diff was read against other code than the green slot holds/],
    ['', /flip needs idle_code_sha256/],
    ['f'.repeat(64), /flip needs idle_code_sha256/],
  ]) {
    const r = release({ action: 'flip', diff, idleCode, fakes });
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, words);
    assert.deepEqual(r.writes, [], 'no update-stack');
  }
});

// Site-server-capacity T3 (S3, L-E-56): the server's memory is the repository variable SITES_SERVER_MEMORY_MB,
// refused before the build when unset or outside 1,769 to 3,008, and passed to every build-idle deploy explicitly.
// No fallback value anywhere: a default would keep the old 1,024 MB silently.
const MEMORY_GATE = 'Refuse unless the server memory variable is set';
const MEMORY_ENV = /\n {10}SITES_SERVER_MEMORY_MB: \$\{\{ vars\.SITES_SERVER_MEMORY_MB \}\}\n/;

/** Throws unless the workflow text gates build-idle on the memory variable and passes it with no fallback. */
function assertMemoryGate(text) {
  const s = steps(text);
  const names = [...s.keys()];
  const gate = s.get(MEMORY_GATE);
  if (!gate) throw new Error('T3: build-idle has no memory refusal step');
  if (!/\n {8}if: inputs\.action == 'build-idle'\n/.test(gate)) throw new Error('T3: the refusal does not run on build-idle');
  if (!gate.includes('echo "::error::SITES_SERVER_MEMORY_MB must be set (1769 to 3008)"; exit 1')) throw new Error('T3: the refusal does not stop');
  if (!MEMORY_ENV.test(gate)) throw new Error('T3: the refusal does not read the repository variable');
  const build = names.indexOf('Build the shared server at the commit');
  if (build < 0 || names.indexOf(MEMORY_GATE) > build) throw new Error('T3: the refusal comes after the build');
  const publish = s.get('Publish the package into the idle slot');
  if (!publish || !MEMORY_ENV.test(publish)) throw new Error('T3: the publish does not read the repository variable');
  if (!/\n {17}ServerMemorySize="\$SITES_SERVER_MEMORY_MB"\)\n/.test(publish)) throw new Error('T3: the publish does not pass ServerMemorySize');
  if (/\$\{SITES_SERVER_MEMORY_MB:?[-=+][^}]/.test(text)) throw new Error('T3: a fallback value for SITES_SERVER_MEMORY_MB');
  if (/ServerMemorySize=(?!"\$SITES_SERVER_MEMORY_MB")/.test(text)) throw new Error('T3: ServerMemorySize set from anything else');
}

test('T3 ALLOW: build-idle refuses before the build on the variable, and passes ServerMemorySize from it explicitly', () => {
  assert.doesNotThrow(() => assertMemoryGate(WORKFLOW));
  // Every build-idle deploy carries it: the first create and the slot publish alike.
  for (const fakes of [
    { FAKE_NO_STACK: '1', FAKE_LiveSlot: 'blue', FAKE_ArtifactBucket: 'invented-bucket' },
    { FAKE_LiveSlot: 'blue', FAKE_BlueCodeSha256: H('a'), FAKE_GreenCodeSha256: H('b'), FAKE_ArtifactBucket: 'invented-bucket' },
  ]) {
    const r = release({ action: 'build-idle', code: H('c'), fakes });
    assert.equal(r.status, 0, r.out);
    assert.ok(r.writes.length >= 1);
    for (const w of r.writes) assert.ok(w.includes(' ServerMemorySize=invented-sites_server_memory_mb'), w);
  }
});

test('T3 REFUSE: a copy with no refusal step, one that refuses after the build, or one with a fallback value fails', () => {
  const noGate = WORKFLOW.replace(/\n {6}- name: Refuse unless the server memory variable is set\n[\s\S]*?\n(?= {6}# PROMOTE-STABLE-CHECKOUT-TOKEN)/, '\n');
  assert.notEqual(noGate, WORKFLOW, 'control: the step was removed');
  assert.throws(() => assertMemoryGate(noGate), /no memory refusal step/);
  const gateBlock = WORKFLOW.slice(WORKFLOW.indexOf(`      - name: ${MEMORY_GATE}`), WORKFLOW.indexOf('      # PROMOTE-STABLE-CHECKOUT-TOKEN'));
  const late = noGate.replace('      - name: Pack and prove the package', `${gateBlock}      - name: Pack and prove the package`);
  assert.ok(late.includes(MEMORY_GATE) && late.indexOf(MEMORY_GATE) > late.indexOf('Build the shared server at the commit'), 'control: moved after the build');
  assert.throws(() => assertMemoryGate(late), /comes after the build/);
  const fallback = WORKFLOW.replace('ServerMemorySize="$SITES_SERVER_MEMORY_MB"', 'ServerMemorySize="${SITES_SERVER_MEMORY_MB:-1024}"');
  assert.notEqual(fallback, WORKFLOW);
  assert.throws(() => assertMemoryGate(fallback), /T3: /);
  const fallbackGate = WORKFLOW.replace('MB="${SITES_SERVER_MEMORY_MB-}"', 'MB="${SITES_SERVER_MEMORY_MB:-1024}"');
  assert.notEqual(fallbackGate, WORKFLOW);
  assert.throws(() => assertMemoryGate(fallbackGate), /a fallback value/);
  const notPassed = WORKFLOW.replace('\n                 ServerMemorySize="$SITES_SERVER_MEMORY_MB")', ')');
  assert.notEqual(notPassed, WORKFLOW);
  assert.throws(() => assertMemoryGate(notPassed), /does not pass ServerMemorySize/);
});

test('T3 run: the refusal step passes 1769, 2048 and 3008, and stops on unset, empty, out of range or not a whole number', () => {
  const temp = mkdtempSync(path.join(tmpdir(), 'memory-gate-'));
  try {
    for (const mb of ['1769', '2048', '3008']) {
      const r = runStep(MEMORY_GATE, temp, { SITES_SERVER_MEMORY_MB: mb });
      assert.equal(r.status, 0, r.out);
      assert.match(r.out, new RegExp(`server memory: ${mb} MB`));
    }
    for (const mb of [undefined, '', '1024', '1768', '3009', '10240', '02048', '2048MB', 'abc', ' 2048', '2048.0']) {
      const r = runStep(MEMORY_GATE, temp, mb === undefined ? {} : { SITES_SERVER_MEMORY_MB: mb });
      assert.notEqual(r.status, 0, `${JSON.stringify(mb)}: ${r.out}`);
      assert.match(r.out, /::error::SITES_SERVER_MEMORY_MB must be set \(1769 to 3008\)/, JSON.stringify(mb));
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

// The server's reservation and its alarm's threshold are stack parameters: the rise (100 and 80 to 400 and 320, once the
// account limit is raised) is one parameter update on the running stack. A later release never puts them back.
const CAPACITY = ['ServerReservedConcurrency', 'ServerConcurrencyAlarmThreshold'];
const DEFAULTS = { ServerReservedConcurrency: '100', ServerConcurrencyAlarmThreshold: '80' };
const RAISED = { ServerReservedConcurrency: '400', ServerConcurrencyAlarmThreshold: '320' };
const TWO_SLOTS = { FAKE_LiveSlot: 'blue', FAKE_BlueCodeSha256: H('a'), FAKE_GreenCodeSha256: H('b'), FAKE_ArtifactBucket: 'invented-bucket' };

/**
 * The two numbers a stack holds after the writes, as CloudFormation applies them: `deploy` keeps a parameter it is not
 * given; `update-stack` puts one it is not given back to its default, and keeps one named with UsePreviousValue.
 */
function capacityAfter(held, writes) {
  const values = { ...held };
  for (const w of writes) {
    for (const p of CAPACITY) {
      if (w.startsWith('aws cloudformation deploy ')) {
        const given = new RegExp(` ${p}=(\\S+)`).exec(w);
        if (given) values[p] = given[1];
      } else if (!w.includes(`ParameterKey=${p},UsePreviousValue=true`)) {
        values[p] = new RegExp(`ParameterKey=${p},ParameterValue=(\\S+)`).exec(w)?.[1] ?? DEFAULTS[p];
      }
    }
  }
  return values;
}

/** Throws unless a raised stack still reads 400 and 320 after a build-idle, a flip and a flip-back of this workflow. */
function assertKeepsRaised(text) {
  for (const [action, more] of [['build-idle', { code: H('c') }], ['flip', { diff: 'f'.repeat(64), idleCode: H('b') }], ['flip-back', {}]]) {
    const r = release({ action, fakes: TWO_SLOTS, text, ...more });
    assert.equal(r.status, 0, `${action}: ${r.out}`);
    assert.equal(r.writes.length, 1, `${action} writes the stack once`);
    const after = capacityAfter(RAISED, r.writes);
    for (const p of CAPACITY) if (after[p] !== RAISED[p]) throw new Error(`${action} moves ${p} from ${RAISED[p]} to ${after[p]}`);
  }
}

test('reservation ALLOW: a raised stack (400 and 320) keeps both numbers through build-idle, flip and flip-back', () => {
  assert.doesNotThrow(() => assertKeepsRaised(WORKFLOW));
});

test('reservation REFUSE: a flip whose list drops either number, or a build that passes one, puts it back and fails', () => {
  for (const p of CAPACITY) {
    const dropped = WORKFLOW.replace(new RegExp(`(\\n {10}for P in [\\s\\S]*?) ${p}\\b`), '$1');
    assert.notEqual(dropped, WORKFLOW, `control: ${p} is in the flip's list`);
    assert.throws(() => assertKeepsRaised(dropped), new RegExp(`flip moves ${p} from ${RAISED[p]} to ${DEFAULTS[p]}`));
    const passed = WORKFLOW.replace('NAMES=(EdgeSecretId=', `NAMES=(${p}=${DEFAULTS[p]} EdgeSecretId=`);
    assert.notEqual(passed, WORKFLOW, 'control: the publish has its list');
    assert.throws(() => assertKeepsRaised(passed), new RegExp(`build-idle moves ${p} from ${RAISED[p]} to ${DEFAULTS[p]}`));
  }
});

// Between the merge that adds a parameter and the first build-idle, the running template does not have its name yet, and
// update-stack refuses a name it does not have. A flip-back must still work then: it is the way back for live sites.
test('reservation ALLOW: a flip-back on a stack whose template has neither name yet still moves LiveSlot, keeping the rest', () => {
  const keys = TEMPLATE_KEYS.filter((k) => !CAPACITY.includes(k));
  const r = release({ action: 'flip-back', fakes: { ...TWO_SLOTS, FAKE_KEYS: keys.join(' ') } });
  assert.equal(r.status, 0, r.out);
  assert.match(r.writes[0], /ParameterKey=LiveSlot,ParameterValue=green /);
  for (const k of keys.filter((k) => k !== 'LiveSlot')) assert.ok(r.writes[0].includes(`ParameterKey=${k},UsePreviousValue=true`), k);
  for (const k of CAPACITY) assert.ok(!r.writes[0].includes(k), k);
});

test('reservation REFUSE: the same stack refuses a flip that names every parameter without reading what it has', () => {
  const keys = TEMPLATE_KEYS.filter((k) => !CAPACITY.includes(k));
  const blind = WORKFLOW.replace('case "$HAS" in *" $P "*)', 'case "$HAS" in *)');
  assert.notEqual(blind, WORKFLOW, 'control: the flip reads the names the stack has');
  const r = release({ action: 'flip-back', fakes: { ...TWO_SLOTS, FAKE_KEYS: keys.join(' ') }, text: blind });
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /\(ValidationError\).*do not exist in the template/);
});

// The release refuses, before it builds, a reservation the account cannot hold (AWS keeps 100 unreserved) and an alarm
// that could not ring before the throttle. The two numbers are the running stack's, or the template's defaults on a
// stack that has none yet. What the account has free (its unreserved pool plus what this server holds now) is read only
// when the number asked is above the one held: the release role may not read it, and an equal or lower number takes
// nothing new from the account.
const RESERVATION_GATE = 'Refuse a server reservation the account cannot hold';
function runReservationGate(fakes, { live = 'blue', first = 'false', template = TEMPLATE } = {}) {
  const temp = mkdtempSync(path.join(tmpdir(), 'reservation-gate-'));
  try {
    mkdirSync(path.join(temp, 'infra'));
    writeFileSync(path.join(temp, 'infra', 'vivreal-sites-origin.yaml'), template);
    const env = stepEnv(S.get(RESERVATION_GATE), { live, first }, {});
    const r = runStep(RESERVATION_GATE, temp, { FAKE_HELD: '100', FAKE_ACCOUNT: '1000 384', ...fakes, ...env }, { cwd: temp });
    const calls = existsSync(path.join(temp, 'calls.log')) ? readFileSync(path.join(temp, 'calls.log'), 'utf8').split('\n') : [];
    return { ...r, accountReads: calls.filter((c) => c.startsWith('aws lambda get-account-settings ')).length };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
const stackHolds = (reserved, alarm) => ({ FAKE_ServerReservedConcurrency: reserved, FAKE_ServerConcurrencyAlarmThreshold: alarm });

test('reservation gate ALLOW: it runs on build-idle, after the checkout it reads the defaults from and before anything is built', () => {
  const names = [...S.keys()];
  const at = names.indexOf(RESERVATION_GATE);
  assert.ok(at > names.indexOf('Checkout the release commit'), 'after the checkout');
  assert.ok(at < names.indexOf('Install') && at < names.indexOf('Build the shared server at the commit'), 'before the build');
  assert.match(S.get(RESERVATION_GATE), /\n {8}if: inputs\.action == 'build-idle'\n/);
});

test('reservation gate ALLOW: today\'s 100 and 80, a raise the account can hold, and the last number that leaves 100', () => {
  for (const [what, fakes, options, words] of [
    ['no stack yet', { FAKE_NO_STACK: '1', FAKE_DENY: 'get-function', FAKE_ACCOUNT: '1000 484' }, { live: 'none', first: 'true' }, /server reservation: 100 of 1000, alarm at 80, 384 left/],
    ['400 and 320 once the limit is 2,000', { ...stackHolds('400', '320'), FAKE_ACCOUNT: '2000 1384' }, {}, /server reservation: 400 of 2000, alarm at 320, 1084 left/],
    ['the last number that leaves 100', { ...stackHolds('384', '300') }, {}, /server reservation: 384 of 1000, alarm at 300, 100 left/],
    ['one above the number held', { ...stackHolds('101', '99') }, {}, /server reservation: 101 of 1000, alarm at 99, 383 left/],
    ['a server that holds no reservation of its own now', { FAKE_HELD: 'None', FAKE_ACCOUNT: '1000 484' }, {}, /100 of 1000, alarm at 80, 384 left/],
  ]) {
    const r = runReservationGate(fakes, options);
    assert.equal(r.status, 0, `${what}: ${r.out}`);
    assert.match(r.out, words, what);
    assert.equal(r.accountReads, 1, `${what}: a number above the one held reads the account`);
  }
});

test('reservation gate ALLOW: a number the server already holds, or a lower one, never asks for the account\'s limit', () => {
  for (const [what, fakes, words] of [
    ['the template\'s 100 and 80, 100 held', {}, /server reservation: 100, alarm at 80, no more than the 100 it holds/],
    ['the stack\'s 100, an alarm one below it', stackHolds('100', '99'), /server reservation: 100, alarm at 99, no more than the 100/],
    ['400 kept by the release after the raise', { ...stackHolds('400', '320'), FAKE_HELD: '400' }, /server reservation: 400, alarm at 320, no more than the 400/],
    ['a lower number', { ...stackHolds('100', '80'), FAKE_HELD: '400' }, /server reservation: 100, alarm at 80, no more than the 400/],
  ]) {
    const r = runReservationGate({ ...fakes, FAKE_DENY: 'get-account-settings' });
    assert.equal(r.status, 0, `${what}: ${r.out}`);
    assert.match(r.out, words, what);
    assert.equal(r.accountReads, 0, what);
  }
});

test('reservation gate REFUSE: a number above the one held, when the account read is denied', () => {
  for (const [what, fakes, options] of [
    ['400 asked, 100 held', stackHolds('400', '320'), {}],
    ['one above the number held', stackHolds('101', '80'), {}],
    ['100 asked, none held', { FAKE_HELD: 'None' }, {}],
    ['100 asked, no server yet', { FAKE_NO_STACK: '1' }, { live: 'none', first: 'true' }],
  ]) {
    const r = runReservationGate({ ...fakes, FAKE_DENY: 'get-account-settings' }, options);
    assert.notEqual(r.status, 0, `${what}: ${r.out}`);
    assert.match(r.out, /::error::reading the account's concurrency limit failed \(AccessDeniedException\); nothing is built/, what);
    assert.doesNotMatch(r.out, /arn:aws|server reservation:/);
    assert.equal(r.accountReads, 1, what);
  }
});

test('reservation gate REFUSE: a template that says 400 while the limit is 1,000, and any number that leaves under 100', () => {
  const says400 = TEMPLATE.replace('  ServerReservedConcurrency:\n    Type: Number\n    Default: 100\n', '  ServerReservedConcurrency:\n    Type: Number\n    Default: 400\n');
  assert.notEqual(says400, TEMPLATE, 'control: the default is 400 in the copy');
  const byTemplate = runReservationGate({}, { template: says400 });
  assert.notEqual(byTemplate.status, 0, byTemplate.out);
  assert.match(byTemplate.out, /::error::ServerReservedConcurrency 400 leaves 84 of the account's 1000 unreserved, under the 100 AWS keeps; nothing is built/);
  for (const [reserved, account, left] of [['400', '1000 384', 84], ['385', '1000 384', 99], ['900', '1500 884', 84], ['2000', '2000 1384', -516]]) {
    const r = runReservationGate({ ...stackHolds(reserved, '80'), FAKE_ACCOUNT: account });
    assert.notEqual(r.status, 0, `${reserved}: ${r.out}`);
    assert.ok(r.out.includes(`::error::ServerReservedConcurrency ${reserved} leaves ${left} of the account's ${account.split(' ')[0]} unreserved`), r.out);
  }
});

test('reservation gate REFUSE: an alarm threshold at or above the reserved number', () => {
  for (const [reserved, alarm] of [['100', '100'], ['100', '320'], ['300', '300']]) {
    const r = runReservationGate(stackHolds(reserved, alarm));
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, new RegExp(`::error::ServerConcurrencyAlarmThreshold ${alarm} is not below ServerReservedConcurrency ${reserved}`));
  }
});

test('reservation gate REFUSE: a read that fails or answers no number stops it, and its message is never printed', () => {
  const noHeld = runReservationGate({ FAKE_DENY: 'get-function' });
  assert.notEqual(noHeld.status, 0, noHeld.out);
  assert.match(noHeld.out, /::error::reading the server's reservation failed \(AccessDeniedException\); nothing is built/);
  assert.doesNotMatch(noHeld.out, /arn:aws|server reservation:/);
  const noStack = runReservationGate({ FAKE_NO_STACK: '1' });
  assert.notEqual(noStack.status, 0, noStack.out);
  assert.match(noStack.out, /::error::reading ServerReservedConcurrency failed \(ValidationError\)/);
  for (const [what, fakes, options] of [
    ['an empty account answer', { ...stackHolds('400', '320'), FAKE_ACCOUNT: '' }, {}],
    ['half an account answer', { ...stackHolds('400', '320'), FAKE_ACCOUNT: '1000' }, {}],
    ['a word for the held number', { FAKE_HELD: 'lots' }, {}],
    ['a word for the number asked', stackHolds('lots', '80'), {}],
    ['a word for the alarm', stackHolds('100', 'lots'), {}],
    ['no default in the template', {}, { template: TEMPLATE.replace('  ServerReservedConcurrency:\n', '  SomethingElse:\n') }],
  ]) {
    const r = runReservationGate(fakes, options);
    assert.notEqual(r.status, 0, `${what}: ${r.out}`);
    assert.match(r.out, /::error::[^\n]+ is not a whole number; nothing is built/, what);
  }
});
