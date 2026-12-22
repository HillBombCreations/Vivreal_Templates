import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  getEdgeSiteMap,
  isSiteFrozen,
  peekEdgeSiteMap,
  __resetEdgeSiteMapCacheForTests,
} from './edgeSiteMap.ts';
import { siteDetailsPath } from './api/readPaths.ts';
import { contentReadPath } from './api/siteCacheKey.ts';

// Release E (hosting design 6.3): the edge site map keyed by site. Two sites on one server each keep their own
// map and frozen verdict, and neither evicts the other.

const A = { siteId: 'a01'.padStart(24, '0'), apiKey: 'edge-key-a' };
const B = { siteId: 'b01'.padStart(24, '0'), apiKey: 'edge-key-b' };

let calls: string[] = [];
let frozenSite: string | null = null;

beforeEach(() => {
  __resetEdgeSiteMapCacheForTests();
  calls = [];
  frozenSite = null;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const siteId = url.searchParams.get('siteId') ?? '';
    const key = new Headers(init?.headers).get('authorization');
    calls.push(siteId);
    if (siteId === frozenSite) {
      return new Response(JSON.stringify({ success: false, code: 'GroupFrozen' }), { status: 400 });
    }
    const own = siteId === A.siteId ? { key: A.apiKey, slug: 'about' } : { key: B.apiKey, slug: 'menu' };
    if (key !== own.key) return new Response('{}', { status: 403 });
    return new Response(JSON.stringify({ success: true, data: { pages: [{ slug: own.slug }] } }), { status: 200 });
  }) as typeof fetch; // the stub implements only the call shape the edge map uses
});

test('ALLOW: each site reads its own map; REFUSE: reading site B never evicts or answers site A', async () => {
  const a = await getEdgeSiteMap(A);
  const b = await getEdgeSiteMap(B);
  assert.deepEqual([...(a?.slugs ?? [])], ['about']);
  assert.deepEqual([...(b?.slugs ?? [])], ['menu']);
  assert.deepEqual(calls, [A.siteId, B.siteId]);
  // A again: still held (fresh), no new read, and still A's own slugs.
  const aAgain = await getEdgeSiteMap(A);
  assert.deepEqual([...(aAgain?.slugs ?? [])], ['about']);
  assert.deepEqual([...(peekEdgeSiteMap(B)?.slugs ?? [])], ['menu']);
  assert.deepEqual(calls, [A.siteId, B.siteId], 'no site was read twice');
});

test('REFUSE: site B frozen never freezes site A; ALLOW: B itself reads as frozen', async () => {
  frozenSite = B.siteId;
  await getEdgeSiteMap(A);
  await getEdgeSiteMap(B);
  assert.equal(isSiteFrozen(B), true);
  assert.equal(isSiteFrozen(A), false);
  assert.equal(isSiteFrozen(null), false, 'no site is never frozen');
});

test('no site, no read', async () => {
  assert.equal(await getEdgeSiteMap(null), null);
  assert.equal(await getEdgeSiteMap({ siteId: A.siteId, apiKey: '' }), null);
  assert.deepEqual(calls, []);
});

