import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// Registered before the dynamic import below, which is what lets the loader
// intercept `next/server` and the `@/` aliases. See the loader's header.
register(new URL('./testSupport/middlewareLoader.mjs', import.meta.url).href);

// research-site-5xx-2026-10-17.md fix 1. During a VR_Client_API outage the page
// layer answers 5xx rather than 404 (degraded.ts), so scanner probes got 500.
// Middleware now answers them 404 before anything reads site data. These tests
// run the REAL middleware against a mocked upstream that is down, exactly the
// 2026-10-17 shape (siteDetails refused with 403).

// fetchSiteMap() skips the network when either is unset, which would make
// "fetch was not called" true for the wrong reason. Set, so the control below
// proves the mock really sees the edge-map fetch.
process.env.API_KEY = 'test-api-key';
// Release E (hosting design 6.3): the shared server finds its site by host, behind the edge secret,
// which src/lib/hosting/gate.test.ts covers. These specs drive the rest of the real middleware, the
// same code after the gate, through the fixed mode the two front-door builds run (one site, from
// these values; an invented id built so no literal id sits in the source).
process.env.VIVREAL_SITE_MODE = 'fixed';
process.env.SITE_ID = 'a1'.repeat(12);

const { middleware } = await import('./middleware.ts');
const { __resetEdgeSiteMapCacheForTests } = await import('./lib/edgeSiteMap.ts');

let fetchCalls: string[] = [];

