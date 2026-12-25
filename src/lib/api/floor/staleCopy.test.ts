import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripComments } from '../../source/stripComments.ts';
import * as seamModule from './seam.ts';
import { createFailureMemo } from '../failureMemo.ts';
import { isFloorValue, markFloorValue } from './floorValue.ts';
import { siteDetailsPath } from '../readPaths.ts';
import { createSiteVersionFence } from '../../cacheInvalidation.ts';
import { DegradedUpstreamError, refuseNegativeClaimFromFloor } from '../siteData/degraded.ts';
import { nextDataCache } from './nextDataCache.testSupport.ts';

/**
 * RW-w1-5 (release E re-walk H-12, TPL-10's missing-page leg): with the Client paused, only the
 * first missing-page request per site refused (500, no-store); every later one answered a 404 with
 * `s-maxage=60`. The run log showed why: Next's data cache handed the shell's copy back past its
 * window and its background refresh failed ("revalidating cache with key ... 502").
 *
 * Every layer the shell read passes through is the real one here except the network and the
 * storage under Next's data cache: Next 16.4's own `unstable_cache` (./nextDataCache.testSupport.ts),
 * the seam with the real failure memo (`readCachedWithFloor`), the site version fence
 * (`createSiteVersionFence`), and the route's guard (`refuseNegativeClaimFromFloor`). The request
 * below mirrors `readSiteDetails` (../siteData/index.tsx): the shell is marked like the floor when
 * the fence calls it stale or it is a floor value, then a page the shell lacks is a 404 unless the
 * guard refuses.
 *
 * Namespace import, so at the base (no `watchDataCacheRefresh`) the read is the base's plain data
 * cache read, and each REFUSE row fails on its own assertion rather than the file failing to load.
 */

const SITE = 'c3'.repeat(12);
const SHELL = siteDetailsPath(SITE);
const WINDOW_S = 60;

type Shell = { pages: string[]; updatedAt: string };
type Watch = {
  callback: () => Promise<Shell | null>;
  settle(answer: Shell | null, signal?: AbortSignal | null): Promise<Shell | null>;
};
const watchDataCacheRefresh = (seamModule as unknown as Record<string, unknown>).watchDataCacheRefresh as // undefined at the base, checked below
  | ((read: () => Promise<Shell | null>) => Watch)
  | undefined;

/** One fake Client: the stored shell, up, down (a 502 at once) or hanging until its read aborts. */
function fakeClient() {
  const state = { pages: ['about', 'menu'], updatedAt: '2026-12-14T11:29:27.652Z', mode: 'up' as 'up' | 'down' | 'hang', calls: 0 };
  return {
    state,
    read(signal?: AbortSignal | null): Promise<Shell> {
      state.calls += 1;
      if (state.mode === 'down') return Promise.reject(new Error('VR_Client_API 502: local Client API: ECONNREFUSED'));
      if (state.mode === 'hang') {
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      }
      return Promise.resolve({ pages: [...state.pages], updatedAt: state.updatedAt });
    },
  };
}

