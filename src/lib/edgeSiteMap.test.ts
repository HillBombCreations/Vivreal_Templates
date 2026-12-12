import { test } from 'node:test';
import assert from 'node:assert/strict';
// Explicit .ts extension: runs under `node --experimental-strip-types --test`.
import {
  isSkippablePath,
  firstPathSegment,
  isLiveContentPath,
  isSelfRedirectLoop,
  getEdgeSiteMap,
  isSiteFrozen,
  COLD_FETCH_DEADLINE_MS,
  TTL_MS,
  __resetEdgeSiteMapCacheForTests,
  __setCacheFetchedAtForTests,
  __setFrozenObservedAtForTests,
  __setLastFailureAtForTests,
  type EdgeSite,
} from './edgeSiteMap.ts';

// docs/bugs/templates-soft-404-and-301-status, Change 1a — the SWR module
// cache middleware.ts consults before resolving an authored redirect to a
// real 301. Every case here must FAIL against the un-implemented module.

// getEdgeSiteMap(SITE) tests below drive the network layer via a mocked global
// `fetch`. fetchSiteMap() reads API_KEY/SITE_ID call-time and short-circuits
// before ever calling fetch when either is unset (review pass 1 hardening
// note, "guard the env before fetching") — set them here once so those tests
// exercise the mocked fetch, not the guard. The guard itself gets its own
// dedicated test below, which temporarily clears them.
// Release E: the edge map is per site; its site and key come from the site context, never the process.
const SITE: EdgeSite = { siteId: 'test-site-id', apiKey: 'test-api-key' };

test('isSkippablePath: /_next/* is skipped', () => {
  assert.equal(isSkippablePath(new URL('https://example.com/_next/static/chunk.js')), true);
});

test('isSkippablePath: /api/* is skipped', () => {
  assert.equal(isSkippablePath(new URL('https://example.com/api/contact')), true);
});

test('isSkippablePath: an extension-bearing path is skipped', () => {
  assert.equal(isSkippablePath(new URL('https://example.com/robots.txt')), true);
  assert.equal(isSkippablePath(new URL('https://example.com/favicon.ico')), true);
});

test('isSkippablePath: the vivreal_preview search param is skipped, regardless of path', () => {
  assert.equal(
    isSkippablePath(new URL('https://example.com/pages/contact-us?vivreal_preview=abc123')),
    true,
  );
  // Even an EMPTY preview value must skip -- presence of the param is what
  // matters (matches `URLSearchParams#has`, not a truthy-value check).
  assert.equal(
    isSkippablePath(new URL('https://example.com/pages/contact-us?vivreal_preview=')),
    true,
  );
});

test('isSkippablePath: an ordinary document path is NOT skipped', () => {
  assert.equal(isSkippablePath(new URL('https://example.com/pages/contact-us')), false);
  assert.equal(isSkippablePath(new URL('https://example.com/')), false);
});

test('firstPathSegment: extracts the first non-empty segment', () => {
  assert.equal(firstPathSegment('/pages/contact-us'), 'pages');
  assert.equal(firstPathSegment('/shop'), 'shop');
  assert.equal(firstPathSegment('/'), '');
});

test('isLiveContentPath: the root path is always live', () => {
  assert.equal(isLiveContentPath('/', new Set()), true);
});

test('REFUSE isLiveContentPath: privacy/terms with no stored page are NOT live', () => {
  // The route 404s both when the site stores no page there (owner decision
  // 2026-10-14), so there is no live content for a redirect to shadow.
  assert.equal(isLiveContentPath('/privacy', new Set()), false);
  assert.equal(isLiveContentPath('/terms', new Set(['about'])), false);
});

test('ALLOW isLiveContentPath: a stored privacy/terms page is live like any other page', () => {
  const slugs = new Set(['privacy', 'terms']);
  assert.equal(isLiveContentPath('/privacy', slugs), true);
  assert.equal(isLiveContentPath('/terms', slugs), true);
});

test('isLiveContentPath: the checkout result pages are always live, so a redirect cannot shadow them', () => {
  // The route serves both on every site (src/lib/pages/builtInPages.ts). An
  // authored redirect at either URL would send a paying buyer away from the
  // confirmation and the receipt that fires from it.
  assert.equal(isLiveContentPath('/checkoutsuccess', new Set()), true);
  assert.equal(isLiveContentPath('/checkoutcancel', new Set()), true);
  // Exact segment only: near misses are ordinary paths.
  assert.equal(isLiveContentPath('/checkout', new Set()), false);
  assert.equal(isLiveContentPath('/CheckoutSuccess', new Set()), false);
});

