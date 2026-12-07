import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  getEdgeSiteMap,
  isSiteFrozen,
  peekEdgeSiteMap,
  __resetEdgeSiteMapCacheForTests,
} from './edgeSiteMap.ts';

// R-SPIKE-SERVER T6: the edge site map keyed by site. Two sites on one server each keep their own
// map and frozen verdict, and neither evicts the other.

delete process.env.VIVREAL_SPIKE_FIXTURES;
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
