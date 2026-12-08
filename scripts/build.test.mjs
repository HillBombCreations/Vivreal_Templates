/**
 * scripts/build.mjs: the real control flow, with `next build` faked (release E; it replaces
 * build-with-snapshot.test.mjs). TPL-FRONTDOOR-SIZE, F255 items 1 and 2, W-TPL-SIZE, F698.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AMPLIFY_OUTPUT_CAP_BYTES, judgeBuildOutput, main, measureBuildOutput } from './build.mjs';
import { SeedDatingRefusal } from './build-seed-dates.mjs';

const MAP_BODY = 'm'.repeat(40);
const BUILT = ['server/chunks/a.js', 'server/chunks/a.js.map', 'static/chunks/b.js.map', 'cache/kept.js.map', 'trace'];

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vr-build-'));
}

function write(root, rel, body) {
  const p = path.join(root, '.next', ...rel.split('/'));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
}

/** A fake `next build` that writes what Turbopack leaves, and exits with `code`. */
function fakeBuild(code = 0, extra = {}) {
  return async ({ root }) => {
    for (const rel of BUILT) write(root, rel, rel.endsWith('.map') ? MAP_BODY : 'x'.repeat(10));
    for (const [rel, bytes] of Object.entries(extra)) write(root, rel, 'y'.repeat(bytes));
    return code;
  };
}

async function run(root, deps = {}) {
  const logs = [];
  const errors = [];
  const code = await main({
    root,
    env: { VIVREAL_SEED_DATING: 'off' },
    log: (l) => logs.push(l),
    logError: (l) => errors.push(l),
    spawnBuild: fakeBuild(),
    ...deps,
  });
  return { code, logs, errors };
}

