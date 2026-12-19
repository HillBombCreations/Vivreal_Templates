#!/usr/bin/env node
/**
 * Kept mutations for release E's guards outside consent (Templates #240 review 1 B3): the Sentry network-noise
 * filter, the release workflow's front-door check (N4, PORTAL-AUTOBUILD-SCRIPT, and B2's list-apps read), the autobuild read's front-door proof (PS18-FRONTDOOR-PROOF),
 * fleet-diff's idle-code refusal (N5) and the shared server's redirect origin (FIND-TILE-REFUSED). Their red at the base was a load failure (the module or the step did not
 * exist yet), which is not a red on the assertion; each leg here breaks the guard itself and must turn its named
 * REFUSE test red.
 *
 * Each leg edits one file in a COPY of `src/`, `scripts/`, `infra/`, `.github/workflows/`, `tests/fixtures/` and
 * `package.json` in the system temp folder, so the working tree is never touched. The middleware test imports
 * packages (the site engine, the AWS SDK), so the copy reaches the tree's `node_modules` through one link (a
 * directory junction on Windows), which is unlinked on its own before the folder is removed, and the tree's
 * `node_modules` is checked to still be there. Each test set runs once unmutated (its control, which must be green) and once per leg. A leg
 * is red only when the run loaded, its named test FAILED on an assertion, and it ran the same number of tests as
 * its control. Exit 1 when a control is not green or any leg is not red.
 *
 *   node scripts/guard-mutations.mjs                    every leg
 *   node scripts/guard-mutations.mjs sentry-drops-ours  one, by name
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SENTRY = { file: 'src/lib/sentry/stacklessNetworkError.ts', tests: ['src/lib/sentry/stacklessNetworkError.test.ts'] };
const DOORS = { file: '.github/workflows/promote-stable.yml', tests: ['scripts/releaseWorkflow.test.mjs'] };
const FLEET = { file: 'scripts/fleet-diff.mjs', tests: ['scripts/fleetDiff.test.mjs'] };

/**
 * name: the file and tests, its edits, and the test that must fail. An edit is [find, replace] (find must occur
 * exactly once) or { dropLine } (exactly one line holds the text; that line is removed).
 */
const LEGS = {
  'sentry-drops-ours': {
    ...SENTRY,
    edits: [['return ours ? event : null;', 'return null;']],
    red: 'REFUSE: a network error with one frame of ours is sent',
  },
  'sentry-drops-handled': {
    ...SENTRY,
    edits: [['!isUnhandled(first, hint)', '!true']],
    red: 'REFUSE: a handled network error, and an unhandled error that is not a network error, are sent',
  },
  'front-door-mode-unchecked': {
    ...DOORS,
    edits: [{ dropLine: '[ "$MODE" = fixed ] ||' }],
    red: "N4 REFUSE: a front door in the shared mode (unset, or a branch value over the app's) stops before stable moves, the value unprinted",
  },
  'front-door-repo-unchecked': {
    ...DOORS,
    edits: [{ dropLine: '[ "$(norm "$REPO")" = "$THIS_REPO" ] ||' }],
    red: "PORTAL-AUTOBUILD-SCRIPT REFUSE: a front-door id naming another repository's app is refused before its settings are read or any build starts",
  },
  'front-door-get-app': {
    ...DOORS,
    edits: [[`aws amplify list-apps --query "apps[?appId=='$APP'].repository"`, `aws amplify get-app --app-id "$APP" --query 'app.repository'`]],
    red: 'B2 ALLOW: every aws amplify call in the workflow is one the release role grants (list-apps, get-branch, start-job, get-job, list-jobs)',
  },
  // Templates #240 review 1 pass 2 B1: text output answers per page, so `| [0]` prints None for each page without
  // the app and the step refuses every real release; and the one-line check on what the read printed.
  'front-door-first-of-page': {
    ...DOORS,
    edits: [[`apps[?appId=='$APP'].repository" --output text`, `apps[?appId=='$APP'].repository | [0]" --output text`]],
    red: "N4 ALLOW: both front doors read fixed, from the branch or (branch unset) from the app; one setting read, by name",
  },
  'front-door-any-line-count': {
    ...DOORS,
    edits: [[`if [ "$(printf '%s\\n' "$REPO" | grep -c . || true)" -ne 1 ] || [ "$REPO" = None ]; then`, `if [ "$REPO" = None ] || [ -z "$REPO" ]; then`]],
    red: "B4 REFUSE: two non-empty lines for one id (or none) is not one of this account's apps",
  },
  // PS18-FRONTDOOR-PROOF: the autobuild read passes only on a list that holds both front doors; without that check an
  // empty list, or another account's, would pass with nothing read.
  'autobuild-read-doors-unproven': {
    ...DOORS,
    edits: [{ dropLine: '*) echo "::error::front door $DOOR is not in the app list' }],
    red: 'PS18 REFUSE: an empty list, or one missing either front door, stops the step, whatever else it holds',
  },
  // FIND-TILE-REFUSED: the shared server's redirects on its own origin (stable 532806a's construction).
  'site-redirect-on-server-origin': {
    file: 'src/lib/hosting/gate.ts',
    tests: ['src/previewRedirectHost.test.ts'],
    edits: [['return decision.resolution ? `https://${decision.site.host}` : requestOrigin;', 'return requestOrigin;']],
    red: "FIND-TILE-REFUSED REFUSE: behind the shared front door no redirect names localhost, the server's origin or /_h/",
  },
  'fleet-diff-no-code-refusal': {
    ...FLEET,
    edits: [['if (!CODE_SHA256.test(idleCodeSha256)) {', 'if (false && !CODE_SHA256.test(idleCodeSha256)) {']],
    red: 'N5 REFUSE: a run with no idle CodeSha256, or one not in its form, is refused before any page is read',
  },
};

