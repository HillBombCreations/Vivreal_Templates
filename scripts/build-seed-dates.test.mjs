/**
 * F698 (release D, design-f698-stale-first-answer.md 7, 9; T-698-1 to T-698-3):
 * the build dates its stored pages, refuses before writing, and the date it
 * writes is the one Next 16.4.5 reads to decide a build copy's age.
 *
 * The module is imported dynamically and its presence asserted, so a tree
 * without it fails on an assertion. T-698-3 calls the INSTALLED Next's own
 * `IncrementalCache.get` over a seed whose shape is a 16.4.5 build seed
 * (`.html`, `.rsc`, a `.meta` with its `headers` and `routeCache`, and the
 * manifest entry at 300 and 300), file times set to now, the stand-in for
 * Amplify's per-instance copy; it asserts the `isStale` Next RETURNS.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const MODULE = new URL('./build-seed-dates.mjs', import.meta.url);
async function seedDates() {
  assert.ok(fs.existsSync(MODULE), 'scripts/build-seed-dates.mjs exists');
  return import(MODULE.href);
}

/** A planted `.next`: four routes at 300, two at false, both server copies. */
function plantedBuild() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-dates-'));
  const routes = {
    '/': { initialRevalidateSeconds: 300 },
    '/about': { initialRevalidateSeconds: 300 },
    '/blog/first-loaf': { initialRevalidateSeconds: 300 },
    '/robots.txt': { initialRevalidateSeconds: 300 },
    '/_not-found': { initialRevalidateSeconds: false },
    '/favicon.ico': { initialRevalidateSeconds: false },
  };
  fs.mkdirSync(path.join(root, '.next'), { recursive: true });
  fs.writeFileSync(path.join(root, '.next', 'prerender-manifest.json'), JSON.stringify({ routes }));
  const metaOf = (route) => ({ headers: { 'x-next-cache-tags': `_N_T_${route}` }, segmentPaths: ['/_tree'] });
  for (const app of [path.join(root, '.next', 'server', 'app'), path.join(root, '.next', 'standalone', '.next', 'server', 'app')]) {
    for (const route of Object.keys(routes)) {
      const rel = route === '/' ? 'index' : route.slice(1);
      const file = path.join(app, ...rel.split('/')) + '.meta';
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(metaOf(route)));
    }
  }
  return root;
}
const metaFiles = (root) => {
  const out = [];
  const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.meta')) out.push(p); } };
  walk(path.join(root, '.next'));
  return out.sort();
};
const snapshot = (root) => Object.fromEntries(metaFiles(root).map((p) => [p, fs.readFileSync(p, 'utf8')]));

