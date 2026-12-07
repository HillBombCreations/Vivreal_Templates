import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// R-SPIKE-SERVER T4: the REAL middleware, in fixture mode (T14: the resolver, the edge secret and
// VR_Client_API are the fixtures, so no AWS or network call). Registered before the dynamic import,
// so the loader intercepts `next/server`, `server-only` and the `@/` aliases.
register(new URL('./testSupport/spikeMiddlewareLoader.mjs', import.meta.url).href);
process.env.VIVREAL_SPIKE_FIXTURES = '1';
delete process.env.AWS_LAMBDA_FUNCTION_NAME;

const { middleware } = await import('./middleware.ts');
const { FIXTURE_EDGE_SECRET, FIXTURE_SITE_A, FIXTURE_SITE_B, FIXTURE_SITE_APEX, FIXTURE_HOST_A, FIXTURE_HOST_PARK, FIXTURE_HOST_APEX } = await import('./lib/spike/fixtures.ts');

const VA = String(Date.parse('2026-12-01T10:00:00.000Z'));
const VAPEX = String(Date.parse('2026-12-03T12:00:00.000Z'));

let fetchCalls = 0;
beforeEach(() => {
  fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('no network in this test');
  }) as typeof fetch; // fixture mode must never reach it
});

interface StubResponse {
  kind: 'response' | 'next' | 'rewrite' | 'redirect';
  status: number;
  headers: Headers;
  rewrite: URL | null;
  requestHeaders: Headers | null;
}

async function run(pathname: string, init: { method?: string; headers?: Record<string, string>; edge?: boolean } = {}): Promise<StubResponse> {
  const url = new URL(pathname, 'http://origin.example.test');
  const headers = new Headers(init.headers);
  if (init.edge !== false) headers.set('x-vivreal-edge', FIXTURE_EDGE_SECRET);
  const request = { method: init.method ?? 'GET', url: url.href, nextUrl: url, headers, cookies: { has: () => false } };
  // The stub request is duck-typed to the members middleware.ts reads; a real NextRequest cannot
  // be built outside Next's runtime.
  return (await middleware(request as never)) as unknown as StubResponse;
}

test('REFUSE: no edge secret, 403 no-store with noindex on a spike host; ALLOW: a file of public/ with none', async () => {
  const refused = await run(`/_h/${FIXTURE_HOST_A}/`, { edge: false });
  assert.equal(refused.status, 403);
  assert.equal(refused.headers.get('cache-control'), 'no-store');
  assert.equal(refused.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(refused.headers.get('x-vivreal-served-by'), 'shared');
  const served = await run('/vrlogo.png', { edge: false });
  assert.equal(served.kind, 'next');
  assert.equal(served.headers.get('x-vivreal-served-by'), 'shared');
});

test('ALLOW: a spike host page is rewritten under /sr/<site>/<version>, with only the site headers this middleware set', async () => {
  const forged = { 'x-vivreal-site-id': FIXTURE_SITE_B, 'x-vivreal-site-version': '1', 'x-vivreal-site-host': 'evil.example.test', 'x-vivreal-parked-host': 'evil.example.test' };
  const about = await run(`/_h/${FIXTURE_HOST_A}/about`, { headers: forged });
  assert.equal(about.kind, 'rewrite');
  assert.equal(about.rewrite?.pathname, `/sr/${FIXTURE_SITE_A}/${VA}/about`);
  const h = about.requestHeaders;
  assert.ok(h);
  assert.equal(h.get('x-vivreal-site-id'), FIXTURE_SITE_A);
  assert.equal(h.get('x-vivreal-site-version'), VA);
  assert.equal(h.get('x-vivreal-site-host'), FIXTURE_HOST_A);
  assert.equal(h.get('x-vivreal-parked-host'), null);
  assert.equal(h.get('x-vivreal-edge'), null, 'the edge secret never reaches a route');
  assert.equal(about.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.match(about.headers.get('x-vivreal-spike') ?? '', /^server-/);
  const home = await run(`/_h/${FIXTURE_HOST_A}/`);
  assert.equal(home.rewrite?.pathname, `/sr/${FIXTURE_SITE_A}/${VA}`);
  assert.equal(fetchCalls, 0);
});

test('ALLOW: a root route keeps its path, with the site headers', async () => {
  for (const viewer of ['/robots.txt', '/icon', '/sitemap.xml']) {
    const r = await run(`/_h/${FIXTURE_HOST_A}${viewer}`);
    assert.equal(r.kind, 'rewrite', viewer);
    assert.equal(r.rewrite?.pathname, viewer);
    assert.equal(r.requestHeaders?.get('x-vivreal-site-id'), FIXTURE_SITE_A);
  }
});

test('REFUSE: POST /api/contact on a spike host 405; a viewer /sr/ path 400', async () => {
  const post = await run(`/_h/${FIXTURE_HOST_A}/api/contact`, { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.kind, 'response');
  const direct = await run(`/sr/${FIXTURE_SITE_A}/${VA}`);
  assert.equal(direct.status, 400);
});

test('parked: GET / rewritten to /pk/<host> with no site headers; POST /api/subscribe carries the parked host this middleware set', async () => {
  const page = await run(`/_h/${FIXTURE_HOST_PARK}/`, { headers: { 'x-vivreal-site-id': FIXTURE_SITE_A } });
  assert.equal(page.kind, 'rewrite');
  assert.equal(page.rewrite?.pathname, `/pk/${FIXTURE_HOST_PARK}`);
  assert.equal(page.requestHeaders?.get('x-vivreal-site-id'), null);
  const signup = await run(`/_h/${FIXTURE_HOST_PARK}/api/subscribe`, { method: 'POST', headers: { 'x-vivreal-parked-host': 'evil.example.test' } });
  assert.equal(signup.kind, 'rewrite');
  assert.equal(signup.rewrite?.pathname, '/api/subscribe');
  assert.equal(signup.requestHeaders?.get('x-vivreal-parked-host'), FIXTURE_HOST_PARK);
  assert.equal(signup.headers.get('cache-control'), 'no-store');
});

test('a site host never carries a parked marker, even a forged one (the site keeps its own subscribe)', async () => {
  const r = await run(`/_h/${FIXTURE_HOST_APEX}/api/subscribe`, { method: 'POST', headers: { 'x-vivreal-parked-host': FIXTURE_HOST_PARK } });
  assert.equal(r.kind, 'rewrite');
  assert.equal(r.rewrite?.pathname, '/api/subscribe');
  assert.equal(r.requestHeaders?.get('x-vivreal-parked-host'), null);
  assert.equal(r.requestHeaders?.get('x-vivreal-site-id'), FIXTURE_SITE_APEX);
});

test('the apex fixture (not a spike host): its entry csp, no noindex, no build header', async () => {
  const r = await run(`/_h/${FIXTURE_HOST_APEX}/`);
  assert.equal(r.rewrite?.pathname, `/sr/${FIXTURE_SITE_APEX}/${VAPEX}`);
  assert.equal(r.headers.get('content-security-policy'), "frame-ancestors 'self'; script-src 'self' 'unsafe-inline'");
  assert.equal(r.headers.get('x-robots-tag'), null);
  assert.equal(r.headers.get('x-vivreal-spike'), null);
  assert.equal(r.headers.get('x-vivreal-served-by'), 'shared');
});
