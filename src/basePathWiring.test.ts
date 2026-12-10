/**
 * TP-6, TP-7 (release B, F270): under the help site's base path, every fetch
 * to this app's own routes and every hand-built redirect carries `/help`.
 *
 * This process is the help app's build: `VIVREAL_SITE_BASE_PATH` is `/help`,
 * set before any module reads it. The REAL modules run: middleware through the
 * same loader `middleware.test.ts` uses (only `next/server` is stubbed), the
 * fetch callers against a recording `fetch`. Every other site builds with no
 * base, and each module's own suite pins that output unchanged.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

process.env.VIVREAL_SITE_BASE_PATH = '/help';
process.env.API_KEY = 'test-api-key';
// Release E (hosting design 6.3): the shared server finds its site by host, behind the edge secret,
// which src/lib/hosting/gate.test.ts covers. These specs drive the rest of the real middleware, the
// same code after the gate, through the fixed mode the two front-door builds run (one site, from
// these values; an invented id built so no literal id sits in the source).
process.env.VIVREAL_SITE_MODE = 'fixed';
process.env.SITE_ID = 'a1'.repeat(12);

register(new URL('./testSupport/middlewareLoader.mjs', import.meta.url).href);

const { middleware } = await import('./middleware.ts');
const { __resetEdgeSiteMapCacheForTests } = await import('./lib/edgeSiteMap.ts');
const { GET: faviconGet } = await import('./app/favicon.ico/route.ts');
const { llmsTxtRedirectResponseInit } = await import('./lib/llmsTxtRedirect.ts');
const { mcpGetAnswer } = await import('./lib/mcpBrowserGet.ts');
const { VIVREAL_MARKETING_SITE_ID } = await import('./lib/domains/publicSearch.ts');
const { buildPreviewEnableUrl } = await import('./lib/api/previewToken.ts');
const { requestDeliveryQuote } = await import('./lib/delivery/quoteClient.ts');
const { subscribeUser } = await import('./lib/api/subscribe/client.ts');
const { confirmOrder } = await import('./lib/confirmOrder.ts');

let fetchCalls: string[] = [];

/** A healthy edge map: two live pages and authored redirects, as a migrated site carries them. */
function useHealthyMap() {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    // The fixed mode's version read (src/lib/hosting/fixedVersion.ts) is not a site data read; a
    // failed one serves version 0, so it answers 404 here and is not counted.
    if (url.includes('/tenant/siteVersion?')) return new Response('{}', { status: 404 });
    fetchCalls.push(url);
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          pages: [{ slug: 'about' }, { slug: 'store' }],
          redirects: [
            { from: '/old', to: '/about', status: 301 },
            { from: '/about.php', to: '/about', status: 301 },
            { from: '/hostile', to: '//evil.example', status: 301 },
          ],
          siteDetails: { values: { lifecycleState: 'live' } },
        },
        error: null,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch; // the mock implements only the call shape middleware uses
}

/** Records every request and answers 200 `{}`. */
function useRecordingFetch() {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    // The fixed mode's version read (src/lib/hosting/fixedVersion.ts) is not a site data read; a
    // failed one serves version 0, so it answers 404 here and is not counted.
    if (url.includes('/tenant/siteVersion?')) return new Response('{}', { status: 404 });
    fetchCalls.push(url);
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch; // only the call shape the callers use
}

beforeEach(() => {
  __resetEdgeSiteMapCacheForTests();
  fetchCalls = [];
});

interface StubResponse {
  kind: 'response' | 'next' | 'rewrite' | 'redirect';
  status: number;
  headers: Headers;
}

/**
 * The request Next hands middleware under basePath `/help`: `nextUrl.pathname` WITHOUT the base,
 * `nextUrl.basePath` the base it took off, `url` with it. `outside`: a path that does not start with the
 * base, which Next hands over as it came, `nextUrl.basePath` '' (next/dist/shared/lib/router/utils/
 * get-next-pathname-info.js sets the base only when the path carries it).
 */
