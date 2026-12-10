// Release E, SITE-MARKER-HEADER (hq's "Site marker contract"): every page answer from the shared
// server carries `x-vivreal-site-id: <siteId>`, set from the gate's resolution of this request's host,
// never from the page or the request; root routes and files carry none. hq's canary and cross-tenant
// probe read it with `x-vivreal-served-by: shared` (packages/fleet-ops/health-watcher, SITE_MARKER_HEADER).
//
// The REAL middleware in shared mode: the real gate and the real resolver (createSiteResolver over an
// invented register), held in the process slots the server's own modules read, so nothing reads AWS.
// Only VR_Client_API is faked (the edge site map read answers 403, so a page falls through to its
// render, the cold path). The marker is set before any render, so a page drawn from the floor carries
// the same answer headers. Every id, host and secret is invented.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(new URL('./testSupport/middlewareLoader.mjs', import.meta.url).href);

delete process.env.VIVREAL_SITE_MODE;

const { middleware } = await import('./middleware.ts');
const { __resetEdgeSiteMapCacheForTests } = await import('./lib/edgeSiteMap.ts');
const { createSiteResolver } = await import('./lib/hosting/resolverCore.ts');
type FleetRead = import('./lib/hosting/resolverCore.ts').FleetRead;

const SITE_A = 'a1'.repeat(12);
const SITE_B = 'b2'.repeat(12);
const HOST_A = 'bakery-a.example.test';
const HOST_B = 'florist-b.example.test';
const HOST_PARKED = 'parked-c.example.test';
const SECRET = 'edge-secret-invented-for-tests';
const MARKER = 'x-vivreal-site-id';

const answer = (siteId: string, host: string, over: Record<string, unknown> = {}) => ({
  siteId,
  groupID: siteId.replace(/^../, 'c3'),
  apiKey: `key-${host}`,
  internalMeterKey: null,
  lifecycle: 'live',
  canonicalHost: host,
  wwwPreferred: false,
  state: 'active',
  redirectTo: null,
  scriptPolicy: 'enforce',
  version: '2026-12-01T10:00:00.000Z',
  paused: false,
  ...over,
});

const REGISTER: Record<string, FleetRead> = {
  [HOST_A]: { status: 'found', data: answer(SITE_A, HOST_A) },
  [HOST_B]: { status: 'found', data: answer(SITE_B, HOST_B) },
  [HOST_PARKED]: {
    status: 'found',
    data: answer(SITE_A, HOST_PARKED, { state: 'parked', siteId: null, apiKey: null, parked: { businessName: 'Parked Shop', accent: null } }),
  },
};

const slots = globalThis as unknown as Record<symbol, unknown>; // the server modules' own process slots

/** When set, the next edge map read waits here: its request has been decided and is mid-answer. */
let hold: { seen: () => void; released: Promise<void> } | null = null;

beforeEach(() => {
  __resetEdgeSiteMapCacheForTests();
  hold = null;
  slots[Symbol.for('vivreal.hosting.edgeSecret')] = Promise.resolve(SECRET);
  slots[Symbol.for('vivreal.hosting.resolver')] = createSiteResolver({
    readFleetSite: async (host) => REGISTER[host] ?? { status: 'unknown' },
    readSiteVersion: async () => '2026-12-01T10:00:00.000Z',
    now: () => Date.parse('2026-12-08T12:00:00.000Z'),
    log: () => {},
  });
  globalThis.fetch = (async () => {
    const held = hold;
    if (held) {
      hold = null;
      held.seen();
      await held.released;
    }
    return new Response(JSON.stringify({ success: false, error: 'Forbidden' }), { status: 403 });
  }) as typeof fetch; // the edge map read only
});

interface StubResponse {
  kind: string;
  status: number;
  headers: Headers;
}

function edgeRequest(pathname: string, init: { method?: string; headers?: Record<string, string> } = {}) {
  const url = new URL(pathname, 'https://origin.invalid');
  return {
    method: init.method ?? 'GET',
    url: url.href,
    nextUrl: url,
    headers: new Headers({ 'user-agent': 'probe', 'x-vivreal-edge': SECRET, ...init.headers }),
    cookies: { has: () => false },
  };
}

async function run(pathname: string, init?: Parameters<typeof edgeRequest>[1]): Promise<StubResponse> {
  return (await middleware(edgeRequest(pathname, init) as never)) as unknown as StubResponse; // the loader's NextResponse stand-in
}

const rewriteOf = (r: StubResponse) => new URL(r.headers.get('x-middleware-rewrite') ?? '', 'https://x.invalid').pathname;