test('T-698-1 ALLOW: every listed seed .meta gains the stamp, every other key equal, in both copies; 4 of 4', async () => {
  const { dateBuildSeeds, seedDatedLine } = await seedDates();
  const root = plantedBuild();
  try {
    const stampMs = Date.UTC(2026, 11, 1, 6, 0, 0);
    const result = dateBuildSeeds({ root, stampMs });
    assert.deepEqual(result, { dated: 4, total: 4, copies: 2 });
    for (const app of ['server/app', 'standalone/.next/server/app']) {
      for (const rel of ['index', 'about', 'blog/first-loaf', 'robots.txt']) {
        const meta = JSON.parse(fs.readFileSync(path.join(root, '.next', ...app.split('/'), ...rel.split('/')) + '.meta', 'utf8'));
        assert.equal(meta.routeCacheLastModified, stampMs, `${app}/${rel}`);
        assert.ok(meta.headers && Array.isArray(meta.segmentPaths), 'every other key kept');
      }
    }
    // D-78: the line now counts the copies stamped (buildSeedDates.standalone.test.mjs).
    assert.equal(seedDatedLine(result, stampMs), 'build seeds: dated 4 of 4 stored pages at 2026-12-01T06:00:00.000Z (2 copies)');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('T-698-1 REFUSE: /_not-found and /favicon.ico (false) are byte for byte unchanged', async () => {
  const { dateBuildSeeds } = await seedDates();
  const root = plantedBuild();
  try {
    const before = snapshot(root);
    dateBuildSeeds({ root, stampMs: 1 });
    const after = snapshot(root);
    for (const p of Object.keys(before).filter((p) => /_not-found\.meta$|favicon\.ico\.meta$/.test(p))) assert.equal(after[p], before[p], p);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('T-698-2 ALLOW: a dynamic route absent from routes, with no meta, raises nothing', async () => {
  const { dateBuildSeeds } = await seedDates();
  const root = plantedBuild();
  try {
    assert.doesNotThrow(() => dateBuildSeeds({ root, stampMs: 5 }));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('T-698-2 REFUSE: no meta, a meta that is not JSON, one already dated: a named error and nothing written', async () => {
  const { dateBuildSeeds, SeedDatingRefusal } = await seedDates();
  const cases = [
    ['missing-meta', (root) => fs.rmSync(path.join(root, '.next', 'standalone', '.next', 'server', 'app', 'about.meta'))],
    ['meta-not-json', (root) => fs.writeFileSync(path.join(root, '.next', 'server', 'app', 'blog', 'first-loaf.meta'), '{oops')],
    ['already-dated', (root) => fs.writeFileSync(path.join(root, '.next', 'server', 'app', 'robots.txt.meta'), JSON.stringify({ routeCacheLastModified: 1 }))],
  ];
  for (const [check, plant] of cases) {
    const root = plantedBuild();
    try {
      plant(root);
      const before = snapshot(root);
      assert.throws(() => dateBuildSeeds({ root, stampMs: 7 }), (err) => err instanceof SeedDatingRefusal && err.check === check && /^build seeds: REFUSED /.test(err.message), check);
      assert.deepEqual(snapshot(root), before, `${check}: plan first, write after`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('T-698-4: the switch reads on, off, or refuses', async () => {
  const { seedDatingMode } = await seedDates();
  for (const v of [undefined, '', '  on ', 'ON']) assert.equal(seedDatingMode(v), 'on', JSON.stringify(v));
  for (const v of ['off', ' OFF ']) assert.equal(seedDatingMode(v), 'off');
  for (const v of ['no', 'false', 'disabled']) assert.equal(seedDatingMode(v), null, v);
});

// ---- T-698-3, Next-real.

const require = createRequire(new URL('../package.json', import.meta.url));
const { IncrementalCache } = require('next/dist/server/lib/incremental-cache/index.js');
const { nodeFs } = require('next/dist/server/lib/node-fs-methods.js');
const { IncrementalCacheKind } = require('next/dist/server/response-cache/index.js');
const { getRouteCacheKey } = require('next/dist/server/lib/route-cache-key.js');
const { RouteKind } = require('next/dist/server/route-kind.js');

/** A 16.4.5 build seed for /about under `[slug]`, file times now (a fresh instance copy). */
function nextSeed() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'next-seed-'));
  const app = path.join(root, '.next', 'server', 'app');
  fs.mkdirSync(app, { recursive: true });
  const owner = { kind: RouteKind.APP_PAGE, sourceRoute: '/[slug]/page' };
  const routes = { '/about': { initialRevalidateSeconds: 300, initialExpireSeconds: 300, srcRoute: '/[slug]', dataRoute: '/about.rsc' } };
  fs.writeFileSync(path.join(root, '.next', 'prerender-manifest.json'), JSON.stringify({ version: 4, routes, dynamicRoutes: {}, notFoundRoutes: [], preview: { previewModeId: 'p', previewModeSigningKey: 's', previewModeEncryptionKey: 'e' } }));
  fs.writeFileSync(path.join(app, 'about.html'), '<html><body>Lemon Tart</body></html>');
  fs.writeFileSync(path.join(app, 'about.rsc'), '0:{}');
  fs.writeFileSync(path.join(app, 'about.meta'), JSON.stringify({
    headers: { 'x-next-cache-tags': '_N_T_/layout,_N_T_/[slug]/layout,_N_T_/[slug]/page,_N_T_/about' },
    routeCache: { key: getRouteCacheKey('/about', owner), owner, isFallback: false },
  }));
  return { root, owner };
}

async function nextIsStale({ root, owner }) {
  const prerenderManifest = JSON.parse(fs.readFileSync(path.join(root, '.next', 'prerender-manifest.json'), 'utf8'));
  const cache = new IncrementalCache({
    fs: nodeFs, dev: false, flushToDisk: false, minimalMode: false, serverDistDir: path.join(root, '.next', 'server'),
    requestHeaders: {}, maxMemoryCacheSize: 0, prerenderManifest, fetchCacheKeyPrefix: '', allowedRevalidateHeaderKeys: [], previewProps: prerenderManifest.preview,
  });
  const entry = await cache.get('/about', { kind: IncrementalCacheKind.APP_PAGE, isRoutePPREnabled: false, isFallback: false, route: owner });
  assert.ok(entry, 'Next found the seed (else the seed path or meta shape moved)');
  return entry.isStale;
}

test('T-698-3 ALLOW: a seed the build dated 10 minutes ago is past its window by Next\'s own answer (-1: render on this request)', async () => {
  const { dateBuildSeeds } = await seedDates();
  const seed = nextSeed();
  try {
    dateBuildSeeds({ root: seed.root, stampMs: Date.now() - 10 * 60 * 1000 });
    assert.equal(await nextIsStale(seed), -1);
  } finally {
    fs.rmSync(seed.root, { recursive: true, force: true });
  }
});

test('T-698-3 REFUSE: unstamped, Next answers fresh (today\'s defect, pinned); stamped 60 s ago, fresh (no render inside the window)', async () => {
  const { dateBuildSeeds } = await seedDates();
  const plain = nextSeed();
  const young = nextSeed();
  try {
    assert.equal(await nextIsStale(plain), undefined, 'an unstamped copy reads as new as its file time');
    dateBuildSeeds({ root: young.root, stampMs: Date.now() - 60 * 1000 });
    assert.equal(await nextIsStale(young), undefined);
  } finally {
    fs.rmSync(plain.root, { recursive: true, force: true });
    fs.rmSync(young.root, { recursive: true, force: true });
  }
});
