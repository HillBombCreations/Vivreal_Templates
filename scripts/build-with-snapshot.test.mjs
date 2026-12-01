/**
 * scripts/build-with-snapshot.mjs (site-first-read-fallback plan, Change 6):
 * T11, T12, the build half of T14 and T15, the secret sweep, and one leg that
 * runs the REAL recorder, fill pass, wrapper and runtime floor together.
 *
 * Every test runs the wrapper's real `main()` against a real temp directory;
 * only `next build` (spawnBuild), the preflight network read and the clock
 * are injected.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  main,
  decideForceFloor,
  SNAPSHOT_FILE_NAME,
  SNAPSHOT_VERSION,
  RECORD_DIR_ENV,
  FORCE_FLOOR_ENV,
  trimToBudget,
} from './build-with-snapshot.mjs';
import { PRERENDER_FAIL_BYTES } from './build-size-guard.mjs';
import * as tsConstants from '../src/lib/api/snapshot/constants.ts';
import { createSnapshotRecorder } from '../src/lib/api/snapshot/recorder.ts';
import { fillSnapshotAtBuild } from '../src/lib/api/snapshot/fill.ts';
import { createSnapshotFloor } from '../src/lib/api/snapshot/floor.ts';
import { readSnapshotFile, readSnapshotHead, statSnapshotFile, hashSnapshotPath } from '../src/lib/api/snapshot/snapshotFile.ts';
import { collectionObjectsPath, siteDetailsPath } from '../src/lib/api/readPaths.ts';

const SITE = '6900a3f732b0727413c502b7';
const QA = tsConstants.FORCE_FLOOR_SITE_IDS[0];
const API_KEY = 'k'.repeat(24) + 'API-KEY-VALUE';
const MENU = collectionObjectsPath('menu', { limit: 100 });
const SOLD = collectionObjectsPath('resale', { limit: 100 });
const SHELL = { name: 'Floor Cafe', siteDetails: { values: { name: 'Floor Cafe' } } };

const okFetch = async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: SHELL }) });
const downFetch = async () => {
  throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
};

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'snapshot-wrap-'));
  fs.mkdirSync(path.join(root, '.next', 'standalone'), { recursive: true });
  return root;
}

function manifestFor(siteId, extra = {}) {
  return {
    version: 1,
    siteId,
    siteDetailsKey: siteDetailsPath(siteId),
    expectedKeys: [siteDetailsPath(siteId), MENU],
    excludedCollectionIds: [],
    paymentsProviderTypes: ['stripe', 'square'],
    forceFloorSiteIds: [...tsConstants.FORCE_FLOOR_SITE_IDS],
    ...extra,
  };
}

/**
 * F698: the stored pages a build leaves, one listed at 300 and one at false, in
 * both server copies, so the seed dating step has a real tree to date.
 */
function writeStoredPages(root) {
  fs.writeFileSync(path.join(root, '.next', 'prerender-manifest.json'), JSON.stringify({ routes: { '/about': { initialRevalidateSeconds: 300 }, '/_not-found': { initialRevalidateSeconds: false } } }));
  for (const app of [path.join(root, '.next', 'server', 'app'), path.join(root, '.next', 'standalone', '.next', 'server', 'app')]) {
    fs.mkdirSync(app, { recursive: true });
    fs.writeFileSync(path.join(app, 'about.meta'), JSON.stringify({ headers: { 'x-next-cache-tags': '_N_T_/about' } }));
    fs.writeFileSync(path.join(app, '_not-found.meta'), JSON.stringify({ status: 404 }));
  }
}

/** A fake `next build` that writes what the recorder and fill pass would have. */
function fakeBuild({ siteId = SITE, entries, manifest, code = 0, storedPages = true }) {
  return async ({ root, env, recordDir }) => {
    assert.equal(env[RECORD_DIR_ENV], recordDir, 'the build is spawned with the record directory set');
    if (code === 0 && storedPages) writeStoredPages(root);
    let n = 0;
    for (const [p, data] of Object.entries(entries ?? { [siteDetailsPath(siteId)]: SHELL, [MENU]: { items: [] } })) {
      fs.writeFileSync(path.join(recordDir, `shard-1-0-aaaa-${(n += 1)}.json`), JSON.stringify({ path: p, data }));
    }
    if (manifest !== null) fs.writeFileSync(path.join(recordDir, 'manifest-1-0-aaaa-1.json'), JSON.stringify(manifest ?? manifestFor(siteId)));
    return code;
  };
}