function withRoot(fn) {
  return async () => {
    const root = tempRoot();
    try {
      await fn(root);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
}

const exists = (root, rel) => fs.existsSync(path.join(root, '.next', ...rel.split('/')));

test('a failing next build exit code is forwarded, and nothing after it runs (maps and trace are left to debug it)', withRoot(async (root) => {
  const { code, errors } = await run(root, { spawnBuild: fakeBuild(2) });
  assert.equal(code, 2);
  assert.deepEqual(errors, ['build: next build exited 2']);
  assert.ok(exists(root, 'server/chunks/a.js.map') && exists(root, 'trace'));
}));

test('W-TPL-SIZE REFUSE: a good build leaves no .map outside .next/cache, and no .next/trace', withRoot(async (root) => {
  const { code, logs, errors } = await run(root);
  assert.equal(code, 0, errors.join('\n'));
  assert.equal(exists(root, 'server/chunks/a.js.map'), false);
  assert.equal(exists(root, 'static/chunks/b.js.map'), false);
  assert.equal(exists(root, 'trace'), false);
  assert.ok(logs.includes(`source maps: removed 2 files, ${2 * MAP_BODY.length} bytes from the build output`), logs.join('\n'));
  assert.ok(logs.includes('build trace: removed 10 bytes'), logs.join('\n'));
}));

test('W-TPL-SIZE ALLOW: the server code and .next/cache stay', withRoot(async (root) => {
  const { code } = await run(root);
  assert.equal(code, 0);
  assert.ok(exists(root, 'server/chunks/a.js'));
  assert.ok(exists(root, 'cache/kept.js.map'));
}));

test('F255 item 1 REFUSE: a map sweep that fails stops the build naming the error message and its path', withRoot(async (root) => {
  const { code, errors } = await run(root, {
    removeSourceMaps: () => {
      throw Object.assign(new Error('EPERM: operation not permitted, unlink'), { code: 'EPERM', path: '/build/.next/server/x.js.map' });
    },
  });
  assert.equal(code, 1);
  assert.deepEqual(errors, [
    'source maps: FAILED to remove them (EPERM: EPERM: operation not permitted, unlink at /build/.next/server/x.js.map); the previous deployment stays live',
  ]);
}));

const FRONT_DOOR = { VIVREAL_SEED_DATING: 'off', VIVREAL_SITE_MODE: 'fixed' };

test('TPL-FRONTDOOR-SIZE ALLOW: under the cap the build passes and prints its size, the cache not counted', withRoot(async (root) => {
  const { code, logs } = await run(root, { capBytes: 1_000, env: FRONT_DOOR });
  assert.equal(code, 0);
  // a.js (10) only: both maps and the trace are gone, and .next/cache is not counted.
  assert.ok(logs.includes("build size: 10 bytes of Amplify's 1000 (.next without its cache); largest: server 10"), logs.join('\n'));
}));

test('TPL-FRONTDOOR-SIZE REFUSE: over the cap the build STOPS before the upload, naming the largest parts', withRoot(async (root) => {
  const { code, errors } = await run(root, { capBytes: 1_000, env: FRONT_DOOR, spawnBuild: fakeBuild(0, { 'standalone/server.js': 2_000 }) });
  assert.equal(code, 1);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^build size: 2010 bytes of Amplify's 1000 .*largest: standalone 2000, server 10\. STOP: over the output cap/);
}));

test('TPL-FRONTDOOR-SIZE ALLOW: the shared server (no fixed mode) is not held to Amplify\'s cap; it prints its size and passes', withRoot(async (root) => {
  const { code, logs, errors } = await run(root, { capBytes: 1_000, spawnBuild: fakeBuild(0, { 'standalone/server.js': 2_000 }) });
  assert.equal(code, 0, errors.join('\n'));
  assert.ok(logs.includes("build size: 2010 bytes (.next without its cache), the shared server; its package is checked against Lambda's limit by scripts/pack-origin.sh"), logs.join('\n'));
}));

test('TPL-FRONTDOOR-SIZE: the cap is Amplify\'s, and the verdict is strict at the line', () => {
  assert.equal(AMPLIFY_OUTPUT_CAP_BYTES, 230_686_720);
  assert.equal(judgeBuildOutput({ bytes: AMPLIFY_OUTPUT_CAP_BYTES, largest: [] }).ok, true);
  assert.equal(judgeBuildOutput({ bytes: AMPLIFY_OUTPUT_CAP_BYTES + 1, largest: [] }).ok, false);
});

test('measure: a missing .next measures 0', withRoot(async (root) => {
  assert.deepEqual(measureBuildOutput(root), { bytes: 0, largest: [] });
}));

test('F698 REFUSE: a bad seed-dating switch refuses before any build', withRoot(async (root) => {
  let built = false;
  const { code, errors } = await run(root, { env: { VIVREAL_SEED_DATING: 'no' }, spawnBuild: async () => { built = true; return 0; } });
  assert.equal(code, 1);
  assert.equal(built, false);
  assert.match(errors[0], /^build seeds: REFUSED switch VIVREAL_SEED_DATING/);
}));

test('F698 ALLOW: the stamp is the clock read before the build, handed to the dating step', withRoot(async (root) => {
  const order = [];
  let stampSeen = null;
  const { code, errors } = await run(root, {
    env: { VIVREAL_SEED_DATING: 'on' },
    now: () => { order.push('clock'); return Date.UTC(2026, 11, 8, 6, 0, 0); },
    spawnBuild: async (args) => { order.push('build'); return fakeBuild()(args); },
    dateBuildSeeds: ({ stampMs }) => { stampSeen = stampMs; return { dated: 0, total: 0, copies: 0 }; },
  });
  assert.equal(code, 0, errors.join('\n'));
  assert.deepEqual(order, ['clock', 'build']);
  assert.equal(stampSeen, Date.UTC(2026, 11, 8, 6, 0, 0));
}));

test('F698 REFUSE: a dating refusal returns 1 with its build seeds message', withRoot(async (root) => {
  const { code, errors } = await run(root, {
    env: { VIVREAL_SEED_DATING: 'on' },
    dateBuildSeeds: () => { throw new SeedDatingRefusal('missing-meta', '/about'); },
  });
  assert.equal(code, 1);
  assert.match(errors[0], /^build seeds: REFUSED missing-meta .*; the previous deployment stays live$/);
}));
