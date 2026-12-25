import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  getEdgeSiteMap,
  isSiteFrozen,
  peekEdgeSiteMap,
  __resetEdgeSiteMapCacheForTests,
} from './edgeSiteMap.ts';
import fs from 'node:fs';
import { siteDetailsPath } from './api/readPaths.ts';
import { contentReadPath } from './api/siteCacheKey.ts';
import { doClientFetch } from './api/clientFetchCore.ts';
import { createSiteVersionFence, siteVersionPath, versionedPath } from './cacheInvalidation.ts';
import { versionToken } from './hosting/fleetAnswer.ts';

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

// Site-server capacity T8, review pass 1 B3: the render's shell read RUN, not rebuilt. A full reader on a fresh
// fence probes `GET /tenant/siteVersion`, learns K from the Client's answer and reads the V step,
// `versionedPath(path, K)` (cacheInvalidation.ts), through `clientFetchCached`, which applies
// `contentReadPath(readPath, version)` (a path that already carries `v` is left as is) and fetches with
// `doClientFetch`. The map reads `contentReadPath(path, versionToken(K))`. One keyed stub stands for the Client
// API's edge (key: Authorization, Origin, path and query), so the count of its siteDetails keys is the count of
// upstream site-document reads. `next/cache`'s data cache is the one layer not run: each render here is uncached.
describe('T8 through the render path: one upstream siteDetails per uncached page (review pass 1 B3)', () => {
  const BASE = process.env.NEXT_PUBLIC_CLIENT_API || 'https://client.vivreal.io';
  const V = 1_766_300_000_000;
  const SHELL = siteDetailsPath(A.siteId);
  /**
   * The captured Client answer shape: VR_Client_API v2.28.0 (origin/stable) answers `GET /tenant/siteVersion`
   * and the fleet `version` with `newerSiteVersion` (src/shared/siteVersion.js), which returns `.toISOString()`,
   * so K always carries milliseconds and `Z`.
   */
  const captured = (ms: number) => new Date(ms).toISOString();
  type Shell = { pages: Array<{ slug: string }>; updatedAt: string | null };
  type Seen = { path: string; authorization: string | null; origin: string | null };
  let seen: Seen[] = [];
  let held = new Map<string, number>();
  /** The stored site: what both endpoints answer. */
  const site = { updatedAt: '' };
  const envelope = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200 });

  beforeEach(() => {
    seen = [];
    held = new Map();
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      const headers = new Headers(init?.headers);
      const path = `${url.pathname}${url.search}`;
      seen.push({ path, authorization: headers.get('authorization'), origin: headers.get('origin') });
      const key = `${headers.get('authorization')}|${headers.get('origin') ?? ''}|${path}`;
      held.set(key, (held.get(key) ?? 0) + 1);
      if (url.pathname === '/tenant/siteVersion') return envelope({ siteId: A.siteId, updatedAt: site.updatedAt });
      return envelope({ pages: [{ slug: 'about' }], updatedAt: site.updatedAt });
    }) as typeof fetch; // the stub implements only the call shape doClientFetch and the edge map use
  });

  const config = { baseUrl: BASE, apiKey: A.apiKey };
  /** A fresh fence for site A whose probe is the real `GET /tenant/siteVersion` through `doClientFetch`. */
  const freshFence = () =>
    createSiteVersionFence({
      siteId: A.siteId,
      probe: (signal) => doClientFetch(config, siteVersionPath(A.siteId), null, { signal }),
      now: () => Date.now(),
      startTimeout: (ms, fn) => {
        const timer = setTimeout(fn, ms);
        return { cancel: () => clearTimeout(timer) };
      },
      startStopwatch: () => {
        const start = performance.now();
        return { awakeMs: () => performance.now() - start, stop: () => {} };
      },
    });
  /** One full-reader render of the shell, its reads composed as `readSiteDetails` and `clientFetchCached` compose them. */
  const renderShell = (fence: ReturnType<typeof freshFence>, version: string) => {
    const upstream = (readPath: string, signal: AbortSignal) =>
      doClientFetch<Shell>(config, contentReadPath(readPath, version), null, { signal });
    return fence.resolve<Shell | null>(
      'full',
      {
        cached: (readPath, signal) => upstream(readPath, signal),
        fresh: async (signal) => ({ value: await upstream(versionedPath(SHELL, new Date().toISOString()), signal), refused: false }),
        plain: (signal) => upstream(SHELL, signal),
        floor: () => null,
      },
      SHELL,
      (value) => value !== null,
    );
  };
  const siteDetailsKeys = () => [...held].filter(([key]) => key.includes('/tenant/siteDetails'));
  const siteDetailsSeen = () => seen.filter((s) => s.path.startsWith('/tenant/siteDetails'));

  test('the composition is the source: readSiteDetails hands the fence clientFetchCached, which reads contentReadPath(path, version)', () => {
    const client = fs.readFileSync(new URL('./api/client.ts', import.meta.url), 'utf8');
    const shell = fs.readFileSync(new URL('./api/siteData/index.tsx', import.meta.url), 'utf8');
    assert.match(client, /async \(\) => readAndKeep\(contentReadPath\(path, version\)\)/);
    assert.match(client, /doClientFetch<T>\(api, readPath, null, readInit/);
    assert.match(shell, /cached: \(readPath, signal, onRefused\) =>\s+read\(readPath, signal/);
    assert.match(shell, /clientFetchCached<SiteDetailsResponse \| null>\(\s+readPath,/);
  });

  test('ALLOW: map plus render on the captured shape: one upstream siteDetails key, hit twice, the two URLs byte-equal', async () => {
    site.updatedAt = captured(V);
    const token = versionToken(site.updatedAt);
    assert.equal(versionedPath(SHELL, site.updatedAt), contentReadPath(SHELL, token), 'the pin: the V step equals the map path');

    const map = await getEdgeSiteMap({ ...A, version: token });
    assert.deepEqual([...(map?.slugs ?? [])], ['about']);
    const out = await renderShell(freshFence(), token);
    assert.equal(out.value?.updatedAt, site.updatedAt, 'the render served the live shell');
    assert.equal(out.stale, false);

    assert.ok(seen.some((s) => s.path === siteVersionPath(A.siteId)), 'the render ran the probe');
    const reads = siteDetailsSeen();
    assert.equal(reads.length, 2, 'the map read, then the render read');
    assert.equal(reads[0].path, reads[1].path, 'byte-equal');
    assert.equal(reads[0].path, contentReadPath(SHELL, token));
    assert.deepEqual(reads.map((s) => [s.authorization, s.origin]), [[A.apiKey, null], [A.apiKey, null]]);
    assert.equal(siteDetailsKeys().length, 1, 'ONE edge key: the render read is the second hit on the map read');
    assert.equal(siteDetailsKeys()[0][1], 2);
  });

  test('REFUSE: a K without milliseconds (same instant) misses the map key: two upstream siteDetails reads', async () => {
    site.updatedAt = captured(V).replace(/\.\d{3}Z$/, 'Z');
    const token = versionToken(site.updatedAt);
    assert.equal(token, String(V), 'the same instant, so the same map token');
    assert.notEqual(versionedPath(SHELL, site.updatedAt), contentReadPath(SHELL, token), 'the pin fails on this shape');

    await getEdgeSiteMap({ ...A, version: token });
    const out = await renderShell(freshFence(), token);
    assert.equal(out.value?.updatedAt, site.updatedAt);
    const reads = siteDetailsSeen();
    assert.equal(reads.length, 2);
    assert.notEqual(reads[0].path, reads[1].path);
    assert.equal(siteDetailsKeys().length, 2, 'two edge keys: the render read is a second upstream read');
  });

  test('REFUSE: the site moves to V+1 with the map held at V: the render reads V+1 on its own key and is never served V', async () => {
    site.updatedAt = captured(V);
    const fence = freshFence();
    await getEdgeSiteMap({ ...A, version: versionToken(site.updatedAt) });
    await renderShell(fence, versionToken(site.updatedAt));
    assert.equal(siteDetailsKeys().length, 1);

    // A save: the stored version moves, the webhook marks the probe due; no map reset.
    site.updatedAt = captured(V + 1);
    fence.markProbeDue();
    const next = versionToken(site.updatedAt);
    const map = await getEdgeSiteMap({ ...A, version: next });
    assert.deepEqual([...(map?.slugs ?? [])], ['about'], 'the map is held at V inside its 300 s');
    assert.equal(siteDetailsSeen().length, 2, 'the held map made no read');

    const out = await renderShell(fence, next);
    assert.equal(out.value?.updatedAt, captured(V + 1), 'the render answered V+1, never the V copy');
    const reads = siteDetailsSeen();
    assert.equal(reads.length, 3);
    assert.equal(reads[2].path, versionedPath(SHELL, captured(V + 1)));
    assert.equal(siteDetailsKeys().length, 2, 'V+1 is its own key');
    assert.deepEqual(siteDetailsKeys().map(([, hits]) => hits), [2, 1]);
  });
});
