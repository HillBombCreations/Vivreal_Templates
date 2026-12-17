// TPL-3 (release E walk, W1-D-B5): the parked holding page links /icon and /apple-icon (the root icon
// files reach every route under the app, the parked root layout included, and a file-based icon
// outranks a page's own icons), and the gate refused both on a parked host, so each was a 404 that
// Firefox counts. A parked host now answers them with the static Vivreal mark from public/.
//
// The REAL middleware in shared mode, as siteMarker.test.ts drives it: the real gate and the real
// resolver over an invented register, held in the process slots the server's own modules read, so
// nothing reads AWS. Every fetch is counted: the parked answer must read no site data. Every id, host
// and secret is invented.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register(new URL('./testSupport/middlewareLoader.mjs', import.meta.url).href);

delete process.env.VIVREAL_SITE_MODE;

const { middleware } = await import('./middleware.ts');
const { __resetEdgeSiteMapCacheForTests } = await import('./lib/edgeSiteMap.ts');
const { createSiteResolver } = await import('./lib/hosting/resolverCore.ts');
type FleetRead = import('./lib/hosting/resolverCore.ts').FleetRead;

const SITE_A = 'a1'.repeat(12);
const HOST_A = 'bakery-a.example.test';
const HOST_PARKED = 'parked-c.example.test';
const SECRET = 'edge-secret-invented-for-tests';
const MARK = new Uint8Array(readFileSync(new URL('../public/vrlogo.png', import.meta.url)));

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
  [HOST_PARKED]: {
    status: 'found',
    data: answer(SITE_A, HOST_PARKED, { state: 'parked', siteId: null, apiKey: null, parked: { businessName: 'Parked Shop', accent: null } }),
  },
};

const slots = globalThis as unknown as Record<symbol, unknown>; // the server modules' own process slots
let fetchCalls: string[] = [];

beforeEach(() => {
  __resetEdgeSiteMapCacheForTests();
  fetchCalls = [];
  slots[Symbol.for('vivreal.hosting.edgeSecret')] = Promise.resolve(SECRET);
  slots[Symbol.for('vivreal.hosting.resolver')] = createSiteResolver({
    readFleetSite: async (host) => REGISTER[host] ?? { status: 'unknown' },
    readSiteVersion: async () => '2026-12-01T10:00:00.000Z',
    now: () => Date.parse('2026-12-08T12:00:00.000Z'),
    log: () => {},
  });
  globalThis.fetch = (async (input: string | URL | Request) => {
    fetchCalls.push(String(input instanceof Request ? input.url : input));
    return new Response(JSON.stringify({ success: false, error: 'Forbidden' }), { status: 403 });
  }) as typeof fetch; // every site data read is counted
});

interface StubResponse {
  kind: string;
  status: number;
  body: unknown;
  headers: Headers;
}

async function run(pathname: string, method = 'GET'): Promise<StubResponse> {
  const url = new URL(pathname, 'https://origin.invalid');
  const request = {
    method,
    url: url.href,
    nextUrl: url,
    headers: new Headers({ 'user-agent': 'probe', 'x-vivreal-edge': SECRET }),
    cookies: { has: () => false },
  };
  return (await middleware(request as never)) as unknown as StubResponse; // the loader's NextResponse stand-in
}

const rewriteOf = (r: StubResponse) => new URL(r.headers.get('x-middleware-rewrite') ?? '', 'https://x.invalid').pathname;

test('control: the mark is a PNG in public/', () => {
  assert.deepEqual([...MARK.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});

for (const icon of ['/icon', '/apple-icon']) {
  test(`TPL-3 ALLOW: a parked host's ${icon} answers 200 image/png with the mark's bytes`, async () => {
    const response = await run(`/_h/${HOST_PARKED}${icon}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal(response.headers.get('cache-control'), 's-maxage=30', "the holding page's own s-maxage=30");
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.ok(response.body instanceof Uint8Array, 'the answer carries bytes');
    assert.deepEqual(Buffer.from(response.body as Uint8Array), Buffer.from(MARK), "the mark's bytes, the same for every parked host");
  });

  test(`TPL-3 REFUSE: a parked host's ${icon} reads no site data`, async () => {
    await run(`/_h/${HOST_PARKED}${icon}`);
    await run(`/_h/${HOST_PARKED}${icon}`, 'HEAD');
    assert.deepEqual(fetchCalls, []);
  });

  test(`TPL-3 REFUSE: a site host's ${icon} still answers the site's own icon route`, async () => {
    const response = await run(`/_h/${HOST_A}${icon}`);
    assert.equal(response.kind, 'rewrite');
    assert.equal(rewriteOf(response), icon, "the site's own icon route, not the mark");
    assert.notEqual(response.headers.get('content-type'), 'image/png');
  });

  test(`TPL-3 REFUSE: a POST to a parked host's ${icon} is still the parked 404`, async () => {
    const response = await run(`/_h/${HOST_PARKED}${icon}`, 'POST');
    assert.equal(response.status, 404);
  });
}

test("TPL-3 REFUSE: a parked host's /favicon.ico and any other path still answer 404", async () => {
  for (const pathname of ['/favicon.ico', '/icon.png', '/icons', '/about', '/apple-icon/x']) {
    const response = await run(`/_h/${HOST_PARKED}${pathname}`);
    assert.equal(response.status, 404, pathname);
    assert.equal(response.headers.get('cache-control'), 'no-store', pathname);
  }
  assert.deepEqual(fetchCalls, []);
});

test("control: the parked holding page is still the rewrite to /pk/<host>", async () => {
  assert.equal(rewriteOf(await run(`/_h/${HOST_PARKED}/`)), `/pk/${HOST_PARKED}`);
});