beforeEach(() => {
  __resetEdgeSiteMapCacheForTests();
  fetchCalls = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    // The fixed mode's version read (src/lib/hosting/fixedVersion.ts) is not a site data read; a
    // failed one serves version 0, so it answers 404 here and is not counted.
    if (url.includes('/tenant/siteVersion?')) return new Response('{}', { status: 404 });
    fetchCalls.push(url);
    return new Response(JSON.stringify({ success: false, error: 'Forbidden' }), {
      status: 403,
      statusText: 'Forbidden',
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch; // the mock implements only the call shape middleware uses
});

interface StubResponse {
  kind: 'response' | 'next' | 'rewrite' | 'redirect';
  status: number;
  body: unknown;
  headers: Headers;
}

function requestFor(pathname: string, init: { cookie?: string; method?: string } = {}) {
  const url = new URL(pathname, 'https://site.example.com');
  return {
    method: init.method ?? 'GET',
    url: url.href,
    nextUrl: url,
    headers: new Headers({ 'user-agent': 'scanner' }),
    cookies: { has: (name: string) => name === init.cookie },
  };
}

/**
 * The request reaches its route: a root or API route by `next()`, a page by the rewrite to the
 * site's own pages under /sr/<site>/<v>/ (release E, hosting design 6.3), never another target.
 */
function reachesRoute(response: StubResponse): boolean {
  if (response.kind === 'next') return true;
  if (response.kind !== 'rewrite') return false;
  const target = new URL(response.headers.get('x-middleware-rewrite') ?? '', 'https://x.invalid').pathname;
  // A root route (and a file of public/) is rewritten to its own path.
  return target.startsWith('/sr/') || target === lastPath;
}

/** The path `run` last asked for, the one a root route is rewritten to. */
let lastPath = '';

async function run(pathname: string, init?: { cookie?: string; method?: string }): Promise<StubResponse> {
  lastPath = pathname;
  // The stub request is duck-typed to the members middleware.ts reads; the
  // real NextRequest cannot be built outside Next's runtime.
  return (await middleware(requestFor(pathname, init) as never)) as unknown as StubResponse;
}

// Directory and dot-file probes only: these never read site data. Extension
// probes (`/ebkid.php`) read the edge map's redirects first, see the legacy
// redirect tests below.
const PROBES = [
  '/wp-admin/css/install',
  '/wp-content/plugins/x',
  '/wp-includes/wlwmanifest',
  '/cgi-bin/luci',
  '/.env',
  '/.env.production',
  '/.git/config',
  // TEMPLATES-5 R1 (triage-sentry-clickup-2026-10-22.md), the 2026-10-22 burst.
  '/html/.git/config',
  '/yarn.lock',
  '/composer.json',
  '/composer.lock',
  '/backend/.env.production',
  '/assets/main.js.map',
  '/pnpm-lock.yaml',
  '/html/package-lock.json',
  '/package.json',
  '/bun.lockb',
  '/npm-shrinkwrap.json',
  '/Gemfile.lock',
];

for (const probe of PROBES) {
  test(`REFUSE: ${probe} answers a data-free 404 during an upstream outage`, async () => {
    const response = await run(probe);
    assert.equal(response.kind, 'response');
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('cache-control'), 'private, no-cache, no-store, max-age=0, must-revalidate');
    assert.deepEqual(fetchCalls, [], 'a probe must not read site data');
  });
}

test('REFUSE: a preview cookie does not carry a probe past the 404', async () => {
  const response = await run('/wp-admin/setup', { cookie: 'vr-preview-token' });
  assert.equal(response.status, 404);
  assert.deepEqual(fetchCalls, []);
});

test('REFUSE: HEAD gets the same 404', async () => {
  const response = await run('/wp-admin/setup', { method: 'HEAD' });
  assert.equal(response.status, 404);
  assert.deepEqual(fetchCalls, []);
});

test('REFUSE: HEAD on an extension probe gets the 404 during an outage', async () => {
  const response = await run('/ebkid.php', { method: 'HEAD' });
  assert.equal(response.status, 404);
});

test('control: a real page path under the same outage DOES reach the edge-map fetch', async () => {
  // Without this, "fetch was not called" above could mean the mock is never
  // reached at all. Same mock, same env, a real slug: the fetch happens and
  // the request falls through to the page layer unchanged.
  const response = await run('/about');
  assert.ok(reachesRoute(response), response.kind);
  assert.ok(fetchCalls.some((url) => url.includes('/tenant/siteDetails')), `fetch calls: ${fetchCalls.join(', ')}`);
});

// BLOCK 1 of the PR #197 review: a legacy-extension address can be an
// authored redirect's `from`. Site_Migrator's buildRedirectMap writes
// `{ from: '/about.php', to: '/about' }` for a migrated PHP or ASP site, and
// before the probe 404 that request reached `[slug]/page.tsx`, where
// `resolveMissingItemRedirect` + `permanentRedirect` answered 308 to the
// target with the query dropped. That answer must survive.
function useHealthyMap(redirects: Array<{ from: string; to: string; status?: number }>) {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    // The fixed mode's version read (src/lib/hosting/fixedVersion.ts) is not a site data read; a
    // failed one serves version 0, so it answers 404 here and is not counted.
    if (url.includes('/tenant/siteVersion?')) return new Response('{}', { status: 404 });
    fetchCalls.push(url);
    return new Response(
      JSON.stringify({
        success: true,
        data: { pages: [{ slug: 'about' }, { slug: 'store' }], redirects, siteDetails: { values: {} } },
        error: null,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch; // the mock implements only the call shape middleware uses
}

const MIGRATED_REDIRECTS = [
  { from: '/about.php', to: '/about', status: 301 },
  { from: '/store/index.jsp', to: '/store', status: 301 },
  { from: '/loop.php', to: '/loop.php', status: 301 },
  { from: '/hostile.asp', to: '//evil.example', status: 301 },
];

function assertPermanentRedirect(response: StubResponse, expectedPath: string) {
  assert.equal(response.kind, 'redirect');
  // 308, the status `permanentRedirect()` at `[slug]/page.tsx` gave this path
  // before b65a539, not middleware's own 301.
  assert.equal(response.status, 308);
  const location = new URL(response.headers.get('location') ?? '', 'https://site.example.com');
  assert.equal(location.origin, 'https://site.example.com');
  assert.equal(`${location.pathname}${location.search}`, expectedPath);
}

test('ALLOW: /about.php with an authored redirect answers the same 308 as before the probe 404', async () => {
  useHealthyMap(MIGRATED_REDIRECTS);
  assertPermanentRedirect(await run('/about.php'), '/about');
});

test('ALLOW: the legacy redirect drops the query, as permanentRedirect(target) did', async () => {
  useHealthyMap(MIGRATED_REDIRECTS);
  assertPermanentRedirect(await run('/about.php?id=7'), '/about');
});

test('ALLOW: a multi-segment legacy address follows its authored redirect', async () => {
  useHealthyMap(MIGRATED_REDIRECTS);
  assertPermanentRedirect(await run('/store/index.jsp'), '/store');
});

test('ALLOW: legacy redirect matching is case-sensitive like the page layer, so /About.php is not /about.php', async () => {
  useHealthyMap(MIGRATED_REDIRECTS);
  const response = await run('/About.php');
  assert.equal(response.status, 404);
});

for (const [label, pathname] of [
  ['an unmatched probe', '/ebkid.php'],
  ['a mid-path probe', '/magento/index.php/admin'],
  ['a self-loop redirect', '/loop.php'],
  ['a cross-origin redirect target', '/hostile.asp'],
] as const) {
  test(`REFUSE: ${label} (${pathname}) answers 404 against a healthy map`, async () => {
    useHealthyMap(MIGRATED_REDIRECTS);
    const response = await run(pathname);
    assert.equal(response.kind, 'response');
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('cache-control'), 'private, no-cache, no-store, max-age=0, must-revalidate');
    assert.equal(response.headers.get('location'), null);
  });
}

for (const pathname of ['/about.php', '/ebkid.php', '/xmlrpc.php', '/wp-login.php', '/magento/index.php/admin']) {
  test(`REFUSE: ${pathname} answers 404, not 5xx, when the map is null in an outage`, async () => {
    // The default beforeEach mock: siteDetails refused with 403, map null.
    const response = await run(pathname);
    assert.equal(response.kind, 'response');
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('cache-control'), 'private, no-cache, no-store, max-age=0, must-revalidate');
    // The map really was asked for, so "null map" is the outage, not a skip.
    assert.ok(fetchCalls.some((url) => url.includes('/tenant/siteDetails')), `fetch calls: ${fetchCalls.join(', ')}`);
  });
}

const REAL_PATHS = [
  '/',
  '/about',
  '/wp-engine-review',
  '/cgi-bin-guide',
  '/env-setup',
  '/wp-configuration-guide',
  '/wp-config',
  '/shop/6721f0c2a1b2c3d4e5f60718',
  '/features/ai-sites',
  '/blog/version-1.2',
  '/robots.txt',
  '/sitemap.xml',
  '/sitemaps/2.xml',
  '/llms.txt',
  '/favicon.ico',
  '/feeds/schedule.ics',
  '/.well-known/llms.txt',
  '/.well-known/mcp.json',
  '/_next/static/chunks/main-app.js',
  '/_next/static/chunks/main-app.js.map',
  '/roadmap',
  '/locksmith-services',
  '/composers/bach',
  '/packages/gift-box',
  '/api/contact',
  '/og/about',
  '/icon',
];

for (const pathname of REAL_PATHS) {
  test(`ALLOW: ${pathname} is never answered by the probe 404`, async () => {
    const response = await run(pathname);
    assert.notEqual(response.status, 404);
    assert.ok(reachesRoute(response), 'falls through to the route, as before this change');
  });
}

// Discovery batch 3.4 (design section 6, row "Demo"). A demo's robots.txt now
// says Allow, so every demo response must carry X-Robots-Tag itself. Layer 1
// is this file; layer 2 (the route handlers) is demoRobotsHeader.test.ts.
function serveLifecycle(values: Record<string, unknown>) {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    // The fixed mode's version read (src/lib/hosting/fixedVersion.ts) is not a site data read; a
    // failed one serves version 0, so it answers 404 here and is not counted.
    if (url.includes('/tenant/siteVersion?')) return new Response('{}', { status: 404 });
    fetchCalls.push(url);
    return new Response(
      JSON.stringify({ success: true, data: { pages: [{ slug: 'about' }], siteDetails: { values } }, error: null }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch; // the mock implements only the call shape middleware uses
}

const NON_DOCUMENT_PATHS = ['/llms.txt', '/.well-known/mcp.json', '/sitemap.xml', '/og/about', '/robots.txt', '/api/contact'];

test('ALLOW (demo): a document response carries X-Robots-Tag: noindex, nofollow', async () => {
  serveLifecycle({ lifecycleState: 'demo' });
  for (const pathname of ['/', '/about', '/about/item-1']) {
    const response = await run(pathname);
    assert.ok(reachesRoute(response), response.kind);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow', pathname);
  }
});

test('ALLOW (demo): llms.txt, mcp.json, sitemap, OG and robots responses carry it once the map is warm', async () => {
  serveLifecycle({ lifecycleState: 'demo' });
  await run('/about'); // warms the map, as any page view does
  for (const pathname of NON_DOCUMENT_PATHS) {
    const response = await run(pathname);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow', pathname);
  }
});

test('ALLOW (demo): a fail-safe lifecycle value (null, "", "Demo") is a demo here too', async () => {
  for (const lifecycleState of [null, '', 'Demo']) {
    __resetEdgeSiteMapCacheForTests();
    serveLifecycle({ lifecycleState });
    assert.equal((await run('/about')).headers.get('x-robots-tag'), 'noindex, nofollow', JSON.stringify(lifecycleState));
  }
});

test('REFUSE (live): no response on a live site carries X-Robots-Tag', async () => {
  serveLifecycle({ lifecycleState: 'live' });
  await run('/about');
  for (const pathname of ['/', '/about', ...NON_DOCUMENT_PATHS]) {
    assert.equal((await run(pathname)).headers.get('x-robots-tag'), null, pathname);
  }
});

test('REFUSE (pre-lifecycle site): an ABSENT lifecycleState is not a demo, so no header', async () => {
  delete process.env.SITE_LIFECYCLE;
  serveLifecycle({});
  assert.equal((await run('/about')).headers.get('x-robots-tag'), null);
});

test('REFUSE (demo): hashed build assets under /_next/static are not stamped', async () => {
  serveLifecycle({ lifecycleState: 'demo' });
  await run('/about');
  assert.equal((await run('/_next/static/chunks/main-app.js')).headers.get('x-robots-tag'), null);
});

test('REFUSE (demo, cold map): a non-document path never waits for the map, so middleware adds nothing', async () => {
  // Layer 2 covers this case (the route handlers stamp it themselves). The
  // point here is the other half: llms.txt must not start blocking on a read.
  serveLifecycle({ lifecycleState: 'demo' });
  const response = await run('/llms.txt');
  assert.ok(reachesRoute(response), response.kind);
  assert.equal(response.headers.get('x-robots-tag'), null);
  assert.ok(fetchCalls.some((url) => url.includes('/tenant/siteDetails')), 'the peek armed a background refresh');
});

test('TPL-F794 ALLOW: a page request that carries a query is rewritten to its per-request twin, query kept', async () => {
  const response = await run('/search?q=bread');
  assert.equal(response.kind, 'rewrite');
  const target = new URL(response.headers.get('x-middleware-rewrite') ?? '', 'https://x.invalid');
  assert.match(target.pathname, /^\/sr\/[0-9a-f]{24}\/\d+\/~q\/search$/);
  assert.equal(target.searchParams.get('q'), 'bread');
});

test('F-TPL-7 REFUSE: a link carrying only tracking tags never reaches the per-request twin; it is rewritten to the cached ISR page, query kept', async () => {
  const response = await run('/about?utm_source=ig&fbclid=x');
  assert.equal(response.kind, 'rewrite');
  const target = new URL(response.headers.get('x-middleware-rewrite') ?? '', 'https://x.invalid');
  assert.match(target.pathname, /^\/sr\/[0-9a-f]{24}\/\d+\/about$/);
  assert.equal(target.searchParams.get('utm_source'), 'ig');
});

test('F-TPL-7 ALLOW: a search beside a tracking tag still reaches the per-request twin', async () => {
  const response = await run('/search?utm_source=ig&q=bread');
  assert.equal(response.kind, 'rewrite');
  const target = new URL(response.headers.get('x-middleware-rewrite') ?? '', 'https://x.invalid');
  assert.match(target.pathname, /^\/sr\/[0-9a-f]{24}\/\d+\/~q\/search$/);
});

test('TPL-F794 REFUSE: the same page with no query keeps its ISR path', async () => {
  const response = await run('/search');
  assert.equal(response.kind, 'rewrite');
  const target = new URL(response.headers.get('x-middleware-rewrite') ?? '', 'https://x.invalid');
  assert.match(target.pathname, /^\/sr\/[0-9a-f]{24}\/\d+\/search$/);
});

test('TPL-HELP-404 ALLOW (no base path, the marketing build): the home rewrites to /sr/<site>/<v>, unchanged', async () => {
  const response = await run('/');
  assert.equal(response.kind, 'rewrite');
  const target = new URL(response.headers.get('x-middleware-rewrite') ?? '', 'https://x.invalid');
  assert.match(target.pathname, /^\/sr\/[0-9a-f]{24}\/\d+$/);
});

test('TPL-HELP-404 REFUSE (no base path, the marketing build): the trailing slash 308 names the bare path, no base added', async () => {
  const response = await run('/about/');
  assert.equal(response.status, 308);
  assert.equal(new URL(response.headers.get('location') ?? '', 'https://x.invalid').pathname, '/about');
});

// Release E, F927: an address that cannot be decoded (a scanner's `/%c0`) answered 500 from the page
// layer, which counted as a server error. It is never a page: the data-free 404, before any read.
for (const garbled of ['/%c0', '/%C0', '/shop/%E0%A4%A', '/%E0%A4%A', '/%ff%fe/x', '/about%']) {
  test(`F927 REFUSE: ${garbled} answers the data-free 404, never a server error`, async () => {
    const response = await run(garbled);
    assert.equal(response.kind, 'response');
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('cache-control'), 'private, no-cache, no-store, max-age=0, must-revalidate');
    assert.deepEqual(fetchCalls, [], 'a garbled address must not read site data');
  });

  // TPL-2 (D-W2-16, OQ-WF-4: A, MK-WF-2): the one never-a-page answer a person reaches is a page
  // with a way home (VP-WF WF-W15), never 9 bytes of text.
  test(`TPL-2 ALLOW: ${garbled} answers a small 404 page with the link to the home page`, async () => {
    const response = await run(garbled);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
    const body = String(response.body);
    assert.match(body, /<h1[^>]*>This page isn't here\.<\/h1>/);
    assert.match(body, /The link may be broken\. <a href="\/"[^>]*>Go to the home page<\/a>/);
    assert.doesNotMatch(body, /<script/i, 'no script');
    assert.deepEqual(fetchCalls, [], 'the page reads no site data');
  });
}

// TPL-2 REFUSE: a scanner's probe keeps the plain text answer; only an address that cannot be decoded
// gets the page.
for (const probe of ['/.env', '/wp-admin/setup', '/assets/main.js.map']) {
  test(`TPL-2 REFUSE: ${probe} still answers the 404 text "Not found", with no site read`, async () => {
    const response = await run(probe);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.equal(response.body, 'Not found');
    assert.deepEqual(fetchCalls, [], 'a probe must not read site data');
  });
}

for (const encoded of ['/caf%C3%A9', '/shop/a%20b', '/menu%2Dspecials']) {
  test(`F927 ALLOW: ${encoded}, a well-formed escape, still reaches its page`, async () => {
    assert.equal(reachesRoute(await run(encoded)), true);
  });
}

// Release E, TPL-VID-6: `vr_vid` is set in the browser at the Accept press only (src/lib/visitorId.ts).
// The front door forwards no cookies to the marketing build and caches its pages, so a middleware mint
// would overwrite on every miss and could hand one cached id to many visitors. The fixed mode the two
// front-door builds run answers no request with a Set-Cookie for it, whatever the request carries.
test('TPL-VID-6 REFUSE: no fixed-mode middleware answer carries a Set-Cookie for vr_vid', async () => {
  serveLifecycle({ lifecycleState: 'live' });
  let answered = 0;
  for (const pathname of ['/', '/about', '/about?utm_source=linkedin', '/robots.txt', '/api/contact', '/wp-admin/x']) {
    for (const cookie of [undefined, 'vr_consent', 'vr_vid', 'vr-preview-token']) {
      const response = await run(pathname, { cookie });
      answered += 1;
      assert.doesNotMatch(response.headers.get('set-cookie') ?? '', /vr_vid/i, `${pathname} with ${cookie ?? 'no cookie'}`);
    }
  }
  // Control: the answers were read for real (a page is rewritten to its route), so the check above can fail.
  assert.equal(answered, 24);
  assert.equal(reachesRoute(await run('/about')), true);
});

test('TPL-VID-6 ALLOW: the middleware and the gate it runs never name the visitor id (it is the browser\'s)', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const files = [
    new URL('./middleware.ts', import.meta.url),
    ...readdirSync(new URL('./lib/hosting/', import.meta.url))
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .map((f) => new URL(`./lib/hosting/${f}`, import.meta.url)),
  ];
  assert.ok(files.length > 10, 'control: the hosting folder was read');
  for (const file of files) assert.doesNotMatch(readFileSync(file, 'utf8'), /vr_vid|visitorId|VISITOR_ID/, String(file));
  // Control: the same search finds it where it does live.
  assert.match(readFileSync(new URL('./lib/visitorId.ts', import.meta.url), 'utf8'), /vr_vid/);
});

// Site-server capacity T8 (kept last: the fixed reader holds the version it read for 5 s, so a
// test after this one would see it). The middleware hands the edge map the version it serves, so
// the map's site-document read is the render's own versioned read.
test("T8 ALLOW: the edge map reads the served version's path; REFUSE control: version 0 reads bare (the tests above)", async () => {
  const siteId = process.env.SITE_ID ?? '';
  const updatedAt = '2026-12-21T10:00:00.000Z';
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('/tenant/siteVersion?')) {
      return new Response(JSON.stringify({ success: true, data: { siteId, updatedAt }, error: null }), { status: 200 });
    }
    fetchCalls.push(url);
    return new Response(JSON.stringify({ success: true, data: { pages: [{ slug: 'about' }] }, error: null }), { status: 200 });
  }) as typeof fetch; // the mock implements only the call shape middleware uses
  const response = await run('/about');
  assert.ok(reachesRoute(response), response.kind);
  const reads = fetchCalls.filter((url) => url.includes('/tenant/siteDetails'));
  assert.equal(reads.length, 1, `one site-document read: ${reads.join(', ')}`);
  assert.equal(new URL(reads[0]).searchParams.get('v'), updatedAt);
});