async function run(root, overrides = {}) {
  const logs = [];
  const errors = [];
  const code = await main({
    root,
    env: { SITE_ID: SITE, API_KEY, NEXT_PUBLIC_CLIENT_API: 'http://stub', ...(overrides.env ?? {}) },
    fetchImpl: overrides.fetchImpl ?? okFetch,
    sleep: async () => {},
    spawnBuild: overrides.spawnBuild ?? fakeBuild({}),
    now: overrides.now ?? (() => Date.UTC(2026, 9, 24, 1, 23, 45)),
    commit: 'abc1234',
    outputPaths: overrides.outputPaths,
    removeSourceMaps: overrides.removeSourceMaps,
    dateBuildSeeds: overrides.dateBuildSeeds,
    log: (l) => logs.push(l),
    logError: (l) => errors.push(l),
  });
  return { code, logs, errors };
}

const files = (root) => [
  path.join(root, '.next', 'server', 'app', SNAPSHOT_FILE_NAME),
  path.join(root, '.next', 'standalone', '.next', 'server', 'app', SNAPSHOT_FILE_NAME),
];
const sha = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');

test('the wrapper constants are the TypeScript ones (one value, two languages)', () => {
  assert.equal(SNAPSHOT_FILE_NAME, tsConstants.SNAPSHOT_FILE_NAME);
  assert.equal(SNAPSHOT_VERSION, tsConstants.SNAPSHOT_VERSION);
  assert.equal(RECORD_DIR_ENV, tsConstants.RECORD_DIR_ENV);
});

