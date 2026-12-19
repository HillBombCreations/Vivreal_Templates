// TPL-PREVIEW-HOST: on the shared server, a site answer's own redirects (the preview 307, an authored
// 301, a legacy 308) name the site's PUBLIC address. Next hands the middleware this server's own listen
// address (`https://localhost:8080` behind the function's adapter) and leaves a Location built on it
// absolute, so after release E moved every site onto the shared server, a valid preview link answered
// `307 Location: https://localhost:8080/api/preview/enable` on every site.
//
// The REAL middleware in shared mode: the real gate and the real resolver (createSiteResolver over an
// invented register), held in the process slots the server's own modules read, so nothing reads AWS.
// Only VR_Client_API is faked. The request URL is the server's own address, as in production. Every
// id, host, token and secret is invented.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(new URL('./testSupport/middlewareLoader.mjs', import.meta.url).href);

delete process.env.VIVREAL_SITE_MODE;

const { middleware } = await import('./middleware.ts');
const { __resetEdgeSiteMapCacheForTests } = await import('./lib/edgeSiteMap.ts');
const { createSiteResolver } = await import('./lib/hosting/resolverCore.ts');
const { isWellFormedPreviewToken, resolvePreviewRedirectTarget, PREVIEW_ENABLE_TOKEN_PARAM, PREVIEW_ENABLE_REDIRECT_PARAM } = await import('./lib/api/previewToken.ts');
type FleetRead = import('./lib/hosting/resolverCore.ts').FleetRead;

const SITE_A = 'a1'.repeat(12);
const HOST_A = 'bakery-a.example.test';
const HOST_ALIAS = 'www.bakery-a.example.test';
const FORGED = 'evil.example.test';
const SECRET = 'edge-secret-invented-for-tests';
/** The address Next hands the middleware on the shared server: its own listen address. */
const SERVER_ORIGIN = 'https://localhost:8080';
/** Well formed (base64url payload, a dot, hex), so the middleware takes the preview path. */
const TOKEN = `${Buffer.from(`${'c3'.repeat(12)}:1`).toString('base64url')}.0123abcd`;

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
  [HOST_ALIAS]: { status: 'found', data: answer(SITE_A, HOST_A, { redirectTo: `https://${HOST_A}` }) },
};

const slots = globalThis as unknown as Record<symbol, unknown>; // the server modules' own process slots

/** The edge site map the fake VR_Client_API answers: two pages and the authored redirects given. */
function useSiteMap(redirects: Array<{ from: string; to: string; status?: number }>) {
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ success: true, data: { pages: [{ slug: 'about' }], redirects, siteDetails: { values: {} } }, error: null }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )) as typeof fetch; // the edge map read only
}

beforeEach(() => {
  __resetEdgeSiteMapCacheForTests();
  slots[Symbol.for('vivreal.hosting.edgeSecret')] = Promise.resolve(SECRET);
  slots[Symbol.for('vivreal.hosting.resolver')] = createSiteResolver({
    readFleetSite: async (host) => REGISTER[host] ?? { status: 'unknown' },
    readSiteVersion: async () => '2026-12-01T10:00:00.000Z',
    now: () => Date.parse('2026-12-08T12:00:00.000Z'),
    log: () => {},
  });
  useSiteMap([]);
});

interface StubResponse {
  kind: string;
  status: number;
  headers: Headers;
}

function edgeRequest(pathname: string, headers: Record<string, string> = {}) {
  const url = new URL(pathname, SERVER_ORIGIN);
  return {
    method: 'GET',
    url: url.href,
    nextUrl: url,
    headers: new Headers({ host: 'localhost:8080', 'user-agent': 'probe', 'x-vivreal-edge': SECRET, ...headers }),
    cookies: { has: () => false },
  };
}

async function run(pathname: string, headers?: Record<string, string>): Promise<StubResponse> {
  return (await middleware(edgeRequest(pathname, headers) as never)) as unknown as StubResponse; // the loader's NextResponse stand-in
}

function locationOf(response: StubResponse): URL {
  const raw = response.headers.get('location');
  assert.ok(raw, `a Location (status ${response.status})`);
  return new URL(raw);
}

test('ALLOW: a valid preview link redirects to the PUBLIC host, the same path and query kept', async () => {
  const response = await run(`/_h/${HOST_A}/about?view=week&vivreal_preview=${TOKEN}`);
  assert.equal(response.status, 307);
  const location = locationOf(response);
  assert.equal(location.origin, `https://${HOST_A}`, 'the site the visitor asked for, never the server');
  assert.equal(location.pathname, '/api/preview/enable');
  assert.equal(location.searchParams.get('token'), TOKEN);
  assert.equal(location.searchParams.get('redirect'), '/about?view=week', 'back to the same page, the preview param dropped');
});

test('ALLOW: the home page preview redirects to the public host too', async () => {
  const location = locationOf(await run(`/_h/${HOST_A}/?vivreal_preview=${TOKEN}`));
  assert.equal(location.href, `https://${HOST_A}/api/preview/enable?token=${TOKEN}&redirect=%2F`);
});

test('REFUSE: a forged Host, X-Forwarded-Host or Forwarded header never becomes the redirect target', async () => {
  const response = await run(`/_h/${HOST_A}/about?vivreal_preview=${TOKEN}`, {
    host: FORGED,
    'x-forwarded-host': FORGED,
    forwarded: `host=${FORGED};proto=https`,
  });
  assert.equal(response.status, 307);
  const location = locationOf(response);
  assert.equal(location.host, HOST_A, 'the host the gate resolved, never a request header');
  assert.notEqual(location.hostname, 'localhost', 'never the server\'s own address');
});