/** One shared server: its data cache, failure memo and fence, and one request's shell read and route verdict. */
function server(client: ReturnType<typeof fakeClient>) {
  const dc = nextDataCache();
  const memo = createFailureMemo();
  const lines: Array<{ answeredBy: string; stale: boolean }> = [];
  const fence = createSiteVersionFence({
    siteId: SITE,
    probe: async (signal) => client.read(signal).then((s) => ({ siteId: SITE, updatedAt: s.updatedAt })),
    now: Date.now,
    // Real timers, 100 times faster than the fence's own deadlines, so a hung read ends in about 55 ms.
    startTimeout: (ms, onExpire) => {
      const timer = setTimeout(onExpire, ms / 100);
      return { cancel: () => clearTimeout(timer) };
    },
    startStopwatch: () => {
      const start = performance.now();
      return { awakeMs: () => (performance.now() - start) * 100, stop: () => {} };
    },
    onDegraded: (line) => lines.push(line),
  });

  /** The shell's data cache read, as `clientFetchCached` makes it for `readSiteDetails`. */
  const cachedRead = (readPath: string, signal: AbortSignal) =>
    seamModule.readCachedWithFloor<Shell | null>(
      { memo, floor: null, now: Date.now },
      {
        path: readPath,
        floorPath: SHELL,
        fallback: null,
        floorOptOut: false,
        preview: null,
        read: async () => {
          const upstream = () => client.read(signal);
          if (!watchDataCacheRefresh) return dc.unstable_cache(upstream, ['vr-client-api', SITE, readPath], { revalidate: WINDOW_S })();
          const watch = watchDataCacheRefresh(upstream);
          const answer = await dc.unstable_cache(watch.callback, ['vr-client-api', SITE, readPath], { revalidate: WINDOW_S })();
          return watch.settle(answer, signal);
        },
        onFailure: () => {},
        onFallback: () => {},
      },
    );

  /** One request for `page` by a reader of class `reader`: the route's answer and the shell it drew on. */
  async function request(page: string, reader: 'known' | 'full' = 'known') {
    const { value, settled } = await dc.inRequest(async () => {
      const r = await fence.resolve<Shell | null>(
        reader,
        {
          cached: (path, signal) => cachedRead(path, signal),
          plain: (signal) => cachedRead(SHELL, signal),
          fresh: async (signal) => ({ value: await client.read(signal).catch(() => null), refused: false }),
          floor: () => null,
        },
        SHELL,
        (v) => v !== null && !isFloorValue(v),
      );
      const fromFloor = r.stale || isFloorValue(r.value);
      const siteData = { pageConfigs: r.value?.pages ?? [] };
      const built = fromFloor ? markFloorValue(siteData) : siteData;
      let status: 200 | 404 | 500;
      if (built.pageConfigs.includes(page)) status = 200;
      else {
        try {
          refuseNegativeClaimFromFloor(built);
          status = 404;
        } catch (err) {
          assert.ok(err instanceof DegradedUpstreamError, 'only the refusal is caught');
          status = 500;
        }
      }
      return { status, stale: r.stale, pages: built.pageConfigs };
    });
    // What Next awaits after the response, at most 500 ms: a refresh nothing aborts can hang (the base).
    await Promise.race([settled, new Promise((resolve) => setTimeout(resolve, 500))]);
    return value;
  }
  return { dc, request, lines };
}

test('precondition: the real Next data cache serves a copy past its window at once and refreshes it in the background', async () => {
  const client = fakeClient();
  const s = server(client);
  assert.equal((await s.request('about')).status, 200, 'Client up: the copy is written');
  assert.equal(s.dc.size(), 1);
  s.dc.age((WINDOW_S + 60) * 1000);
  client.state.mode = 'down';
  const callsBefore = client.state.calls;
  const r = await s.request('about');
  assert.equal(r.status, 200, 'an existing page still renders from the copy');
  assert.equal(client.state.calls, callsBefore + 1, 'one refresh went upstream behind the copy, and failed');
});

test('REFUSE (RW-w1-5): Client down, copy past its window, refresh failing: every missing-page request refuses, the second and third too', async () => {
  const client = fakeClient();
  const s = server(client);
  await s.request('about');
  s.dc.age((WINDOW_S + 60) * 1000);
  client.state.mode = 'down';
  for (const n of [1, 2, 3]) {
    const r = await s.request(`walk-h12-not-a-page-${n}`);
    assert.equal(r.status, 500, `request ${n} inside the outage: refused (500, DegradedUpstreamError), never a cacheable 404`);
    assert.equal(r.stale, true, `request ${n}: the shell is stale`);
  }
});

test('REFUSE (RW-w1-5): the same outage still renders every existing page (200) from the marked copy', async () => {
  const client = fakeClient();
  const s = server(client);
  await s.request('about');
  s.dc.age((WINDOW_S + 60) * 1000);
  client.state.mode = 'down';
  for (const page of ['about', 'menu', 'about']) {
    const r = await s.request(page);
    assert.equal(r.status, 200, `${page}: renders`);
    assert.deepEqual(r.pages, ['about', 'menu'], 'from the copy');
  }
});

test('REFUSE (RW-w1-5): a refresh that hangs is cut at the read deadline, and the missing page refuses', async () => {
  const client = fakeClient();
  const s = server(client);
  await s.request('about');
  s.dc.age((WINDOW_S + 60) * 1000);
  client.state.mode = 'hang';
  const started = performance.now();
  const r = await s.request('never-made');
  assert.equal(r.status, 500, 'refused, never a 404');
  assert.ok(performance.now() - started < 2_000, 'bounded by the deadline, not hung');
});