test('T11 ALLOW: a good build writes byte-identical files to both locations and prints the snapshot line', async () => {
  const root = tempRoot();
  try {
    const { code, logs } = await run(root);
    assert.equal(code, 0);
    const [server, standalone] = files(root);
    assert.equal(sha(server), sha(standalone));
    const written = JSON.parse(fs.readFileSync(server, 'utf8'));
    assert.equal(written.siteId, SITE);
    assert.equal(written.forceFloor, false);
    assert.deepEqual(Object.keys(written).slice(0, 6), ['version', 'siteId', 'builtAt', 'commit', 'forceFloor', 'excludedCollectionIds']);
    const line = logs.find((l) => l.startsWith('site snapshot: 2 entries'));
    assert.match(line, /^site snapshot: 2 entries, \d+ bytes, siteDetails ok, snapshot_uncovered: 0 /);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('T11 REFUSE: the preflight fails, so next build is never started', async () => {
  const root = tempRoot();
  let built = false;
  try {
    const { code, errors } = await run(root, {
      fetchImpl: downFetch,
      spawnBuild: async () => {
        built = true;
        return 0;
      },
    });
    assert.equal(code, 1);
    assert.equal(built, false);
    assert.match(errors[0], /preflight FAILED \(network \(ECONNREFUSED\)\)/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('T11 REFUSE: a preflight answer with empty values fails too', async () => {
  const root = tempRoot();
  try {
    const emptyValues = async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: { siteDetails: { values: {} } } }) });
    assert.equal((await run(root, { fetchImpl: emptyValues })).code, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

for (const [name, entries, check] of [
  ['no siteDetails entry', { [MENU]: { items: [] } }, 'site-details'],
  ['siteDetails with values: {}', { [siteDetailsPath(SITE)]: { siteDetails: { values: {} } } }, 'site-details'],
  ['a planted API_KEY value', { [siteDetailsPath(SITE)]: { ...SHELL, leaked: `x${API_KEY}x` } }, 'secret-value'],
  ['an AWS access key id', { [siteDetailsPath(SITE)]: { ...SHELL, note: 'AKIAABCDEFGHIJKLMNOP' } }, 'secret-pattern'],
  ['a provider-product key', { [siteDetailsPath(SITE)]: SHELL, '/tenant/integrationObjects?limit=100&type=stripe': { items: [] } }, 'provider-product'],
]) {
  test(`T11 REFUSE: ${name} fails the build, naming the check and never the value`, async () => {
    const root = tempRoot();
    try {
      const { code, errors } = await run(root, { spawnBuild: fakeBuild({ entries }) });
      assert.equal(code, 1);
      assert.match(errors.join('\n'), new RegExp(`REFUSED \\(${check}\\)`));
      assert.ok(!errors.join('\n').includes(API_KEY), 'the secret value is never printed');
      assert.ok(!errors.join('\n').includes('AKIAABCDEFGHIJKLMNOP'));
      assert.equal(fs.existsSync(files(root)[0]), false, 'nothing is written');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

/*
 * The secret sweep matches key-SHAPED strings only. help.vivreal.io's Stripe
 * articles say "It starts with `rk_live_`" in prose, and the bare-prefix
 * patterns refused its production build (stripe-live-restricted). The keys
 * below are assembled with join() so no full key literal sits in the source.
 */
const fakeKey = (prefix, body) => [prefix, body].join('_');
const KEY_BODY = 'AbCdEfGhIjKlMnOpQrStUvWx';

for (const [name, note] of [
  ['an article naming the rk_live_ prefix in a code span', 'Paste your restricted key. It starts with `rk_live_`.'],
  ['an article naming the sk_live_ prefix with an ellipsis', 'Never share a secret key (sk_live_...) with anyone.'],
  ['an article naming the whsec_ prefix in prose', 'Your signing secret begins with whsec_ and lives in Stripe.'],
  ['an article naming every prefix in code spans', '`sk_live_`, `rk_live_` and `whsec_` keys stay in Stripe.'],
  ['a short non-key after a prefix', 'whsec_abc and rk_live_test are not keys.'],
  ['an article naming a PEM header in prose', 'A certificate file starts with -----BEGIN and ends with -----END.'],
]) {
  test(`secret sweep REFUSE (no false positive): ${name} does not fail the build`, async () => {
    const root = tempRoot();
    try {
      const entries = {
        [siteDetailsPath(SITE)]: SHELL,
        [MENU]: { items: [{ title: 'Connect Stripe', body: note }] },
      };
      const { code, errors } = await run(root, { spawnBuild: fakeBuild({ entries }) });
      assert.deepEqual(errors, []);
      assert.equal(code, 0);
      assert.equal(fs.existsSync(files(root)[0]), true, 'the snapshot is written');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

for (const [name, secret, check] of [
  ['stripe-live-secret', fakeKey('sk_live', KEY_BODY), 'stripe-live-secret'],
  ['stripe-live-restricted', fakeKey('rk_live', KEY_BODY), 'stripe-live-restricted'],
  ['webhook-signing-secret (Stripe dashboard shape)', fakeKey('whsec', KEY_BODY + '12345678'), 'webhook-signing-secret'],
  ['webhook-signing-secret (base64 shape)', fakeKey('whsec', 'MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'), 'webhook-signing-secret'],
  ['pem-block', ['-----BEGIN', 'PRIVATE KEY-----'].join(' ') + '\nMIIEvQ', 'pem-block'],
]) {
  test(`secret sweep ALLOW (refused): a real-shaped ${name} in a collection item fails the build`, async () => {
    const root = tempRoot();
    try {
      const entries = {
        [siteDetailsPath(SITE)]: SHELL,
        [MENU]: { items: [{ title: 'Oops', body: `Use ${secret} here.` }] },
      };
      const { code, errors } = await run(root, { spawnBuild: fakeBuild({ entries }) });
      assert.equal(code, 1);
      assert.match(errors.join('\n'), new RegExp(`REFUSED \\(secret-pattern\\): ${check}$`, 'm'));
      assert.ok(!errors.join('\n').includes(secret), 'the key is never printed');
      assert.equal(fs.existsSync(files(root)[0]), false, 'nothing is written');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

/*
 * T-123 item 7 (F123, release B; review-5 note 1): Stripe test keys and AWS
 * temporary key ids. Named the usual way round here: REFUSE is a refused
 * build, ALLOW a build that passes.
 */
for (const [name, secret, check] of [
  ['a real-shaped Stripe test secret key', fakeKey('sk_test', KEY_BODY), 'stripe-test-secret'],
  ['a real-shaped Stripe test restricted key', fakeKey('rk_test', KEY_BODY), 'stripe-test-restricted'],
  ['an AWS temporary key id', ['AS', 'IA', 'QWERTYUIOP123456'].join(''), 'aws-temporary-key-id'],
]) {
  test(`[T-123 item 7 REFUSE] ${name} in a collection item fails the build, unprinted`, async () => {
    const root = tempRoot();
    try {
      const entries = {
        [siteDetailsPath(SITE)]: SHELL,
        [MENU]: { items: [{ title: 'Oops', body: `Use ${secret} here.` }] },
      };
      const { code, errors } = await run(root, { spawnBuild: fakeBuild({ entries }) });
      assert.equal(code, 1);
      assert.match(errors.join('\n'), new RegExp(`REFUSED \\(secret-pattern\\): ${check}$`, 'm'));
      assert.ok(!errors.join('\n').includes(secret), 'the key is never printed');
      assert.equal(fs.existsSync(files(root)[0]), false, 'nothing is written');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

for (const [name, note] of [
  ['the help article sentence naming the rk_test_ prefix', 'Use a test key (one that starts with `rk_test_`) while you try it out.'],
  ['both test prefixes in code spans', 'It starts with `sk_` or `rk_test_`, never `sk_test_...` in a live shop.'],
  ['an all-caps run that only starts with ASIA', 'ASIAPACIFICFOODFESTIVAL2026 tickets on sale now.'],
  ['a short id after ASIA', 'Shipping zone ASIA12 opens in May.'],
]) {
  test(`[T-123 item 7 ALLOW] ${name} does not fail the build`, async () => {
    const root = tempRoot();
    try {
      const entries = {
        [siteDetailsPath(SITE)]: SHELL,
        [MENU]: { items: [{ title: 'Connect Stripe', body: note }] },
      };
      const { code, errors } = await run(root, { spawnBuild: fakeBuild({ entries }) });
      assert.deepEqual(errors, []);
      assert.equal(code, 0);
      assert.equal(fs.existsSync(files(root)[0]), true, 'the snapshot is written');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

test('T11 REFUSE: an output path under .next/static (or public) fails the build', async () => {
  for (const bad of [['.next', 'static', 'site-snapshot.json'], ['public', 'site-snapshot.json']]) {
    const root = tempRoot();
    try {
      const { code, errors } = await run(root, { outputPaths: [path.join(root, ...bad)] });
      assert.equal(code, 1);
      assert.match(errors.join('\n'), /REFUSED \(output-path\)/);
      assert.equal(fs.existsSync(path.join(root, ...bad)), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('T11 REFUSE: no fill-pass manifest fails the build (the expected set is unknown)', async () => {
  const root = tempRoot();
  try {
    const { code, errors } = await run(root, { spawnBuild: fakeBuild({ manifest: null }) });
    assert.equal(code, 1);
    assert.match(errors.join('\n'), /REFUSED \(fill-manifest\)/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('T11: snapshot_uncovered counts and lists each expected key that was never recorded, without failing the build', async () => {
  const root = tempRoot();
  const missing = collectionObjectsPath('aaa000000000000000000008', { limit: 100 });
  try {
    const { code, logs } = await run(root, {
      spawnBuild: fakeBuild({ manifest: manifestFor(SITE, { expectedKeys: [siteDetailsPath(SITE), MENU, missing] }) }),
    });
    assert.equal(code, 0);
    assert.ok(logs.some((l) => / snapshot_uncovered: 1 /.test(l)));
    const uncoveredLines = logs.filter((l) => l.startsWith('site snapshot: uncovered '));
    assert.equal(uncoveredLines.length, 1);
    assert.match(uncoveredLines[0], /^site snapshot: uncovered \/tenant\/collectionObjects [0-9a-f]{12}$/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('T12: a failing next build exit code is forwarded and no snapshot is written', async () => {
  const root = tempRoot();
  try {
    const { code } = await run(root, { spawnBuild: fakeBuild({ code: 3 }) });
    assert.equal(code, 3);
    assert.equal(fs.existsSync(files(root)[0]), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('T14 build: a storefront collection recorded during the build is dropped from the snapshot; a plain one stays', async () => {
  const root = tempRoot();
  try {
    const { code } = await run(root, {
      spawnBuild: fakeBuild({
        entries: { [siteDetailsPath(SITE)]: SHELL, [MENU]: { items: [] }, [SOLD]: { items: [{ price: 12 }] } },
        manifest: manifestFor(SITE, { excludedCollectionIds: ['resale'] }),
      }),
    });
    assert.equal(code, 0);
    const written = JSON.parse(fs.readFileSync(files(root)[0], 'utf8'));
    assert.equal(written.entries[SOLD], undefined);
    assert.ok(written.entries[MENU]);
    assert.deepEqual(written.excludedCollectionIds, ['resale']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/* ------------------------------------------- review-3 B1 and B2, the wrapper */

test('B2 REFUSE: a fillError manifest keeps only the site shell, prints snapshot_fill_error, counts it uncovered, and still exits 0', async () => {
  const root = tempRoot();
  try {
    const { code, logs } = await run(root, {
      spawnBuild: fakeBuild({
        entries: { [siteDetailsPath(SITE)]: SHELL, [MENU]: { items: [] }, [SOLD]: { items: [{ price: 12 }] } },
        manifest: manifestFor(SITE, { expectedKeys: [siteDetailsPath(SITE)], fillError: true }),
      }),
    });
    assert.equal(code, 0, 'a bad page config must not block every save rebuild');
    const written = JSON.parse(fs.readFileSync(files(root)[0], 'utf8'));
    assert.deepEqual(Object.keys(written.entries), [siteDetailsPath(SITE)], 'nothing that could carry a price survives');
    assert.ok(logs.some((l) => /snapshot_uncovered: 1, snapshot_fill_error/.test(l)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('B2 ALLOW: a normal manifest prints no snapshot_fill_error', async () => {
  const root = tempRoot();
  try {
    const { logs } = await run(root);
    assert.ok(!logs.some((l) => l.includes('snapshot_fill_error')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('B1 REFUSE: a fill key that failed and nothing else recorded is counted uncovered, even outside the expected set', async () => {
  const root = tempRoot();
  const feed = '/tenant/integrationObjects?limit=10&type=instagram';
  try {
    const { code, logs } = await run(root, {
      spawnBuild: fakeBuild({ manifest: manifestFor(SITE, { failedKeys: [feed] }) }),
    });
    assert.equal(code, 0);
    assert.ok(logs.some((l) => / snapshot_uncovered: 1, snapshot_fill_failed: 1 /.test(l)));
    assert.ok(logs.some((l) => l.startsWith('site snapshot: uncovered /tenant/integrationObjects ')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('B1 ALLOW: a fill key that failed but the prerender then recorded is covered, not counted', async () => {
  const root = tempRoot();
  try {
    const { logs } = await run(root, { spawnBuild: fakeBuild({ manifest: manifestFor(SITE, { failedKeys: [MENU] }) }) });
    assert.ok(logs.some((l) => / snapshot_uncovered: 0, snapshot_fill_failed: 1 /.test(l)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------- T15, build guards */

const forcedEnv = { [FORCE_FLOOR_ENV]: '1', SITE_ID: QA, AWS_BRANCH: 'snapshot-floor-proof' };

test('T15 ALLOW: forceFloor is set only with all three guards (env, a listed SITE_ID, a non-stable AWS_BRANCH)', async () => {
  assert.equal(decideForceFloor(forcedEnv, QA, [QA]), true);
  const root = tempRoot();
  try {
    const { code, logs } = await run(root, {
      env: forcedEnv,
      spawnBuild: fakeBuild({ siteId: QA, entries: { [siteDetailsPath(QA)]: SHELL } }),
    });
    assert.equal(code, 0);
    assert.equal(JSON.parse(fs.readFileSync(files(root)[0], 'utf8')).forceFloor, true);
    assert.ok(logs.some((l) => l.includes('FORCED FLOOR')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

for (const [name, env, siteId] of [
  ['the env var unset', { ...forcedEnv, [FORCE_FLOOR_ENV]: undefined }, QA],
  ['the env var not exactly 1', { ...forcedEnv, [FORCE_FLOOR_ENV]: 'true' }, QA],
  ['another SITE_ID', { ...forcedEnv, SITE_ID: SITE }, SITE],
  ['AWS_BRANCH=stable', { ...forcedEnv, AWS_BRANCH: 'stable' }, QA],
  ['AWS_BRANCH absent (a local build)', { ...forcedEnv, AWS_BRANCH: undefined }, QA],
]) {
  test(`T15 REFUSE: ${name} leaves forceFloor false`, async () => {
    assert.equal(decideForceFloor(env, siteId, [QA]), false);
    const root = tempRoot();
    try {
      const { code } = await run(root, {
        env,
        spawnBuild: fakeBuild({ siteId, entries: { [siteDetailsPath(siteId)]: SHELL } }),
      });
      assert.equal(code, 0);
      assert.equal(JSON.parse(fs.readFileSync(files(root)[0], 'utf8')).forceFloor, false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

test('size budget: past the cap, skip windows go first and siteDetails is never trimmed', () => {
  const big = 'x'.repeat(1000);
  const entries = new Map([
    [siteDetailsPath(SITE), { big }],
    [MENU, { big }],
    [collectionObjectsPath('c', { limit: 100, skip: 100 }), { big }],
  ]);
  const dropped = trimToBudget(entries, siteDetailsPath(SITE), 2200);
  assert.deepEqual(dropped, [collectionObjectsPath('c', { limit: 100, skip: 100 })]);
  assert.ok(entries.has(siteDetailsPath(SITE)) && entries.has(MENU));
});

/* ------------------------- end to end: recorder -> fill -> wrapper -> floor */

test('the key the recorder writes during the build is the key the runtime floor finds afterwards', async () => {
  const root = tempRoot();
  const cwd = process.cwd();
  try {
    const { code } = await run(root, {
      spawnBuild: async ({ root: buildRoot, recordDir }) => {
        // What the real build does, with the real modules: reads succeed and
        // are recorded, the fill pass writes its manifest (and, F698, the
        // stored pages the seed step dates).
        writeStoredPages(buildRoot);
        const recorder = createSnapshotRecorder({ dir: recordDir, siteId: SITE });
        recorder.record(siteDetailsPath(SITE), SHELL);
        const home = { slug: 'home', format: 'home' };
        await fillSnapshotAtBuild(
          { pageConfigs: [], homePageConfig: home },
          {
            siteId: SITE,
            recorder,
            targetsOf: () => ({ collectionIds: ['menu'], integrationTypes: [] }),
            getCollectionItems: async (id, opts) => {
              recorder.record(collectionObjectsPath(id, opts), { items: [{ objectValue: { title: 'Lemon Tart' } }], totalCount: 1 });
            },
            getIntegrationItems: async () => {},
            buildNestedPageContext: async () => {},
            log: () => {},
          },
        );
        return 0;
      },
    });
    assert.equal(code, 0);
    process.chdir(path.join(root, '.next', 'standalone'));
    const floor = createSnapshotFloor({
      siteId: SITE,
      filePath: () => path.join(process.cwd(), '.next', 'server', 'app', SNAPSHOT_FILE_NAME),
      readFile: readSnapshotFile,
      statFile: statSnapshotFile,
      readHead: readSnapshotHead,
      isBuild: () => false,
      now: Date.now,
      log: () => {},
      logError: () => {},
      report: () => {},
      hashPath: hashSnapshotPath,
    });
    // The runtime builds its key through the same function the reader does.
    const found = floor.lookup(collectionObjectsPath('menu', { limit: 100 }));
    assert.ok(found.hit, 'hit at the standalone location');
    assert.equal(found.value.items[0].objectValue.title, 'Lemon Tart');
  } finally {
    process.chdir(cwd);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Owner ideas fix-forward (2026-10-30): the size guard runs on the real build
// tree after the snapshot is written (scripts/build-size-guard.mjs).
test('size guard REFUSE: a build whose prerendered pages pass the fail line exits 1 and names them', async () => {
  const root = tempRoot();
  try {
    const big = path.join(root, '.next', 'server', 'app', 'getting-started', 'item-1.html');
    fs.mkdirSync(path.dirname(big), { recursive: true });
    fs.writeFileSync(big, '');
    fs.truncateSync(big, PRERENDER_FAIL_BYTES + 1);
    const { code, errors } = await run(root);
    assert.equal(code, 1);
    assert.ok(errors.some((l) => /^build size: .*FAILED before Amplify's output cap/.test(l) && l.includes('/getting-started')), errors.join('\n'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('size guard ALLOW: a build under the line exits 0 and prints its build size line', async () => {
  const root = tempRoot();
  try {
    const page = path.join(root, '.next', 'server', 'app', 'index.html');
    fs.mkdirSync(path.dirname(page), { recursive: true });
    fs.writeFileSync(page, 'x'.repeat(1000));
    // F698: no stored-page metas here (the guard counts .meta), so the seed step is stubbed.
    const { code, logs } = await run(root, { spawnBuild: fakeBuild({ storedPages: false }), dateBuildSeeds: () => ({ dated: 0, total: 0, copies: 1 }) });
    assert.equal(code, 0);
    const line = logs.find((l) => l.startsWith('build size: prerendered 1 pages, '));
    assert.ok(line, logs.join('\n'));
    // Review B1 (#223): both snapshot copies the wrapper just wrote are counted.
    const snapshot = files(root).reduce((n, p) => n + fs.statSync(p).size, 0);
    assert.ok(snapshot > 0);
    assert.ok(line.startsWith(`build size: prerendered 1 pages, ${1000 + snapshot} bytes with the snapshot's ${snapshot} `), line);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// W-TPL-SIZE (open-backlog release 2026-11): Turbopack writes a .map beside
// every server and edge chunk, about 92 MB on 37104dbf that Amplify counts
// against its output cap and nothing reads after the build
// (scripts/build-source-maps.mjs). Paths are relative to `.next`.
const MAP_BODY = '{"version":3}';
const BUILT_MAPS = [
  'build/chunks/c._.js.map',
  'server/app/page.js.map',
  'server/chunks/ssr/[root-of-the-server]__a._.js.map',
  'server/edge/chunks/node_modules_b._.js.map',
  'server/instrumentation.js.map',
  'standalone/.next/server/app/page.js.map',
  'static/chunks/d.js.map',
];
const KEPT_FILES = [
  'server/chunks/ssr/[root-of-the-server]__a._.js',
  'server/app/index.html',
  'server/app/sitemap.xml.body',
  // A directory whose name ends in .map is walked, never removed.
  'server/app/site.map/index.html',
  // .next/cache is not part of the deploy artifact; it is left alone.
  'cache/images/e.js.map',
];

/** Every .map under `.next` except `.next/cache`, relative to `.next`, sorted. */
function mapsInArtifact(root) {
  const nextDir = path.join(root, '.next');
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(nextDir, full).split(path.sep).join('/');
      if (entry.isDirectory()) {
        if (rel !== 'cache') walk(full);
      } else if (entry.name.endsWith('.map')) {
        found.push(rel);
      }
    }
  };
  walk(nextDir);
  return found.sort();
}

/** A fake `next build` that also leaves what Turbopack writes, and records the maps present as it exits. */
function buildWithMaps(seen, code = 0) {
  const record = fakeBuild({ code });
  return async (args) => {
    for (const rel of [...BUILT_MAPS, ...KEPT_FILES]) {
      const p = path.join(args.root, '.next', rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, rel.endsWith('.map') ? MAP_BODY : 'x');
    }
    const exitCode = await record(args);
    seen.atExit = mapsInArtifact(args.root);
    return exitCode;
  };
}

test('source maps REFUSE: a good build leaves no .map in the deploy artifact (.next outside cache)', async () => {
  const root = tempRoot();
  try {
    const seen = {};
    const { code, logs } = await run(root, { spawnBuild: buildWithMaps(seen) });
    assert.equal(code, 0);
    assert.deepEqual(mapsInArtifact(root), [], 'every .map Amplify would count is removed');
    assert.ok(
      logs.includes(`source maps: removed ${BUILT_MAPS.length} files, ${BUILT_MAPS.length * MAP_BODY.length} bytes from the build output`),
      logs.join('\n'),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('source maps ALLOW: every other file and .next/cache stay, and every map was still there when next build exited', async () => {
  const root = tempRoot();
  try {
    const seen = {};
    const { code } = await run(root, { spawnBuild: buildWithMaps(seen) });
    assert.equal(code, 0);
    // Anything that reads the maps inside next build (a source map upload, a
    // prerender error) runs before the sweep, never after it.
    assert.deepEqual(seen.atExit, [...BUILT_MAPS].sort());
    for (const rel of KEPT_FILES) assert.ok(fs.existsSync(path.join(root, '.next', rel)), rel);
    for (const p of files(root)) assert.ok(fs.existsSync(p), p);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('source maps ALLOW: a failed next build is left as it is, so its maps are there to debug it', async () => {
  const root = tempRoot();
  try {
    const { code } = await run(root, { spawnBuild: buildWithMaps({}, 2) });
    assert.equal(code, 2);
    assert.deepEqual(mapsInArtifact(root), [...BUILT_MAPS].sort());
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('source maps REFUSE: a sweep that cannot remove a map fails the build by name and writes no snapshot', async () => {
  const root = tempRoot();
  try {
    const { code, errors } = await run(root, {
      spawnBuild: buildWithMaps({}),
      removeSourceMaps: () => {
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      },
    });
    assert.equal(code, 1);
    assert.ok(errors.includes('source maps: FAILED to remove them (EPERM); the previous deployment stays live'), errors.join('\n'));
    for (const p of files(root)) assert.equal(fs.existsSync(p), false, p);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---- F698 (release D, design-f698-stale-first-answer.md 7, 9; T-698-4, T-698-5)

const seedMeta = (root, rel) => JSON.parse(fs.readFileSync(path.join(root, '.next', ...rel.split('/')), 'utf8'));

test('T-698-5 ALLOW: the stamp is the clock read immediately before the build; the dated line is logged; the snapshot is still written', async () => {
  const root = tempRoot();
  try {
    const reads = [];
    let built = false;
    const clock = () => { reads.push(built ? 'after' : 'before'); return Date.UTC(2026, 11, 1, 6, 0, 0); };
    const { code, logs, errors } = await run(root, {
      now: clock,
      spawnBuild: async (args) => { built = true; return fakeBuild({})(args); },
    });
    assert.equal(code, 0, errors.join('\n'));
    assert.equal(reads[0], 'before', 'the first clock read is the stamp, before next build');
    const stamp = Date.UTC(2026, 11, 1, 6, 0, 0);
    assert.equal(seedMeta(root, 'server/app/about.meta').routeCacheLastModified, stamp);
    assert.equal(seedMeta(root, 'standalone/.next/server/app/about.meta').routeCacheLastModified, stamp);
    // D-78: the line counts the copies stamped (the build's and the standalone one).
    assert.ok(logs.includes(`build seeds: dated 1 of 1 stored pages at ${new Date(stamp).toISOString()} (2 copies)`), logs.join('\n'));
    assert.ok(files(root).every((p) => fs.existsSync(p)), 'the snapshot is still written');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('T-698-5 REFUSE: a dating refusal returns 1 with a build seeds message and no snapshot; a failed build never reaches the step', async () => {
  const root = tempRoot();
  try {
    const { code, errors } = await run(root, {
      spawnBuild: async (args) => {
        const c = await fakeBuild({})(args);
        fs.writeFileSync(path.join(root, '.next', 'server', 'app', 'about.meta'), '{not json');
        return c;
      },
    });
    assert.equal(code, 1);
    assert.match(errors.join('\n'), /build seeds: REFUSED meta-not-json \/about/);
    assert.ok(files(root).every((p) => !fs.existsSync(p)), 'no snapshot written');
    let stepped = false;
    const failed = await run(tempRoot(), { spawnBuild: fakeBuild({ code: 2 }), dateBuildSeeds: () => { stepped = true; return { dated: 0, total: 0, copies: 0 }; } });
    assert.equal(failed.code, 2);
    assert.equal(stepped, false, 'a failed next build never reaches the seed step');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('T-698-4 ALLOW: unset, empty and on (any case, trimmed) date; off writes nothing and logs the OFF line', async () => {
  for (const value of [undefined, '', ' ON ', 'on']) {
    const root = tempRoot();
    try {
      const { code, logs } = await run(root, { env: value === undefined ? {} : { VIVREAL_SEED_DATING: value } });
      assert.equal(code, 0);
      assert.ok(logs.some((l) => l.startsWith('build seeds: dated 1 of 1')), JSON.stringify(value));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  const root = tempRoot();
  try {
    const { code, logs } = await run(root, { env: { VIVREAL_SEED_DATING: 'Off' } });
    assert.equal(code, 0);
    assert.ok(logs.includes('build seeds: OFF by VIVREAL_SEED_DATING'));
    assert.equal(seedMeta(root, 'server/app/about.meta').routeCacheLastModified, undefined, 'nothing written');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('T-698-4 REFUSE: no, false and disabled each return 1 naming VIVREAL_SEED_DATING, before any build', async () => {
  for (const value of ['no', 'false', 'disabled']) {
    let built = false;
    const { code, errors } = await run(tempRoot(), { env: { VIVREAL_SEED_DATING: value }, spawnBuild: async () => { built = true; return 0; } });
    assert.equal(code, 1, value);
    assert.match(errors.join('\n'), /build seeds: REFUSED switch VIVREAL_SEED_DATING/);
    assert.equal(built, false, 'nothing built, nothing written');
  }
});
