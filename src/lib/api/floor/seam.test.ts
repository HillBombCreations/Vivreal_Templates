import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readCachedWithFloor, type FloorSeamDeps } from './seam.ts';
import { createFailureMemo } from '../failureMemo.ts';
import { readOrDegrade } from '../degradedRead.ts';
import { floorHarness } from './testSupport.ts';
import { collectionObjectsPath, integrationObjectsPath, siteDetailsPath } from '../readPaths.ts';

/**
 * The seam with the floor store (release E, design 6.3; it replaced the build-time snapshot).
 * `readCachedWithFloor` is exactly what `clientFetchCached` runs; this drives it with the REAL
 * failure memo and the REAL site floor over an in-memory store, faking only the network read.
 * Ids are built at runtime (invented, never a real site).
 */

const SITE = 'a1'.repeat(12);
const OTHER_SITE = 'b2'.repeat(12);
const MENU = collectionObjectsPath('menu', { limit: 100 });
const STRIPE = integrationObjectsPath('stripe', { limit: 100 });
const MENU_FLOOR = { items: [{ _id: 'i1', objectValue: { title: 'Lemon Tart' } }], totalCount: 1, richTextImageUrls: {} };

type Page = { items: unknown[]; totalCount: number; richTextImageUrls?: Record<string, string> };

function seam(opts: { floorSite?: string; version?: string; kept?: Record<string, unknown>; noFloor?: boolean } = {}) {
  const h = floorHarness({ siteId: opts.floorSite ?? SITE, version: opts.version, kept: opts.kept ?? { [MENU]: MENU_FLOOR } });
  const deps: FloorSeamDeps = { memo: createFailureMemo(), floor: opts.noFloor ? null : h.floor, now: Date.now };
  let upstreamCalls = 0;
  const failures: unknown[] = [];
  const fallbacks: unknown[] = [];
  const read = <T>(path: string, outcome: 'down' | T, o: { floorOptOut?: boolean; preview?: () => Promise<T> } = {}) =>
    (fallback: T) =>
      readCachedWithFloor<T>(deps, {
        path,
        fallback,
        floorOptOut: o.floorOptOut ?? false,
        preview: o.preview ?? null,
        read: async () => {
          upstreamCalls += 1;
          if (outcome === 'down') throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
          return outcome;
        },
        onFailure: (err) => failures.push(err),
        onFallback: (err) => fallbacks.push(err),
      });
  return { h, read, upstream: () => upstreamCalls, failures, fallbacks };
}

const empty = (): Page => ({ items: [], totalCount: 0, richTextImageUrls: {} });

test('TPL-LIST-READ ALLOW: a failing list read answers the floor copy, fromFloor true, degraded false', async () => {
  const s = seam();
  const out = await readOrDegrade<Page>(empty, s.read<Page>(MENU, 'down'));
  assert.equal(out.degraded, false);
  assert.equal(out.fromFloor, true);
  assert.deepEqual(out.value, MENU_FLOOR);
  assert.equal(s.failures.length, 1, 'the live-read failure is still captured (TEMPLATES-6/-7/-F stay real)');
  assert.equal(s.fallbacks.length, 0, 'no "returning fallback" line for a floor answer');
  assert.equal(s.h.events('site.floor.answer')[0].reason, 'own_read');
  assert.equal(s.h.reports.length, 1);
});

test('TPL-LIST-READ REFUSE: with no floor copy, a failing list read is the degraded fallback (the page\'s error state)', async () => {
  const s = seam({ kept: {} });
  const out = await readOrDegrade<Page>(empty, s.read<Page>(MENU, 'down'));
  assert.equal(out.degraded, true);
  assert.equal(out.fromFloor, false);
  assert.equal(s.fallbacks.length, 1);
});

test('REFUSE: a server with no floor store answers the fallback and never asks a store', async () => {
  const s = seam({ noFloor: true });
  const out = await readOrDegrade<Page>(empty, s.read<Page>(MENU, 'down'));
  assert.equal(out.degraded, true);
  assert.equal(s.h.gets.length, 0);
});

