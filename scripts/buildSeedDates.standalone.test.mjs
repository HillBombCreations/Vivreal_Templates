/**
 * D-78 (release D walk fix plan revision 9; walk W-698-3): when Next's tracing
 * root is a folder above the app (a lockfile there; the walk machine's
 * `C:/repos/package-lock.json`), the standalone copy is written under
 * `.next/standalone/<relativeAppDir>/.next/server/app`. The stamp step looked
 * only at `.next/standalone/.next/server/app`, so the copy `server.js` serves
 * was left unstamped (0 of 15) while the log read "dated 12 of 12" and the
 * build exited 0. It now finds the copy where Next wrote it, from the build's
 * own `.next/required-server-files.json`, or refuses.
 *
 * Planted builds; namespace import, so a tree without the lookup fails on an
 * assertion rather than the file failing to load.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as seeds from './build-seed-dates.mjs';

const ROUTES = { '/': 300, '/about': 300, '/blog/first-loaf': 300, '/_not-found': false };
const STAMP = Date.UTC(2026, 11, 1, 20, 43, 56);

/** A planted `.next` whose standalone copy sits at `<relativeAppDir>`; `writeCopy: false` leaves the copy out. */
function plantedBuild(relativeAppDir, { writeCopy = true, writeServerFiles = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-standalone-'));
  const next = path.join(root, '.next');
  fs.mkdirSync(next, { recursive: true });
  fs.writeFileSync(path.join(next, 'prerender-manifest.json'), JSON.stringify({ routes: Object.fromEntries(Object.entries(ROUTES).map(([r, s]) => [r, { initialRevalidateSeconds: s }])) }));
  if (writeServerFiles) fs.writeFileSync(path.join(next, 'required-server-files.json'), JSON.stringify({ version: 1, appDir: '/build/app', relativeAppDir }));
  const apps = [path.join(next, 'server', 'app')];
  const standalone = path.join(next, 'standalone');
  fs.mkdirSync(standalone, { recursive: true });
  if (writeCopy) apps.push(path.join(standalone, ...relativeAppDir.split('/').filter(Boolean), '.next', 'server', 'app'));
  for (const app of apps) {
    for (const route of Object.keys(ROUTES)) {
      const file = path.join(app, ...(route === '/' ? 'index' : route.slice(1)).split('/')) + '.meta';
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ headers: { 'x-next-cache-tags': `_N_T_${route}` } }));
    }
  }
  return { root, apps };
}
const stampIn = (app, rel) => JSON.parse(fs.readFileSync(path.join(app, ...rel.split('/')) + '.meta', 'utf8')).routeCacheLastModified;
const allMetas = (root) => {
  const out = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.meta')) out[p] = fs.readFileSync(p, 'utf8'); } };
  walk(path.join(root, '.next'));
  return out;
};

test('D-78 ALLOW: a standalone copy nested under a parent root is found and dated with the build copy, and the line counts both', () => {
  assert.equal(typeof seeds.dateBuildSeeds, 'function', 'dateBuildSeeds is exported');
  const { root, apps } = plantedBuild('_wt/templates');
  try {
    const result = seeds.dateBuildSeeds({ root, stampMs: STAMP });
    assert.equal(result.copies, 2, 'both copies');
    for (const app of apps) for (const rel of ['index', 'about', 'blog/first-loaf']) assert.equal(stampIn(app, rel), STAMP, `${path.relative(root, app)} ${rel}`);
    assert.equal(stampIn(apps[1], '_not-found'), undefined, 'a route at false is never stamped');
    assert.equal(seeds.seedDatedLine(result, STAMP), 'build seeds: dated 3 of 3 stored pages at 2026-12-01T20:43:56.000Z (2 copies)');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('D-78 ALLOW: the flat layout (the root pinned, as Amplify builds) is unchanged', () => {
  const { root, apps } = plantedBuild('');
  try {
    assert.equal(seeds.dateBuildSeeds({ root, stampMs: STAMP }).copies, 2);
    assert.equal(stampIn(apps[1], 'index'), STAMP, '.next/standalone/.next/server/app');
    assert.equal(path.relative(root, apps[1]).split(path.sep).join('/'), '.next/standalone/.next/server/app', 'control: this IS the flat place');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('D-78 REFUSE: a standalone folder with no server/app copy where Next says refuses, naming the path, and writes nothing', () => {
  assert.equal(typeof seeds.dateBuildSeeds, 'function', 'dateBuildSeeds is exported');
  const { root } = plantedBuild('_wt/templates', { writeCopy: false });
  try {
    const before = allMetas(root);
    assert.throws(
      () => seeds.dateBuildSeeds({ root, stampMs: STAMP }),
      (err) => err instanceof seeds.SeedDatingRefusal && err.check === 'standalone-copy-missing' && err.route === '.next/standalone/_wt/templates/.next/server/app',
    );
    assert.deepEqual(allMetas(root), before, 'the build copy is not dated either');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('D-78 REFUSE: a relativeAppDir that leaves the standalone folder, or is absolute, refuses', () => {
  for (const bad of ['../outside', '/abs/app']) {
    const { root } = plantedBuild('', { writeServerFiles: false });
    try {
      fs.writeFileSync(path.join(root, '.next', 'required-server-files.json'), JSON.stringify({ relativeAppDir: bad }));
      assert.throws(() => seeds.dateBuildSeeds({ root, stampMs: STAMP }), (err) => err instanceof seeds.SeedDatingRefusal && err.check === 'standalone-copy-missing', bad);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('D-78: no standalone folder at all reads the build copy only, as before', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-standalone-'));
  try {
    fs.mkdirSync(path.join(root, '.next', 'server', 'app'), { recursive: true });
    assert.deepEqual(seeds.seedAppDirs(root), [path.join(root, '.next', 'server', 'app')]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