test('ALLOW (RW-w1-5): Client up, copy past its window, the refresh answers: the newest shell is served and a missing page is a 404', async () => {
  const client = fakeClient();
  const s = server(client);
  await s.request('about');
  s.dc.age((WINDOW_S + 60) * 1000);
  client.state.pages = ['about', 'menu', 'new-page'];
  const r = await s.request('never-made');
  assert.equal(r.status, 404, 'a page the live site lacks is not found');
  assert.equal(r.stale, false);
  assert.deepEqual(r.pages, ['about', 'menu', 'new-page'], 'the refreshed shell, not the old copy');
  assert.equal((await s.request('new-page')).status, 200, 'a page made after the copy renders');
});

test('ALLOW control: a copy inside its window answers with no upstream read, as any healthy request in that window does', async () => {
  const client = fakeClient();
  const s = server(client);
  await s.request('about');
  const callsBefore = client.state.calls;
  const r = await s.request('never-made');
  assert.equal(r.status, 404);
  assert.equal(client.state.calls, callsBefore, 'no upstream read inside the window');
});

/*
 * Review 1 B1 (anti-pattern #17): the rows above build the watched read themselves, so they cannot see whether the
 * product switches it on. `client.ts` and `siteData/index.tsx` cannot load under this runner (`server-only`, Next), so
 * the two lines that switch it on are read from their source with comments blanked (the cacheTags.test.ts and
 * cartCheckoutRefusal.test.ts precedent). Removing either one brings RW-w1-5 back; this row then goes red.
 */
test('B1 wiring: the shell read asks for the watched read, and clientFetchCached runs exactly the watched read the rows above drive', () => {
  const index = stripComments(readFileSync(new URL('../siteData/index.tsx', import.meta.url), 'utf8'));
  const client = stripComments(readFileSync(new URL('../client.ts', import.meta.url), 'utf8'));

  // The readSiteDetails `clientFetchCached(` call, found first so a moved call fails here and not on a blank slice.
  const readStart = index.indexOf('async function readSiteDetails()');
  assert.ok(readStart > -1, 'readSiteDetails is found');
  const callStart = index.indexOf('clientFetchCached<SiteDetailsResponse | null>(', readStart);
  assert.ok(callStart > readStart, "readSiteDetails' clientFetchCached call is found");
  const call = index.slice(callStart, index.indexOf(');', callStart));
  // (a) its options carry the switch.
  assert.ok(call.includes('{ floorPath: path, watchRefresh: true, ...opts }'), `the shell read asks for watchRefresh: ${call}`);

  // The `const cached =` block of clientFetchCached.
  const fnStart = client.indexOf('export async function clientFetchCached<T>(');
  assert.ok(fnStart > -1, 'clientFetchCached is found');
  const blockStart = client.indexOf('const cached = opts?.watchRefresh', fnStart);
  assert.ok(blockStart > fnStart, 'the cached read switches on opts?.watchRefresh');
  const block = client.slice(blockStart, client.indexOf(': plainCached;', blockStart) + ': plainCached;'.length);
  assert.ok(block.endsWith(': plainCached;'), `the unwatched arm is the plain read: ${block}`);
  // (b) the watched arm hands Next the watch's callback, under the same key and options as the plain read.
  assert.ok(block.includes('const watch = watchDataCacheRefresh<T>(() => readAndKeep(contentReadPath(path, version)));'), block);
  assert.ok(block.includes('await unstable_cache(watch.callback, dataCacheKey(siteId, version, path), cacheOptions)()'), block);
  const plain = client.slice(client.indexOf('const plainCached = unstable_cache(', fnStart), blockStart);
  assert.ok(plain.includes('dataCacheKey(siteId, version, path)') && plain.includes('cacheOptions'), 'the plain read uses the same key and options');
  // (c) it answers through settle, bounded by the read's own signal.
  assert.ok(block.includes('return watch.settle(answer, init?.signal);'), block);
  // And `cached` is the read the seam runs for a read that is neither fresh nor plain.
  // Site-server capacity T7 (review pass 1 B2): the choice is named `upstream` and the seam runs it, inside the
  // render-read deadline when one applies (./readDeadline.ts), so `cached` is still the read it runs.
  assert.ok(client.includes('const upstream = opts?.fresh ? fresh : opts?.uncached ? uncached : cached;'), 'the seam runs `cached`');
  assert.ok(client.includes('() => withReadDeadline(deadlineMs, cut, upstream) : upstream;'), 'with or without the deadline');
  assert.match(client, /\n\s+read,\n/, 'the seam is handed that read');
});