test('mutating a floor answer does not change the next one', async () => {
  const s = seam();
  const a = await readOrDegrade<Page>(empty, s.read<Page>(MENU, 'down'));
  (a.value.items[0] as { objectValue: { title: string } }).objectValue.title = 'MUTATED';
  const b = await readOrDegrade<Page>(empty, s.read<Page>(MENU, 'down'));
  assert.equal((b.value.items[0] as { objectValue: { title: string } }).objectValue.title, 'Lemon Tart');
});

test('REFUSE: a product read answers the sentinel (degraded), never the floor, even with a copy held under its key', async () => {
  const s = seam({ kept: { [STRIPE]: { items: [{ price: 1 }], totalCount: 1 } } });
  const out = await readOrDegrade<Page>(empty, s.read<Page>(STRIPE, 'down'));
  assert.equal(out.degraded, true);
  assert.equal(out.fromFloor, false);
  assert.equal(s.h.gets.length, 0, 'an ineligible path never reaches the store');
});

test('REFUSE: { floor: false } answers the sentinel even when the floor holds the key', async () => {
  const s = seam();
  const out = await readOrDegrade<Page>(empty, s.read<Page>(MENU, 'down', { floorOptOut: true }));
  assert.equal(out.degraded, true);
  assert.equal(out.fromFloor, false);
});

test('isolation REFUSE: another site\'s floor copy never answers this site\'s read', async () => {
  // The copy is kept by OTHER_SITE's floor into the same store; this floor is SITE's.
  const other = floorHarness({ siteId: OTHER_SITE });
  await other.floor.keep(MENU, MENU_FLOOR);
  const s = seam({ kept: {} });
  for (const [k, v] of other.held) s.h.held.set(k, v);
  assert.equal(s.h.held.size, 1, "the other site's copy is in the store");
  const out = await readOrDegrade<Page>(empty, s.read<Page>(MENU, 'down'));
  assert.equal(out.degraded, true);
});

test('isolation REFUSE: an older version\'s floor copy never answers the new version', async () => {
  const old = floorHarness({ siteId: SITE, version: '7' });
  await old.floor.keep(MENU, MENU_FLOOR);
  const s = seam({ version: '8', kept: {} });
  for (const [k, v] of old.held) s.h.held.set(k, v);
  const out = await readOrDegrade<Page>(empty, s.read<Page>(MENU, 'down'));
  assert.equal(out.degraded, true);
});

test('ALLOW: a live success wins, is not a floor value, and the seam never reads the floor', async () => {
  const live = { items: [{ _id: 'live' }], totalCount: 1, richTextImageUrls: {} };
  const s = seam();
  const out = await readOrDegrade<Page>(empty, s.read<Page>(MENU, live));
  assert.equal(out.value, live);
  assert.equal(out.fromFloor, false);
  assert.equal(s.h.gets.length, 0, 'the happy path never reads the store');
});

test('REFUSE: a preview read is never floored and never goes upstream here', async () => {
  const s = seam();
  const previewValue = { items: [{ _id: 'draft' }], totalCount: 1 };
  const out = await s.read<Page>(MENU, 'down', { preview: async () => previewValue })(empty());
  assert.equal(out, previewValue);
  assert.equal(s.upstream(), 0);
  assert.equal(s.h.events('site.floor.answer').length, 0);
});

test('siteDetails: a failed read answers the floor shell, marked', async () => {
  const key = siteDetailsPath(SITE);
  const shell = { name: 'Floor Cafe', siteDetails: { values: { a: 1 } } };
  const s = seam({ kept: { [key]: shell } });
  const out = await s.read<typeof shell | null>(key, 'down')(null);
  assert.deepEqual(out, shell);
});

test('REFUSE: the memo short-circuit answers the floor too, with no further upstream call', async () => {
  const s = seam();
  await s.read<Page>(MENU, 'down')(empty());
  await s.read<Page>(MENU, 'down')(empty());
  const calls = s.upstream();
  const out = await readOrDegrade<Page>(empty, s.read<Page>(MENU, 'down'));
  assert.equal(s.upstream(), calls, 'a repeated failure inside the window is not read again');
  assert.equal(out.fromFloor, true);
  assert.ok(s.h.events('site.floor.answer').some((e) => e.reason === 'memo'));
});