test('isLiveContentPath: first-segment-matches-a-live-slug ⇒ live (never shadow live content)', () => {
  const slugs = new Set(['shop', 'contact']);
  assert.equal(isLiveContentPath('/shop', slugs), true);
  assert.equal(isLiveContentPath('/shop/some-product', slugs), true);
});

test('isLiveContentPath: a path with no matching slug is NOT live', () => {
  const slugs = new Set(['shop', 'contact']);
  assert.equal(isLiveContentPath('/pages/contact-us', slugs), false);
});

test('isSelfRedirectLoop: target normalises equal to the request path ⇒ loop', () => {
  assert.equal(isSelfRedirectLoop('/old-page', '/old-page'), true);
  // Trailing-slash-insensitive.
  assert.equal(isSelfRedirectLoop('/old-page/', '/old-page'), true);
  assert.equal(isSelfRedirectLoop('/old-page', '/old-page/'), true);
});

test('isSelfRedirectLoop: a genuinely different target is NOT a loop', () => {
  assert.equal(isSelfRedirectLoop('/pages/contact-us', '/contact'), false);
});

test('isSelfRedirectLoop: an absolute-URL target pointing at the same path IS a loop (resolved-pathname compare, not raw-string)', () => {
  assert.equal(isSelfRedirectLoop('/contact', 'https://thissite.com/contact'), true);
});

// isSameOriginRedirectTarget's own decision-table tests moved to
// `redirects.test.ts` (docs/bugs/templates-soft-404-and-301-status, Change A)
// when the predicate relocated to `@/lib/redirects` — it is now shared by
// `middleware.ts` AND `src/app/sr/[site]/[v]/[slug]/[itemId]/page.tsx`'s
// `redirectOrNotFound()`, not an edge-only concern.