async function run(pathname: string, search = '', outside = false): Promise<StubResponse> {
  const nextUrl = Object.assign(new URL(`${pathname}${search}`, 'https://vivreal.io'), { basePath: outside ? '' : '/help' });
  const request = {
    method: 'GET',
    url: outside ? `https://vivreal.io${pathname}${search}` : `https://vivreal.io/help${pathname}${search}`,
    nextUrl,
    headers: new Headers({ 'user-agent': 'Mozilla/5.0' }),
    cookies: { has: () => false },
  };
  // Duck-typed to the members middleware.ts reads; a real NextRequest cannot be built outside Next.
  return (await middleware(request as never)) as unknown as StubResponse;
}

function locationOf(response: StubResponse): URL {
  return new URL(response.headers.get('location') ?? '', 'https://vivreal.io');
}

test('[TP-7 ALLOW] an authored redirect goes to /help/<target>, 301', async () => {
  useHealthyMap();
  const response = await run('/old');
  assert.equal(response.kind, 'redirect');
  assert.equal(response.status, 301);
  assert.equal(locationOf(response).origin, 'https://vivreal.io');
  assert.equal(locationOf(response).pathname, '/help/about');
});

test('[TP-7 ALLOW] a legacy .php redirect goes to /help/<target>, 308', async () => {
  useHealthyMap();
  const response = await run('/about.php');
  assert.equal(response.status, 308);
  assert.equal(locationOf(response).pathname, '/help/about');
});

test('[TP-7 REFUSE] a target resolving to another origin is still refused under the base', async () => {
  useHealthyMap();
  const response = await run('/hostile');
  assert.notEqual(response.kind, 'redirect');
  assert.equal(response.headers.get('location'), null);
});

test('[TP-7 ALLOW] a preview link goes to /help/api/preview/enable, back to the unbased page', async () => {
  useHealthyMap();
  const response = await run('/about', '?vivreal_preview=abc.0123ab');
  assert.equal(response.status, 307);
  const location = locationOf(response);
  assert.equal(location.pathname, '/help/api/preview/enable');
  assert.equal(location.searchParams.get('redirect'), '/about');
  assert.equal(buildPreviewEnableUrl('abc.0123ab', '/about').startsWith('/help/api/preview/enable?'), true);
});

test('[TP-7 ALLOW] hand-built Locations carry the base: favicon, llms.txt, the MCP connect page', () => {
  const favicon = faviconGet();
  assert.equal(favicon.status, 307);
  assert.equal(favicon.headers.get('location'), '/help/icon');
  assert.equal(llmsTxtRedirectResponseInit().headers.Location, '/help/llms.txt');
  const mcp = mcpGetAnswer('text/html', VIVREAL_MARKETING_SITE_ID);
  assert.equal(mcp.status, 307);
  assert.equal(mcp.status === 307 ? mcp.headers.Location : '', '/help/connect-your-ai');
});

test('[TP-6 ALLOW] fetches to this app\'s own routes go to /help/api/...', async () => {
  useRecordingFetch();
  await requestDeliveryQuote({} as Parameters<typeof requestDeliveryQuote>[0]); // forwarded whole; the shape is not read here
  await subscribeUser('a@b.co', 'collection-1');
  await confirmOrder('cs_test_basepath');
  assert.deepEqual(fetchCalls, ['/help/api/delivery-quote', '/help/api/subscribe', '/help/api/checkout/confirm']);
});

test('[TP-6 REFUSE] no fetch from those callers reaches an unbased /api/ path (the marketing app)', async () => {
  useRecordingFetch();
  await requestDeliveryQuote({} as Parameters<typeof requestDeliveryQuote>[0]); // as above
  await subscribeUser('a@b.co', 'collection-1');
  await confirmOrder('cs_test_basepath_2');
  for (const url of fetchCalls) assert.ok(!url.startsWith('/api/'), url);
});