/** One run of a test set in the copy: whether it loaded, its total, and the names of the tests that failed. */
function run(dir, tests) {
  const args = ['--import', './scripts/aws-test-guard.mjs', '--experimental-strip-types', '--test', ...tests];
  let out = '';
  try {
    out = execFileSync(process.execPath, args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  } catch (err) {
    out = `${err.stdout ?? ''}${err.stderr ?? ''}`;
  }
  const total = Number(/^# tests (\d+)/m.exec(out)?.[1] ?? 0);
  const pass = Number(/^# pass (\d+)/m.exec(out)?.[1] ?? 0);
  const failed = [...out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
  const loaded = !/ERR_MODULE_NOT_FOUND|SyntaxError|ERR_INVALID_TYPESCRIPT_SYNTAX/.test(out) && pass > 0;
  return { loaded, total, failed };
}

function mutate(text, edits, name) {
  let next = text;
  for (const edit of edits) {
    if (Array.isArray(edit)) {
      const [find, replace] = edit;
      const count = next.split(find).length - 1;
      if (count !== 1) throw new Error(`${name}: expected one match of ${find}, found ${count}`);
      next = next.replace(find, () => replace);
    } else {
      const lines = next.split('\n');
      const hits = lines.filter((l) => l.includes(edit.dropLine));
      if (hits.length !== 1) throw new Error(`${name}: expected one line holding ${edit.dropLine}, found ${hits.length}`);
      next = lines.filter((l) => !l.includes(edit.dropLine)).join('\n');
    }
  }
  return next;
}

const only = process.argv[2];
if (only && !LEGS[only]) throw new Error(`no leg named ${only}`);
const names = only ? [only] : Object.keys(LEGS);
const dir = mkdtempSync(path.join(tmpdir(), 'tpl-guard-mutations-'));
let failed = false;
try {
  for (const part of ['src', 'scripts', 'infra', path.join('.github', 'workflows'), path.join('tests', 'fixtures')]) {
    if (existsSync(path.join(ROOT, part))) cpSync(path.join(ROOT, part), path.join(dir, part), { recursive: true });
  }
  cpSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
  symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction');

  const controls = new Map();
  for (const name of names) {
    const key = LEGS[name].tests.join(' ');
    if (controls.has(key)) continue;
    const control = run(dir, LEGS[name].tests);
    const green = control.loaded && control.failed.length === 0 && control.total > 0;
    console.log(`control ${key}: ${green ? 'green' : `NOT GREEN (${control.failed.join(' | ') || 'did not load'})`}, ${control.total} tests`);
    if (!green) failed = true;
    controls.set(key, control);
  }
  for (const name of names) {
    const leg = LEGS[name];
    const file = path.join(dir, leg.file);
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, mutate(original, leg.edits, name));
    let result;
    try {
      result = run(dir, leg.tests);
    } finally {
      writeFileSync(file, original);
    }
    const control = controls.get(leg.tests.join(' '));
    const red = result.loaded && result.total === control.total && result.failed.includes(leg.red);
    const why = !result.loaded ? 'did not load' : result.total !== control.total ? `ran ${result.total} tests, control ${control.total}` : `named test ${result.failed.includes(leg.red) ? 'red' : 'still green'}`;
    console.log(`${name}: ${red ? 'red' : 'NOT RED'} (${why}; ${result.failed.length} failed: ${result.failed.join(' | ')}) ${result.total}/${control.total} tests`);
    if (!red) failed = true;
  }
} finally {
  // The link first, on its own, so removing the folder can never follow it into the tree's own packages.
  if (lstatSync(path.join(dir, 'node_modules'), { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(path.join(dir, 'node_modules'));
  if (!existsSync(path.join(ROOT, 'node_modules', '@hillbombcreations', 'site-renderer', 'package.json'))) {
    throw new Error("the tree's node_modules is missing after the run: stop and check before anything else");
  }
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