test('getEdgeSiteMap: empty/absent redirect map ⇒ no redirect resolvable (redirects is [])', async () => {
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
  (globalThis as any).fetch = async () =>
    new Response(
      JSON.stringify({
        success: true,
        data: { pages: [{ slug: 'shop' }], siteDetails: { values: {} } },
        error: null,
      }),
      { status: 200 },
    );
  try {
    const map = await getEdgeSiteMap(SITE);
    assert.ok(map);
    assert.deepEqual(map!.redirects, []);
    assert.ok(map!.slugs.has('shop'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('getEdgeSiteMap: dual-source read prefers raw.redirects, falls back to siteDetails.values.redirects', async () => {
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  const topLevelRedirects = [{ from: '/a', to: '/a2', status: 301 }];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
  (globalThis as any).fetch = async () =>
    new Response(
      JSON.stringify({
        success: true,
        data: {
          pages: [],
          redirects: topLevelRedirects,
          siteDetails: { values: { redirects: [{ from: '/b', to: '/b2', status: 301 }] } },
        },
        error: null,
      }),
      { status: 200 },
    );
  try {
    const map = await getEdgeSiteMap(SITE);
    assert.ok(map);
    assert.deepEqual(map!.redirects, topLevelRedirects);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('getEdgeSiteMap: values-only redirects are read when the top-level field is absent', async () => {
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  const valuesRedirects = [{ from: '/pages/contact-us', to: '/contact', status: 301 }];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
  (globalThis as any).fetch = async () =>
    new Response(
      JSON.stringify({
        success: true,
        data: { pages: [], siteDetails: { values: { redirects: valuesRedirects } } },
        error: null,
      }),
      { status: 200 },
    );
  try {
    const map = await getEdgeSiteMap(SITE);
    assert.ok(map);
    assert.deepEqual(map!.redirects, valuesRedirects);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('getEdgeSiteMap: fail-open on a non-2xx upstream response returns null when there is no prior cache', async () => {
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
  (globalThis as any).fetch = async () => new Response('boom', { status: 500 });
  try {
    const map = await getEdgeSiteMap(SITE);
    assert.equal(map, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('getEdgeSiteMap: fail-open on a thrown network error returns null when there is no prior cache', async () => {
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
  (globalThis as any).fetch = async () => {
    throw new Error('network unreachable');
  };
  try {
    const map = await getEdgeSiteMap(SITE);
    assert.equal(map, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('getEdgeSiteMap: a FRESH cache returns the cached value without ever calling fetch', async () => {
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  const goodRedirects = [{ from: '/old', to: '/new', status: 301 }];
  try {
    // First call populates the module-scope cache with a good value.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
    (globalThis as any).fetch = async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: { pages: [], redirects: goodRedirects, siteDetails: { values: {} } },
          error: null,
        }),
        { status: 200 },
      );
    const first = await getEdgeSiteMap(SITE);
    assert.ok(first);
    assert.deepEqual(first!.redirects, goodRedirects);

    // Second call: cache is fresh (TTL 300s, untouched), so this must return
    // the SAME cached value without even attempting the network -- proven by
    // pointing fetch at a failing implementation and asserting no throw +
    // same data. This is the fresh-cache short-circuit at edgeSiteMap.ts:191,
    // a distinct property from the STALE-cache fail-open path below.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
    (globalThis as any).fetch = async () => new Response('boom', { status: 500 });
    const second = await getEdgeSiteMap(SITE);
    assert.ok(second);
    assert.deepEqual(second!.redirects, goodRedirects);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// review pass 1, Item 3a -- the prior version of this test (renamed above)
// claimed to test fail-open but never exercised it: with a FRESH cache,
// getEdgeSiteMap(SITE) returns at edgeSiteMap.ts:191 before any network call, so
// the test passed identically with the last-known fallback deleted entirely.
// This test forces the cache STALE via __setCacheFetchedAtForTests (rather
// than waiting out the real 300s TTL) so the refresh path actually runs, then
// makes that refresh fail, and asserts the real fail-open property: a stale
// cache + a failing refresh still serves the last-known value. Confirmed to
// FAIL (assert.ok(second) throws) if the `if (value) cache = ...` fallback in
// getEdgeSiteMap's `.then` is replaced with an unconditional overwrite.
test('getEdgeSiteMap: STALE cache + a failing refresh still serves the last-known value (fail-open)', async () => {
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  const goodRedirects = [{ from: '/old', to: '/new', status: 301 }];
  try {
    // First call populates the module-scope cache with a good value.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
    (globalThis as any).fetch = async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: { pages: [], redirects: goodRedirects, siteDetails: { values: {} } },
          error: null,
        }),
        { status: 200 },
      );
    const first = await getEdgeSiteMap(SITE);
    assert.ok(first);
    assert.deepEqual(first!.redirects, goodRedirects);

    // Force staleness without waiting 300s of real time.
    __setCacheFetchedAtForTests(Date.now() - TTL_MS - 1);

    // The background refresh this triggers must fail.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
    (globalThis as any).fetch = async () => new Response('boom', { status: 500 });

    const second = await getEdgeSiteMap(SITE);
    assert.ok(second, 'stale cache + failing refresh must still return the last-known value');
    assert.deepEqual(second!.redirects, goodRedirects);

    // Let the (failing) background refresh settle before restoring fetch, so
    // it never observes the finally block's original fetch mid-flight.
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// review pass 1 hardening note -- "guard the env before fetching." Release E: no site, or a site
// with no id or no key, short-circuits the same way.
test('getEdgeSiteMap: a missing site, site id or key short-circuits before any network call', async () => {
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  let fetchCalled = false;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
  (globalThis as any).fetch = async () => {
    fetchCalled = true;
    throw new Error('fetch must never be called for a site with no id or key');
  };
  try {
    for (const site of [undefined, null, { siteId: '', apiKey: 'test-api-key' }, { siteId: 'test-site-id', apiKey: '' }]) {
      assert.equal(await getEdgeSiteMap(site), null, JSON.stringify(site));
    }
    assert.equal(fetchCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// review pass 1 hardening note -- "negative caching."
test('getEdgeSiteMap: negative cache -- a second call within the failure window skips the network entirely', async () => {
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  let fetchCallCount = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
  (globalThis as any).fetch = async () => {
    fetchCallCount += 1;
    return new Response('boom', { status: 500 });
  };
  try {
    const first = await getEdgeSiteMap(SITE);
    assert.equal(first, null);
    assert.equal(fetchCallCount, 1);

    // Second call, still within NEGATIVE_CACHE_MS of the first failure (real
    // elapsed time here is milliseconds) -- must not re-attempt the network.
    const second = await getEdgeSiteMap(SITE);
    assert.equal(second, null);
    assert.equal(fetchCallCount, 1, 'negative cache should have skipped this network call');
  } finally {
    globalThis.fetch = originalFetch;
  }
});


// ─────────────────────────────────────────────────────────────────────────────
// Billing-freeze verdict
//
// The gate this feeds takes a customer's site off the internet, so the tests
// that matter most here are the FAIL-OPEN ones. A false positive shows a
// paying customer's visitors an "unavailable" page, which is far worse than a
// frozen site serving for another minute.
// ─────────────────────────────────────────────────────────────────────────────

/** Drive one getEdgeSiteMap(SITE) call against a stubbed upstream response. */
async function withUpstream(makeResponse: () => Response, run: () => void | Promise<void>) {
  const originalFetch = globalThis.fetch;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
  (globalThis as any).fetch = async () => makeResponse();
  try {
    await getEdgeSiteMap(SITE);
    await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// The `error` sentence here is SAMPLE DATA and is never asserted: the gate is
// the `code`. The 'totally different wording' case below is the control that
// proves it, and VR_Client_API rewording this sentence (which it has now done)
// froze exactly as many sites as before, which is the whole point of the code.
const frozenBody = JSON.stringify({
  success: false,
  data: null,
  error: 'This site is paused. The owner can turn it back on any time from their Vivreal account.',
  code: 'GroupFrozen',
});

const okBody = JSON.stringify({
  success: true,
  data: { pages: [{ slug: 'shop' }], siteDetails: { values: {} } },
  error: null,
});

test('isSiteFrozen: false before anything has been observed', () => {
  __resetEdgeSiteMapCacheForTests();
  assert.equal(isSiteFrozen(SITE), false);
});

test('isSiteFrozen: a 400 carrying code GroupFrozen is a freeze', async () => {
  __resetEdgeSiteMapCacheForTests();
  await withUpstream(
    () => new Response(frozenBody, { status: 400 }),
    () => {
      assert.equal(isSiteFrozen(SITE), true);
    },
  );
});

test('isSiteFrozen: gates on the CODE, not on the human sentence', async () => {
  // Rewording the message must never un-freeze a site, so the code alone
  // decides. Same status, same shape, only the sentence differs.
  __resetEdgeSiteMapCacheForTests();
  await withUpstream(
    () =>
      new Response(
        JSON.stringify({ success: false, data: null, error: 'totally different wording', code: 'GroupFrozen' }),
        { status: 400 },
      ),
    () => {
      assert.equal(isSiteFrozen(SITE), true);
    },
  );
});

test('isSiteFrozen: an ordinary validation 400 is NOT a freeze', async () => {
  // The reason a code was added upstream at all: GroupFrozen and
  // IntegrationNotActive are BOTH 400, so status cannot discriminate.
  __resetEdgeSiteMapCacheForTests();
  await withUpstream(
    () =>
      new Response(
        JSON.stringify({ success: false, data: null, error: 'siteId is required' }),
        { status: 400 },
      ),
    () => {
      assert.equal(isSiteFrozen(SITE), false);
    },
  );
});

test('isSiteFrozen: a DIFFERENT CustomError code at 400 is NOT a freeze', async () => {
  __resetEdgeSiteMapCacheForTests();
  await withUpstream(
    () =>
      new Response(
        JSON.stringify({
          success: false,
          data: null,
          error: "That integration isn't active",
          code: 'IntegrationNotActive',
        }),
        { status: 400 },
      ),
    () => {
      assert.equal(isSiteFrozen(SITE), false);
    },
  );
});

test('isSiteFrozen: a 402 quota denial is NOT a freeze', async () => {
  // 402 is the quota / spending-cap path, a different state with different
  // copy. Only 400 + GroupFrozen freezes.
  __resetEdgeSiteMapCacheForTests();
  await withUpstream(
    () =>
      new Response(
        JSON.stringify({ success: false, data: null, error: 'Monthly API usage quota reached.' }),
        { status: 402 },
      ),
    () => {
      assert.equal(isSiteFrozen(SITE), false);
    },
  );
});

test('isSiteFrozen: a 500 is NOT a freeze', async () => {
  __resetEdgeSiteMapCacheForTests();
  await withUpstream(
    () => new Response('upstream exploded', { status: 500 }),
    () => {
      assert.equal(isSiteFrozen(SITE), false);
    },
  );
});

test('isSiteFrozen: an unreadable 400 body fails OPEN', async () => {
  // Cannot confirm a freeze, so must not claim one.
  __resetEdgeSiteMapCacheForTests();
  await withUpstream(
    () => new Response('<html>gateway error</html>', { status: 400 }),
    () => {
      assert.equal(isSiteFrozen(SITE), false);
    },
  );
});

test('isSiteFrozen: a successful read clears a previous freeze immediately', async () => {
  // This is what makes UNFREEZING fast. The customer paid and is waiting; the
  // first good read on this instance must bring the site back with no
  // separate signal and no webhook.
  __resetEdgeSiteMapCacheForTests();
  await withUpstream(
    () => new Response(frozenBody, { status: 400 }),
    () => {
      assert.equal(isSiteFrozen(SITE), true);
    },
  );
  // Cross the negative-cache window WITHOUT resetting the module, so the live
  // freeze verdict is still in place when the good read lands.
  __setLastFailureAtForTests(null);
  await withUpstream(
    () => new Response(okBody, { status: 200 }),
    () => {
      assert.equal(isSiteFrozen(SITE), false);
    },
  );
});

test('isSiteFrozen: a stale verdict fails OPEN', async () => {
  // If the upstream becomes unreachable while a site is frozen, the verdict
  // ages out and the site serves again. Never take a paying customer down
  // because the API blinked.
  __resetEdgeSiteMapCacheForTests();
  await withUpstream(
    () => new Response(frozenBody, { status: 400 }),
    () => {
      assert.equal(isSiteFrozen(SITE), true);
    },
  );
  __setFrozenObservedAtForTests(Date.now() - 90_001);
  assert.equal(isSiteFrozen(SITE), false, 'a verdict older than the TTL must not hold a site down');
});

test('isSiteFrozen: a transient error does NOT clear a live freeze', async () => {
  // Only a definitive answer moves the verdict. A 500 in the middle of a real
  // freeze must not un-freeze the site.
  __resetEdgeSiteMapCacheForTests();
  await withUpstream(
    () => new Response(frozenBody, { status: 400 }),
    () => {
      assert.equal(isSiteFrozen(SITE), true);
    },
  );
  await withUpstream(
    () => new Response('boom', { status: 500 }),
    () => {
      assert.equal(isSiteFrozen(SITE), true);
    },
  );
});

test('isSiteFrozen: reading it never issues a network call', () => {
  // middleware.ts consults this on every document request of every site. It
  // must be a pure read of the verdict getEdgeSiteMap(SITE) already refreshed.
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  let called = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
  (globalThis as any).fetch = async () => {
    called += 1;
    return new Response(okBody, { status: 200 });
  };
  try {
    isSiteFrozen(SITE);
    isSiteFrozen(SITE);
    assert.equal(called, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Amplify compute freezes the process between requests (2026-09-16, measured
// on Dougs Kitchen, The Comedy Collective and Waves of Grain). Two failures
// followed from that, and both must stay fixed.

/** What undici throws when a pooled socket died while the process was frozen. */
function deadSocket(code = 'ECONNRESET'): TypeError {
  return new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });
}

test('getEdgeSiteMap: a connection that died during a freeze is retried and the map loads', async () => {
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  let calls = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
  (globalThis as any).fetch = async () => {
    calls += 1;
    if (calls === 1) throw deadSocket('ETIMEDOUT');
    return new Response(okBody, { status: 200 });
  };
  console.warn = () => {};
  try {
    const map = await getEdgeSiteMap(SITE);
    assert.ok(map, 'a single dead socket must not fail the whole refresh open');
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
  }
});

test('getEdgeSiteMap: a freeze in the middle of a BACKGROUND refresh does not abort it on thaw', async (t) => {
  // Production: 33 of 40 edgeSiteMap aborts were logged 1 to 194 ms after an
  // invocation started, because the 800 ms wall-clock timer ran out while the
  // process was frozen and fired on thaw. Here a minute passes on the clock
  // while the fetch is pending, then the process "thaws" and the fetch answers.
  //
  // This case now runs on the BACKGROUND refresh path, which is the only path a
  // freeze can happen on: Amplify freezes the process when a RESPONSE is sent,
  // and a cold-cache request holds its response open until the map answers, so
  // the process cannot be frozen mid cold fetch. The cold path is deliberately
  // NOT exempt from the wall clock any more (see COLD_FETCH_DEADLINE_MS and the
  // cold-hang cases at the end of this file); the refresh path still is, and
  // that is what this asserts.
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  const gate: { release?: () => void } = {};
  let aborted = false;
  const refreshedBody = JSON.stringify({
    success: true,
    data: { pages: [{ slug: 'refreshed' }], siteDetails: { values: {} } },
    error: null,
  });
  try {
    // Warm the cache, so the next read takes the background-refresh path.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
    (globalThis as any).fetch = async () => new Response(okBody, { status: 200 });
    assert.ok(await getEdgeSiteMap(SITE), 'cache warmed');

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
    (globalThis as any).fetch = (_url: string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new DOMException('This operation was aborted', 'AbortError'));
        });
        gate.release = () => resolve(new Response(refreshedBody, { status: 200 }));
      });
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 });
    __setCacheFetchedAtForTests(Date.now() - TTL_MS - 1);

    const stale = await getEdgeSiteMap(SITE);
    assert.ok(stale, 'a stale cache answers immediately and arms the refresh');
    assert.ok(stale!.slugs.has('shop'), 'the stale value is the last-known one');
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(gate.release, 'the background refresh has started');

    t.mock.timers.setTime(Date.now() + 60_000); // frozen for a minute
    t.mock.timers.tick(100); // thawed: every overdue timer fires now
    assert.equal(aborted, false, 'the thaw must not abort a fetch that never got its 800 ms');

    gate.release!();
    let landed = false;
    for (let i = 0; i < 20 && !landed; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      const after = await getEdgeSiteMap(SITE);
      landed = after !== null && after.slugs.has('refreshed');
    }
    assert.ok(landed, 'the refresh completes after the thaw and lands in the cache');
  } finally {
    t.mock.timers.reset();
    globalThis.fetch = originalFetch;
  }
});

test('getEdgeSiteMap: a COLD fetch that is genuinely slow while awake is still aborted, now at COLD_FETCH_DEADLINE_MS not 800 ms (review-templates-183.md item 4)', async (t) => {
  // The bound a COLD (cache === null) lookup gets is COLD_FETCH_DEADLINE_MS,
  // not the warm FETCH_TIMEOUT_MS -- see `fetchSiteMap`'s own header. A cold
  // lookup must still not block forever on a hung upstream; it just gets
  // more time before it gives up. Awake time still counts in full.
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
  (globalThis as any).fetch = (_url: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(new DOMException('This operation was aborted', 'AbortError')),
      );
    });
  console.error = () => {};
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 });
  try {
    const pending = getEdgeSiteMap(SITE);
    await new Promise((resolve) => setImmediate(resolve));
    for (let i = 0; i < COLD_FETCH_DEADLINE_MS / 100 + 1; i += 1) t.mock.timers.tick(100);
    const map = await pending;
    assert.equal(map, null, `awake for over ${COLD_FETCH_DEADLINE_MS} ms with no answer still fails open`);
  } finally {
    t.mock.timers.reset();
    globalThis.fetch = originalFetch;
    console.error = originalError;
  }
});

test('getEdgeSiteMap: a COLD lookup landing between 800 ms and 1500 ms now succeeds instead of being aborted for nothing (review-templates-183.md item 4)', async (t) => {
  // The defect this guards against, measured 2026-10-04 (Logs Insights,
  // /aws/amplify/d3j2nl4ojlmhy7 and /aws/amplify/d37nvwe48pi1dx): every
  // observed edgeSiteMap failure aborted on `attempt: 1` at 800-840ms of
  // awake time -- the FIRST connection attempt itself, not a failing retry
  // chain. One log stream showed the SAME container failing this way twice,
  // once as a genuine cold start and once 4 minutes later on a warm
  // re-invoke after an idle gap, because the first failure never populated
  // `cache`. A connection that would have landed at, say, 900ms was being
  // killed by the old 800ms bound for nothing. Here it must succeed.
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  const gate: { release?: () => void } = {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
  (globalThis as any).fetch = (_url: string, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(new DOMException('This operation was aborted', 'AbortError')),
      );
      gate.release = () => resolve(new Response(okBody, { status: 200 }));
    });
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 });
  try {
    const pending = getEdgeSiteMap(SITE);
    await new Promise((resolve) => setImmediate(resolve));
    // 900ms of awake time: past the OLD 800ms cold bound, still inside the
    // NEW COLD_FETCH_DEADLINE_MS (1500ms) one.
    for (let i = 0; i < 9; i += 1) t.mock.timers.tick(100);
    assert.ok(gate.release, 'the connection is still being awaited, not already aborted');
    gate.release();
    const map = await pending;
    assert.ok(map, 'a connection landing at 900ms must now succeed');
    assert.ok(map!.slugs.has('shop'));
  } finally {
    t.mock.timers.reset();
    globalThis.fetch = originalFetch;
  }
});

test('getEdgeSiteMap: a WARM background refresh keeps the 800 ms budget -- only a COLD lookup gets more (review-templates-183.md item 4)', async (t) => {
  // Regression guard: the larger budget must be scoped to `cache === null`
  // (the branch a visitor can be blocked on), never applied to an ordinary
  // stale-while-revalidate background refresh, which already has a map to
  // fall back on and blocks no one.
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
    (globalThis as any).fetch = async () => new Response(okBody, { status: 200 });
    assert.ok(await getEdgeSiteMap(SITE), 'cache warmed');

    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 });
    __setCacheFetchedAtForTests(Date.now() - TTL_MS - 1);

    let aborted = false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
    (globalThis as any).fetch = (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new DOMException('This operation was aborted', 'AbortError'));
        });
      });

    const stale = await getEdgeSiteMap(SITE);
    assert.ok(stale, 'a stale cache answers immediately and arms the background refresh');
    await new Promise((resolve) => setImmediate(resolve));

    for (let i = 0; i < 9; i += 1) t.mock.timers.tick(100); // 900ms: past the WARM 800ms budget
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(aborted, true, 'a WARM refresh must still abort at 800ms, not get the cold 1500ms budget');
  } finally {
    t.mock.timers.reset();
    globalThis.fetch = originalFetch;
  }
});

// =============================================================================
// The cold-cache hang that took help.vivreal.io down for five days
// (docs/projects/portal-changes-2026-09-16/help-site-504.md, 2026-09-17).
//
// Shape of the bug: `getEdgeSiteMap(SITE)` returned the shared `inFlight` promise
// bare on a cold instance, and `inFlight` was cleared only in `.finally()`. A
// fetch that neither completed nor aborted was therefore handed to every later
// request on that instance, so one stuck fetch took EVERY page URL to Amplify's
// 28s origin timeout, permanently, while `/robots.txt`, `/api/*` and every
// other isSkippablePath() URL kept serving. What a visitor saw was a blank 504
// on every page of an otherwise healthy site, for five days.
//
// Every case below drives a fetch that NEVER settles and never honours its
// abort signal. That is the production condition: logging was off during the
// incident, so whether the socket was dead or the abort never fired was not
// directly proven, and the fix has to hold either way.
// =============================================================================

/**
 * The REAL `setTimeout`, captured before any `t.mock.timers.enable()` can
 * replace it. The hang guard below has to outlive a mocked clock: without it, a
 * regression of this defect would hang the whole suite instead of failing it.
 */
const realSetTimeout = globalThis.setTimeout;

/** Comfortably above COLD_FETCH_DEADLINE_MS, in REAL milliseconds. */
const HANG_GUARD_MS = 4_000;

/** A fetch that never resolves, never rejects, and ignores `signal`. */
function neverSettles(): Promise<Response> {
  return new Promise<Response>(() => {});
}

/**
 * Await `promise`, but fail the assertion instead of hanging if it never
 * settles. This is what turns "the site is down" into a red test.
 */
async function withHangGuard<T>(promise: Promise<T>, label: string): Promise<T> {
  const HUNG = Symbol('hung');
  let timer: ReturnType<typeof realSetTimeout> | undefined;
  const guard = new Promise<typeof HUNG>((resolve) => {
    timer = realSetTimeout(() => resolve(HUNG), HANG_GUARD_MS);
  });
  try {
    const winner = await Promise.race([promise, guard]);
    assert.notEqual(winner, HUNG, `${label} (still pending after ${HANG_GUARD_MS}ms)`);
    return winner as T;
  } finally {
    clearTimeout(timer);
  }
}

test('getEdgeSiteMap: a COLD instance whose fetch never settles falls through instead of hanging', async (t) => {
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
  (globalThis as any).fetch = () => neverSettles();
  console.error = () => {};
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 });
  try {
    const pending = getEdgeSiteMap(SITE);
    await new Promise((resolve) => setImmediate(resolve));

    // A cold-cache request is awake for every millisecond it waits, so plain
    // elapsed time is the right clock here.
    t.mock.timers.tick(COLD_FETCH_DEADLINE_MS + 100);

    const map = await withHangGuard(
      pending,
      'a cold read must answer within its deadline, not block until Amplify 504s',
    );
    assert.equal(map, null, 'it degrades to null, which middleware.ts treats as fall through');
  } finally {
    t.mock.timers.reset();
    globalThis.fetch = originalFetch;
    console.error = originalError;
  }
});

test('getEdgeSiteMap: one stuck fetch does not poison the instance for every later request', async (t) => {
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  let calls = 0;
  let stuck = true;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
  (globalThis as any).fetch = () => {
    calls += 1;
    return stuck ? neverSettles() : Promise.resolve(new Response(okBody, { status: 200 }));
  };
  console.error = () => {};
  try {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 });

    const first = getEdgeSiteMap(SITE);
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(COLD_FETCH_DEADLINE_MS + 100);
    assert.equal(await withHangGuard(first, 'request 1 must answer'), null);
    assert.equal(calls, 1, 'exactly one fetch so far');

    // Request 2 on the SAME instance. This is the request that was down for
    // five days: it used to be handed the same stuck promise and 504.
    const second = await withHangGuard(
      getEdgeSiteMap(SITE),
      'request 2 must not inherit request 1 stuck promise',
    );
    assert.equal(second, null, 'request 2 falls through too');
    assert.equal(
      calls,
      1,
      'and inside the negative-cache window it must not start another doomed fetch either',
    );

    t.mock.timers.reset();

    // The instance RECOVERS on its own. Once the negative-cache window passes
    // and the upstream answers, a later request gets a real map, which is only
    // possible if `inFlight` was genuinely cleared rather than reused.
    stuck = false;
    __setLastFailureAtForTests(null);
    const third = await withHangGuard(getEdgeSiteMap(SITE), 'a recovered upstream must produce a map');
    assert.ok(third, 'the instance serves a real map again with no redeploy');
    assert.ok(third!.slugs.has('shop'));
    assert.equal(calls, 2, 'a NEW fetch ran, proving inFlight was cleared and not re-handed out');
  } finally {
    t.mock.timers.reset();
    globalThis.fetch = originalFetch;
    console.error = originalError;
  }
});

test('getEdgeSiteMap: the ceiling for a later request is the CLOCK, with no timer firing at all', async (t) => {
  // Point 3 of the durable fix: a `setInterval` tick inside the middleware
  // sandbox must not be the only thing between a page URL and a 28s origin
  // timeout. Nothing is ticked in this case, so NO timer fires: not the cold
  // deadline's one-shot setTimeout, not awakeTimeout's interval. Only the clock
  // moves, exactly as it does across an Amplify freeze and thaw.
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  let calls = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
  (globalThis as any).fetch = () => {
    calls += 1;
    return neverSettles();
  };
  console.error = () => {};
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 });
  try {
    const first = getEdgeSiteMap(SITE);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 1, 'request 1 armed the one shared fetch');

    // setTime moves the clock WITHOUT running any timer (tick is what runs
    // them). That is the whole point of this case.
    t.mock.timers.setTime(Date.now() + COLD_FETCH_DEADLINE_MS + 1);

    const second = await withHangGuard(
      getEdgeSiteMap(SITE),
      'request 2 must be bounded by the clock alone, with every timer dead',
    );
    assert.equal(second, null, 'it abandons the stuck promise and falls through');
    assert.equal(calls, 1, 'and does not start a second doomed fetch');
    assert.ok(first, 'request 1 is deliberately left pending: nothing can settle it');
  } finally {
    t.mock.timers.reset();
    globalThis.fetch = originalFetch;
    console.error = originalError;
  }
});

// Discovery batch 3.4: the map carries the demo verdict for the X-Robots-Tag
// middleware sets, read off the same response with `isDemoSite`'s semantics.
async function mapFor(values: Record<string, unknown>) {
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the ambient `fetch`
  (globalThis as any).fetch = async () =>
    new Response(JSON.stringify({ success: true, data: { pages: [], siteDetails: { values } }, error: null }), {
      status: 200,
    });
  try {
    const map = await getEdgeSiteMap(SITE);
    assert.ok(map, 'sanity: the map was read');
    return map;
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('ALLOW (discovery 3.4): a demo, or a present-but-not-live lifecycle value, maps to isDemo true', async () => {
  delete process.env.SITE_LIFECYCLE;
  for (const lifecycleState of ['demo', null, '', 'Demo']) {
    assert.equal((await mapFor({ lifecycleState })).isDemo, true, JSON.stringify(lifecycleState));
  }
});

test('REFUSE (discovery 3.4): a live site, and a site with NO lifecycle key at all, map to isDemo false', async () => {
  delete process.env.SITE_LIFECYCLE;
  assert.equal((await mapFor({ lifecycleState: 'live' })).isDemo, false);
  assert.equal((await mapFor({})).isDemo, false, 'an absent key is every pre-lifecycle site: never a demo');
});
