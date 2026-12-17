// Release E, TPL-FORCED-500 (hq #177 review pass 1 B4; walk rows H-PARKED-FLIP, SP-SERVER-500): the walk
// arms ONE 500 from the shared server and reads its headers ("the forced 500 carries Cache-Control:
// no-store"). The REAL middleware in shared mode, with the real gate and the real resolver over an
// invented register held in the process slots the server's own modules read (as siteMarker.test.ts),
// and a real armed file in a fresh temporary folder. Only VR_Client_API is faked. Every id, host and
// secret is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs, { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { register } from 'node:module';

register(new URL('./testSupport/middlewareLoader.mjs', import.meta.url).href);

delete process.env.VIVREAL_SITE_MODE;

const { middleware } = await import('./middleware.ts');
const { __resetEdgeSiteMapCacheForTests } = await import('./lib/edgeSiteMap.ts');
const { createSiteResolver } = await import('./lib/hosting/resolverCore.ts');
type FleetRead = import('./lib/hosting/resolverCore.ts').FleetRead;

const SITE = 'a1'.repeat(12);
const HOST = 'bakery-a.example.test';
const SECRET = 'edge-secret-invented-for-tests';

const REGISTER: Record<string, FleetRead> = {
  [HOST]: {
    status: 'found',
    data: {
      siteId: SITE,
      groupID: 'c3'.repeat(12),
      apiKey: `key-${HOST}`,
      internalMeterKey: null,
      lifecycle: 'live',
      canonicalHost: HOST,
      wwwPreferred: false,
      state: 'active',
      redirectTo: null,
      scriptPolicy: 'enforce',
      version: '2026-12-01T10:00:00.000Z',
      paused: false,
    },
  },
};

const slots = globalThis as unknown as Record<symbol, unknown>; // the server modules' own process slots

let dir = '';
let armed = '';

beforeEach(() => {
  delete process.env.VIVREAL_SITE_MODE;
  __resetEdgeSiteMapCacheForTests();
  dir = mkdtempSync(path.join(tmpdir(), 'forced500-mw-'));
  armed = path.join(dir, 'force-500');
  process.env.VIVREAL_TEST_FORCE_500_FILE = armed;
  slots[Symbol.for('vivreal.hosting.edgeSecret')] = Promise.resolve(SECRET);
  slots[Symbol.for('vivreal.hosting.resolver')] = createSiteResolver({
    readFleetSite: async (host) => REGISTER[host] ?? { status: 'unknown' },
    readSiteVersion: async () => '2026-12-01T10:00:00.000Z',
    now: () => Date.parse('2026-12-08T12:00:00.000Z'),
    log: () => {},
  });
  globalThis.fetch = (async () => new Response(JSON.stringify({ success: false, error: 'Forbidden' }), { status: 403 })) as typeof fetch; // the edge map read only
});

afterEach(() => {
  delete process.env.VIVREAL_TEST_FORCE_500_FILE;
  delete process.env.VIVREAL_SITE_MODE;
  delete process.env.SITE_ID;
  delete process.env.API_KEY;
  rmSync(dir, { recursive: true, force: true });
});

interface StubResponse {
  kind: string;
  status: number;
  headers: Headers;
}

async function run(pathname: string): Promise<StubResponse> {
  const url = new URL(pathname, 'https://origin.invalid');
  const request = {
    method: 'GET',
    url: url.href,
    nextUrl: url,
    headers: new Headers({ 'user-agent': 'probe', 'x-vivreal-edge': SECRET }),
    cookies: { has: () => false },
  };
  return (await middleware(request as never)) as unknown as StubResponse; // the loader's NextResponse stand-in
}

const PAGE = `/_h/${HOST}/about`;
const arm = () => writeFileSync(armed, '');

test('ALLOW: an armed file gives one 500 with cache-control no-store, and the file is gone', async () => {
  arm();
  const response = await run(PAGE);
  assert.equal(response.kind, 'response');
  assert.equal(response.status, 500);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-vivreal-served-by'), 'shared');
  assert.equal(response.headers.get('x-middleware-rewrite'), null, 'no page is rendered');
  assert.equal(existsSync(armed), false);
});

test('ALLOW: the request after the forced 500 is the ordinary answer (the site page)', async () => {
  arm();
  assert.equal((await run(PAGE)).status, 500);
  const next = await run(PAGE);
  assert.equal(next.kind, 'rewrite');
  assert.ok(new URL(next.headers.get('x-middleware-rewrite') ?? '', 'https://x.invalid').pathname.startsWith(`/sr/${SITE}/`));
});

test('REFUSE: with no armed file the answer is the ordinary one', async () => {
  const response = await run(PAGE);
  assert.equal(response.kind, 'rewrite');
  assert.notEqual(response.status, 500);
});

test('REFUSE: the variable unset (production) reads no file: no file system call on the way to the ordinary answer', async () => {
  delete process.env.VIVREAL_TEST_FORCE_500_FILE;
  arm();
  const calls: string[] = [];
  const original = fs.unlinkSync;
  fs.unlinkSync = ((...args: Parameters<typeof fs.unlinkSync>) => {
    calls.push(String(args[0]));
    return original(...args);
  }) as typeof fs.unlinkSync;
  try {
    const response = await run(PAGE);
    assert.equal(response.kind, 'rewrite');
  } finally {
    fs.unlinkSync = original;
  }
  assert.deepEqual(calls, [], 'unlinkSync is never called');
  assert.equal(existsSync(armed), true, 'a file at the path is never touched');
});

test('REFUSE: fixed mode (a front-door build) ignores an armed file', async () => {
  process.env.VIVREAL_SITE_MODE = 'fixed';
  process.env.SITE_ID = SITE;
  process.env.API_KEY = 'test-api-key';
  arm();
  const response = await run('/about');
  assert.notEqual(response.status, 500);
  assert.equal(response.kind, 'rewrite');
  assert.equal(existsSync(armed), true, 'the armed file is left for the shared server');
});

test('REFUSE: two concurrent requests on one armed file give exactly one 500', async () => {
  arm();
  const answers = await Promise.all([run(PAGE), run(PAGE)]);
  assert.equal(answers.filter((r) => r.status === 500).length, 1, answers.map((r) => r.status).join(','));
  assert.equal(answers.filter((r) => r.kind === 'rewrite').length, 1);
});