// TPL-HELP-404 (release E, R-HARNESS's dry start): the help build answered 404 on `/help` and `/help/`
// with no Client API read, because the middleware's rewrite to the site's pages (`/sr/<site>/<v>/...`)
// and its trailing slash 308 were built from the path Next hands it WITHOUT the base, and Next's router
// matches a rewrite target only under the base. Every target and Location here must sit under `/help`.

/** The rewrite target the middleware asked Next for, as a URL. */
function rewriteOf(response: StubResponse): URL {
  return new URL(response.headers.get('x-middleware-rewrite') ?? '', 'https://vivreal.io');
}

test('[TPL-HELP-404 ALLOW] /help and /help/ (both `/` once Next takes the base off) rewrite to the home under /help/sr/', async () => {
  useHealthyMap();
  const response = await run('/');
  assert.equal(response.kind, 'rewrite');
  assert.match(rewriteOf(response).pathname, /^\/help\/sr\/[0-9a-f]{24}\/\d+$/);
});

test('[TPL-HELP-404 ALLOW] a nested /help/<slug> rewrites to its page under /help/sr/', async () => {
  useHealthyMap();
  const response = await run('/about');
  assert.equal(response.kind, 'rewrite');
  assert.match(rewriteOf(response).pathname, /^\/help\/sr\/[0-9a-f]{24}\/\d+\/about$/);
});

test('[TPL-HELP-404 ALLOW] a page that reads the query rewrites to its twin under /help/sr/, query kept', async () => {
  useHealthyMap();
  const target = rewriteOf(await run('/search', '?q=domains'));
  assert.match(target.pathname, /^\/help\/sr\/[0-9a-f]{24}\/\d+\/~q\/search$/);
  assert.equal(target.searchParams.get('q'), 'domains');
});

test('[TPL-HELP-404 ALLOW] a root route (robots.txt) rewrites to its own path under /help', async () => {
  useHealthyMap();
  const response = await run('/robots.txt');
  assert.equal(response.kind, 'rewrite');
  assert.equal(rewriteOf(response).pathname, '/help/robots.txt');
});

test('[TPL-HELP-404 ALLOW] the trailing slash 308 stays under /help, query kept', async () => {
  useHealthyMap();
  const response = await run('/about/', '?x=1');
  assert.equal(response.status, 308);
  assert.equal(locationOf(response).pathname, '/help/about');
  assert.equal(locationOf(response).search, '?x=1');
});

test('[TPL-HELP-404 REFUSE] no rewrite target or Location the help build writes leaves the base', async () => {
  useHealthyMap();
  for (const [pathname, search] of [['/', ''], ['/about', ''], ['/search', '?q=a'], ['/robots.txt', ''], ['/about/', ''], ['/store/', '?y=2']]) {
    const response = await run(pathname, search);
    const written = response.headers.get('x-middleware-rewrite') ?? response.headers.get('location');
    assert.ok(written, `${pathname} wrote a target`);
    const target = new URL(written, 'https://vivreal.io').pathname;
    assert.ok(target === '/help' || target.startsWith('/help/'), `${pathname}${search} -> ${target}`);
  }
});

test('[TPL-HELP-404 REFUSE] a path outside /help passes through untouched (Next answers it 404) and reads no site data', async () => {
  useHealthyMap();
  for (const [pathname, search] of [['/', ''], ['/about', ''], ['/robots.txt', ''], ['/about/', ''], ['/old', ''], ['/about', '?vivreal_preview=abc.0123ab']]) {
    const response = await run(pathname, search, true);
    assert.equal(response.kind, 'next', `${pathname}${search}`);
    assert.equal(response.headers.get('x-middleware-rewrite'), null);
    assert.equal(response.headers.get('location'), null);
  }
  assert.deepEqual(fetchCalls, [], 'a path outside the base must not read site data');
});