// Site-server capacity T8: the map reads the render's own versioned site-document path, so an
// uncached page makes one siteDetails read at the Client API's edge (whose cache key is
// Authorization, Origin and the whole query string), not two.
describe('T8: one site-document read per uncached page', () => {
  const V = '1766300000000';
  type Seen = { path: string; authorization: string | null; origin: string | null };
  let seen: Seen[] = [];
  /** A stub keyed like the Client API's edge: one entry per (Authorization, Origin, path and query). */
  const keyedEdge = (answer: (path: string) => Response) => {
    const held = new Map<string, number>();
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      const headers = new Headers(init?.headers);
      const path = `${url.pathname}${url.search}`;
      seen.push({ path, authorization: headers.get('authorization'), origin: headers.get('origin') });
      const key = `${headers.get('authorization')}|${headers.get('origin') ?? ''}|${path}`;
      held.set(key, (held.get(key) ?? 0) + 1);
      return answer(path);
    }) as typeof fetch; // the stub implements only the call shape the edge map uses
    return held;
  };
  const ok = (slug: string) =>
    new Response(JSON.stringify({ success: true, data: { pages: [{ slug }] } }), { status: 200 });

  beforeEach(() => {
    seen = [];
  });

  test('ALLOW: the map reads the exact path the render reads (byte-equal), with the same key and no Origin', async () => {
    const held = keyedEdge(() => ok('about'));
    const map = await getEdgeSiteMap({ ...A, version: V });
    assert.deepEqual([...(map?.slugs ?? [])], ['about']);
    // The render's read: clientFetchCached reads contentReadPath(siteDetailsPath(siteId), version) (client.ts).
    const renderPath = contentReadPath(siteDetailsPath(A.siteId), V);
    assert.match(renderPath, /&v=2025-12-21T/, 'the render path carries the version');
    assert.deepEqual(seen, [{ path: renderPath, authorization: A.apiKey, origin: null }]);
    assert.equal(held.size, 1, 'one edge key, so the render read of this version is the second hit on it');
  });

  test('REFUSE: version 0, none or unreadable reads the bare path, as before', async () => {
    keyedEdge(() => ok('about'));
    for (const version of ['0', undefined, null, 'garbage']) {
      __resetEdgeSiteMapCacheForTests();
      seen = [];
      await getEdgeSiteMap({ ...A, version });
      assert.deepEqual(seen.map((s) => s.path), [siteDetailsPath(A.siteId)], `version ${String(version)}`);
    }
  });

  test('REFUSE: version V+1 is a separate read on its own key, never answered by the V read', async () => {
    const held = keyedEdge(() => ok('about'));
    await getEdgeSiteMap({ ...A, version: V });
    const next = String(Number(V) + 1);
    __resetEdgeSiteMapCacheForTests();
    await getEdgeSiteMap({ ...A, version: next });
    assert.deepEqual(seen.map((s) => s.path), [
      contentReadPath(siteDetailsPath(A.siteId), V),
      contentReadPath(siteDetailsPath(A.siteId), next),
    ]);
    assert.equal(held.size, 2);
  });

  test('REFUSE: a frozen 400 to the versioned read makes no bare read, and the site reads frozen', async () => {
    keyedEdge(() => new Response(JSON.stringify({ success: false, code: 'GroupFrozen' }), { status: 400 }));
    assert.equal(await getEdgeSiteMap({ ...A, version: V }), null);
    assert.equal(seen.length, 1, 'no second read');
    assert.equal(isSiteFrozen({ ...A, version: V }), true);
  });

  test('ALLOW: a non-frozen 400 to the versioned read (a Client refusing v) makes exactly one bare read and builds the map', async () => {
    keyedEdge((path) =>
      path.includes('&v=')
        ? new Response(JSON.stringify({ success: false, error: 'unknown parameter v' }), { status: 400 })
        : ok('about'),
    );
    const map = await getEdgeSiteMap({ ...A, version: V });
    assert.deepEqual([...(map?.slugs ?? [])], ['about']);
    assert.deepEqual(seen.map((s) => s.path), [contentReadPath(siteDetailsPath(A.siteId), V), siteDetailsPath(A.siteId)]);
    assert.equal(isSiteFrozen(A), false);
  });

  test('REFUSE: a 500 to the versioned read makes no bare read (only a 400 refuses v)', async () => {
    keyedEdge(() => new Response('{}', { status: 500 }));
    assert.equal(await getEdgeSiteMap({ ...A, version: V }), null);
    assert.equal(seen.length, 1);
  });

  test("REFUSE: two sites on one server: A's read names only A (its id, its key, its version)", async () => {
    keyedEdge((path) => ok(path.includes(A.siteId) ? 'about' : 'menu'));
    const VB = String(Number(V) + 5_000);
    await getEdgeSiteMap({ ...A, version: V });
    await getEdgeSiteMap({ ...B, version: VB });
    assert.deepEqual(seen, [
      { path: contentReadPath(siteDetailsPath(A.siteId), V), authorization: A.apiKey, origin: null },
      { path: contentReadPath(siteDetailsPath(B.siteId), VB), authorization: B.apiKey, origin: null },
    ]);
    const vbToken = encodeURIComponent(new Date(Number(VB)).toISOString());
    assert.ok(!seen[0].path.includes(B.siteId) && !seen[0].path.includes(vbToken));
  });
});