test('ALLOW: a cached page, a per-request page and the home page each answer with their own site id', async () => {
  for (const [pathname, target] of [
    [`/_h/${HOST_A}/about`, `/sr/${SITE_A}/`],
    [`/_h/${HOST_A}/shop?search=bread`, `/sr/${SITE_A}/`],
    [`/_h/${HOST_A}/`, `/sr/${SITE_A}/`],
  ]) {
    const response = await run(pathname);
    assert.equal(response.headers.get(MARKER), SITE_A, pathname);
    assert.equal(response.headers.get('x-vivreal-served-by'), 'shared', pathname);
    assert.ok(rewriteOf(response).startsWith(target), `${pathname} renders site A's page`);
  }
  const perRequest = await run(`/_h/${HOST_A}/shop?search=bread`);
  assert.match(rewriteOf(perRequest), /\/~q\/shop$/, 'control: the query takes the per-request twin');
});

test('REFUSE: two interleaved sites never carry each other\'s id', async () => {
  // A is decided and held mid-answer (at its edge map read); B is decided and answered whole; then A
  // finishes. Both decisions are made before either answer is out.
  let seen!: () => void;
  let release!: () => void;
  const aMidAnswer = new Promise<void>((resolve) => {
    seen = resolve;
  });
  hold = { seen, released: new Promise<void>((resolve) => (release = resolve)) };
  const first = run(`/_h/${HOST_A}/about`);
  await aMidAnswer;
  const second = await run(`/_h/${HOST_B}/about`);
  release();
  const later = await first;
  assert.equal(second.headers.get(MARKER), SITE_B);
  assert.equal(later.headers.get(MARKER), SITE_A);
  assert.ok(rewriteOf(later).startsWith(`/sr/${SITE_A}/`) && rewriteOf(second).startsWith(`/sr/${SITE_B}/`));
});

test('REFUSE: a site id the request sends is never the answer\'s', async () => {
  const response = await run(`/_h/${HOST_A}/about`, { headers: { [MARKER]: SITE_B } });
  assert.equal(response.headers.get(MARKER), SITE_A);
});

test('REFUSE: root routes and files carry no site id (APIs, pictures, robots, sitemap, static files)', async () => {
  for (const [pathname, method] of [
    [`/_h/${HOST_A}/api/subscribe`, 'POST'],
    [`/_h/${HOST_A}/api/indexnow/urls`, 'POST'],
    [`/_h/${HOST_A}/robots.txt`, 'GET'],
    [`/_h/${HOST_A}/sitemap.xml`, 'GET'],
    [`/_h/${HOST_A}/img/menu/bread`, 'GET'],
    [`/_h/${HOST_A}/favicon.ico`, 'GET'],
    ['/_next/static/chunks/app.js', 'GET'],
  ]) {
    const response = await run(pathname, { method });
    assert.equal(response.headers.get(MARKER), null, pathname);
  }
  // Control: the same host's page does carry it, so the check above can fail.
  assert.equal((await run(`/_h/${HOST_A}/menu`)).headers.get(MARKER), SITE_A);
});

test('REFUSE: no site answer means no site id (an unknown host, a parked host, no edge secret)', async () => {
  const unknown = await run('/_h/nobody.example.test/about');
  assert.equal(unknown.status, 404);
  assert.equal(unknown.headers.get(MARKER), null);
  const parked = await run(`/_h/${HOST_PARKED}/`);
  assert.equal(rewriteOf(parked), `/pk/${HOST_PARKED}`, 'control: the parked holding page');
  assert.equal(parked.headers.get(MARKER), null);
  const direct = (await middleware({ ...edgeRequest(`/_h/${HOST_A}/about`), headers: new Headers() } as never)) as unknown as StubResponse; // no edge secret
  assert.equal(direct.status, 403);
  assert.equal(direct.headers.get(MARKER), null);
});

// Release E, TPL-VID-6: the shared server serving customers' sites never sets `vr_vid` (it is set in the
// browser at the Accept press, on Vivreal's own builds only: src/lib/visitorId.ts).
test('TPL-VID-6 REFUSE: no shared-mode middleware answer carries a Set-Cookie for vr_vid', async () => {
  let answered = 0;
  for (const pathname of [`/_h/${HOST_A}/`, `/_h/${HOST_A}/about`, `/_h/${HOST_A}/shop?search=bread`, `/_h/${HOST_A}/robots.txt`, `/_h/${HOST_PARKED}/`, '/_h/nobody.example.test/about']) {
    for (const cookie of ['', 'vr_consent=accepted', `vr_vid=${'ab'.repeat(16)}; vr_consent=accepted`]) {
      const response = await run(pathname, { headers: cookie ? { cookie } : {} });
      answered += 1;
      assert.doesNotMatch(response.headers.get('set-cookie') ?? '', /vr_vid/i, `${pathname} with ${cookie || 'no cookie'}`);
    }
  }
  assert.equal(answered, 18);
  // Control: the answers were read for real.
  assert.equal((await run(`/_h/${HOST_A}/menu`)).headers.get(MARKER), SITE_A);
});