test('REFUSE: a host the resolver does not answer as a site gets no redirect at all', async () => {
  const unknown = await run(`/_h/${FORGED}/about?vivreal_preview=${TOKEN}`);
  assert.equal(unknown.status, 404);
  assert.equal(unknown.headers.get('location'), null);
  const unsecured = (await middleware({ ...edgeRequest(`/_h/${HOST_A}/about?vivreal_preview=${TOKEN}`), headers: new Headers() } as never)) as unknown as StubResponse; // no edge secret
  assert.equal(unsecured.status, 403);
  assert.equal(unsecured.headers.get('location'), null);
  // An alias host answers the resolver's 301 to the canonical address, not a preview on the alias.
  const alias = await run(`/_h/${HOST_ALIAS}/about?vivreal_preview=${TOKEN}`);
  assert.equal(alias.status, 301);
  assert.equal(locationOf(alias).host, HOST_A);
});

test('ALLOW: an authored redirect (301) and a legacy address (308) name the public host', async () => {
  useSiteMap([
    { from: '/old-menu', to: '/about', status: 301 },
    { from: '/about.php', to: '/about', status: 301 },
  ]);
  const authored = await run(`/_h/${HOST_A}/old-menu`);
  assert.equal(authored.status, 301);
  assert.equal(locationOf(authored).href, `https://${HOST_A}/about`);
  const legacy = await run(`/_h/${HOST_A}/about.php`);
  assert.equal(legacy.status, 308);
  assert.equal(locationOf(legacy).href, `https://${HOST_A}/about`);
});

test('REFUSE: an authored redirect to another origin is still not followed on the public origin', async () => {
  useSiteMap([
    { from: '/away', to: `https://${FORGED}/`, status: 301 },
    { from: '/slashes', to: `//${FORGED}/`, status: 301 },
  ]);
  for (const pathname of ['/away', '/slashes']) {
    const response = await run(`/_h/${HOST_A}${pathname}`, { host: FORGED, 'x-forwarded-host': FORGED });
    assert.equal(response.headers.get('location'), null, pathname);
    assert.equal(response.kind, 'rewrite', `${pathname} falls through to the page layer`);
  }
  // Control: a same-site authored redirect in the same map is followed.
  useSiteMap([{ from: '/away', to: '/about', status: 301 }]);
  __resetEdgeSiteMapCacheForTests();
  assert.equal(locationOf(await run(`/_h/${HOST_A}/away`)).href, `https://${HOST_A}/about`);
});

// FIND-TILE-REFUSED (release E): the daily site tile capture opens `?vivreal_preview=<token>` on every site. On stable
// 532806a a moved site answered `307 https://localhost:8080/api/preview/enable?...`, the capture's browser followed it
// to its own localhost and every capture since the hosting move was refused. These requests have the front door's real
// shape: this server's own URL and Host, the site's public host only in X-Forwarded-Host.
const FRONT_DOOR = { host: 'localhost:8080', 'x-forwarded-host': HOST_A, 'x-forwarded-proto': 'https' };
const INTERNAL = /localhost|127\.0\.0\.1|:8080|\/_h\//;

test('FIND-TILE-REFUSED REFUSE: behind the shared front door no redirect names localhost, the server\'s origin or /_h/', async () => {
  useSiteMap([
    { from: '/old-menu', to: '/about', status: 301 },
    { from: '/about.php', to: '/about', status: 301 },
  ]);
  const answers = [
    await run(`/_h/${HOST_A}/?vivreal_preview=${TOKEN}`, FRONT_DOOR),
    await run(`/_h/${HOST_A}/about?view=week&vivreal_preview=${TOKEN}`, FRONT_DOOR),
    await run(`/_h/${HOST_A}/old-menu`, FRONT_DOOR),
    await run(`/_h/${HOST_A}/about.php`, FRONT_DOOR),
  ];
  assert.deepEqual(answers.map((r) => r.status), [307, 307, 301, 308], 'control: the four redirect answers');
  for (const answer of answers) {
    const raw = answer.headers.get('location') ?? '';
    assert.doesNotMatch(raw, INTERNAL, raw);
    assert.equal(new URL(raw, `https://${HOST_A}`).origin, `https://${HOST_A}`, raw);
  }
});

test('FIND-TILE-REFUSED ALLOW: the capture\'s 307 carries exactly what the enable route reads, a well-formed token and the page to land on', async () => {
  const location = locationOf(await run(`/_h/${HOST_A}/?vivreal_preview=${TOKEN}`, FRONT_DOOR));
  assert.equal(location.href, `https://${HOST_A}/api/preview/enable?token=${TOKEN}&redirect=%2F`);
  // The enable route's own reads (`app/api/preview/enable/route.ts`): a well-formed token sets the cookies, and the
  // redirect is where it lands. The cookie and the landing are read on a real build by the sample check.
  assert.ok(isWellFormedPreviewToken(location.searchParams.get(PREVIEW_ENABLE_TOKEN_PARAM)));
  assert.equal(resolvePreviewRedirectTarget(location.searchParams.get(PREVIEW_ENABLE_REDIRECT_PARAM)), '/');
  const page = locationOf(await run(`/_h/${HOST_A}/about?view=week&vivreal_preview=${TOKEN}`, FRONT_DOOR));
  assert.equal(resolvePreviewRedirectTarget(page.searchParams.get(PREVIEW_ENABLE_REDIRECT_PARAM)), '/about?view=week');
});

test('ALLOW: the rewrite to the page stays on this server, never the public host', async () => {
  const response = await run(`/_h/${HOST_A}/about`);
  assert.equal(response.kind, 'rewrite');
  const target = new URL(response.headers.get('x-middleware-rewrite') ?? '');
  assert.equal(target.origin, SERVER_ORIGIN);
  assert.ok(target.pathname.startsWith(`/sr/${SITE_A}/`), target.pathname);
});
