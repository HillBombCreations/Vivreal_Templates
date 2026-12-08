// Release E hosting (design 6.6): the eight tenant isolation boundaries, each with its ALLOW and REFUSE
// test on the real mechanism, gathered in one file. Where a boundary's full proof lives in a module's own
// spec, the last test here names that spec and the test, so a removed proof fails this file too. Every id,
// host and key is invented.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSiteResolver, type FleetRead } from './resolverCore.ts';
import { decideFixedGate, decideGate, siteRewritePath, type EdgeCheck, type GateDecision, type GateRequest } from './gate.ts';
import { dataCacheKey, siteReadKey } from '../api/siteCacheKey.ts';
import { floorKey } from '../api/floor/siteFloor.ts';
import { PREVIEW_TOKEN_COOKIE, resolvePreviewToken } from '../api/previewToken.ts';
import { currentApiKey, siteSource } from '../site/currentSite.ts';
import type { CurrentSite } from '../site/siteContextCore.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SITE_A = 'a1'.repeat(12);
const SITE_B = 'b2'.repeat(12);
const GROUP_A = 'a3'.repeat(12);
const GROUP_B = 'b4'.repeat(12);
const KEY_A = 'key-a-invented-0001';
const KEY_B = 'key-b-invented-0002';
const HOST_A = 'bakery-a.example.test';
const HOST_B = 'florist-b.example.test';
const HOST_OLD = 'old-name.example.test';
const SECRET = 'edge-secret-invented-for-tests';
const V = '2026-12-01T10:00:00.000Z';

const answer = (siteId: string, groupID: string, apiKey: string, host: string, over: Record<string, unknown> = {}) => ({
  siteId,
  groupID,
  apiKey,
  internalMeterKey: null,
  lifecycle: 'live',
  canonicalHost: host,
  wwwPreferred: false,
  state: 'active',
  redirectTo: null,
  scriptPolicy: 'enforce',
  version: V,
  paused: false,
  ...over,
});

const REGISTER: Record<string, FleetRead> = {
  [HOST_A]: { status: 'found', data: answer(SITE_A, GROUP_A, KEY_A, HOST_A) },
  [HOST_B]: { status: 'found', data: answer(SITE_B, GROUP_B, KEY_B, HOST_B) },
  [HOST_OLD]: { status: 'found', data: answer(SITE_A, GROUP_A, KEY_A, HOST_A, { state: 'retained', redirectTo: `https://${HOST_A}` }) },
};

/** The real resolver over an invented register, behind the real gate. */
function server() {
  const resolver = createSiteResolver({
    readFleetSite: async (host) => REGISTER[host] ?? { status: 'unknown' },
    readSiteVersion: async () => V,
    now: () => Date.parse('2026-12-08T12:00:00.000Z'),
    log: () => {},
  });
  const deps = {
    checkEdgeSecret: async (presented: string | null): Promise<EdgeCheck> => (presented === SECRET ? 'ok' : 'mismatch'),
    isPublicFile: () => false,
    resolve: (host: string) => resolver.resolve(host),
    log: () => {},
  };
  return (req: Partial<GateRequest> & { pathname: string }): Promise<GateDecision> =>
    decideGate({ method: 'GET', search: '', edgeHeader: SECRET, ...req }, deps);
}

const status = (d: GateDecision) => (d.kind === 'answer' ? d.status : d.kind);
const servedSite = (d: GateDecision) => (d.kind === 'site' ? d.site.siteId : null);

test('boundary 1 ALLOW: a registered host resolves to its own site', async () => {
  const gate = server();
  assert.equal(servedSite(await gate({ pathname: `/_h/${HOST_A}/` })), SITE_A);
  assert.equal(servedSite(await gate({ pathname: `/_h/${HOST_B}/` })), SITE_B);
});

test("boundary 1 REFUSE: an unregistered host answers 404, a retained host 301, never another site's page", async () => {
  const gate = server();
  const unknown = await gate({ pathname: '/_h/nobody.example.test/' });
  assert.equal(status(unknown), 404);
  const retained = await gate({ pathname: `/_h/${HOST_OLD}/menu` });
  assert.equal(status(retained), 301);
  assert.equal(retained.kind === 'answer' ? retained.headers.location : null, `https://${HOST_A}/menu`);
  assert.equal(servedSite(retained), null);
});

test('boundary 2 ALLOW: the same path on two hosts renders two different sites', async () => {
  const gate = server();
  const a = await gate({ pathname: `/_h/${HOST_A}/about` });
  const b = await gate({ pathname: `/_h/${HOST_B}/about` });
  assert.ok(a.kind === 'site' && b.kind === 'site');
  const rewrite = (d: GateDecision) => (d.kind === 'site' ? siteRewritePath(d.site, d.viewerPath, () => false, '') : '');
  assert.notEqual(rewrite(a), rewrite(b));
  assert.ok(rewrite(a).includes(SITE_A) && rewrite(b).includes(SITE_B));
});

test('boundary 2 REFUSE: a forged /_h/<other host> viewer path and an internal /sr/ viewer path answer 400', async () => {
  const gate = server();
  assert.equal(status(await gate({ pathname: `/_h/${HOST_A}/_h/${HOST_B}/` })), 400);
  assert.equal(status(await gate({ pathname: `/_h/${HOST_A}/sr/${SITE_B}/0/` })), 400);
  assert.equal(status(await gate({ pathname: `/sr/${SITE_B}/0/` })), 400);
});

test('boundary 3 ALLOW: a request through the edge (with the secret) is served', async () => {
  assert.equal(servedSite(await server()({ pathname: `/_h/${HOST_A}/` })), SITE_A);
});

test('boundary 3 REFUSE: a direct request (no edge secret) answers 403 no-store; the front-door gate 404s /_h/ and /sr/', async () => {
  const gate = server();
  for (const edgeHeader of [null, 'wrong-secret']) {
    const d = await gate({ pathname: `/_h/${HOST_A}/`, edgeHeader });
    assert.equal(status(d), 403);
    assert.equal(d.kind === 'answer' ? d.headers['cache-control'] : null, 'no-store');
  }
  const fixed = { fixedSite: async () => ({ siteId: SITE_A, version: '0', host: 'front-door' }) };
  for (const pathname of [`/_h/${HOST_B}/`, `/sr/${SITE_B}/0/`]) {
    assert.equal(status(await decideFixedGate({ method: 'GET', pathname, search: '', edgeHeader: null }, fixed)), 404);
  }
});

test('boundary 4 ALLOW and REFUSE: two sites with the same slug get two page cache paths; the site id is in each', () => {
  const a = siteRewritePath({ siteId: SITE_A, version: '1' }, '/menu', () => false, '');
  const b = siteRewritePath({ siteId: SITE_B, version: '1' }, '/menu', () => false, '');
  assert.equal(a, siteRewritePath({ siteId: SITE_A, version: '1' }, '/menu', () => false, ''));
  assert.notEqual(a, b);
  assert.ok(a.startsWith(`/sr/${SITE_A}/`) && b.startsWith(`/sr/${SITE_B}/`));
});

test('boundary 5 ALLOW: the data cache, memo and floor keys of one site, version and path are stable', () => {
  const read = '/tenant/integrationObjects?type=instagram';
  assert.deepEqual(dataCacheKey(SITE_A, '1', read), dataCacheKey(SITE_A, '1', read));
  assert.equal(siteReadKey(SITE_A, read), siteReadKey(SITE_A, read));
  assert.equal(floorKey(SITE_A, '1', read), floorKey(SITE_A, '1', read));
});

test("boundary 5 REFUSE: two groups' sites reading the same Instagram path never share a data, memo or floor key", () => {
  const read = '/tenant/integrationObjects?type=instagram';
  assert.notDeepEqual(dataCacheKey(SITE_A, '1', read), dataCacheKey(SITE_B, '1', read));
  assert.notEqual(siteReadKey(SITE_A, read), siteReadKey(SITE_B, read));
  const a = floorKey(SITE_A, '1', read);
  const b = floorKey(SITE_B, '1', read);
  assert.ok(a && b && a !== b && a.startsWith(`${SITE_A}/`) && b.startsWith(`${SITE_B}/`));
});

test("boundary 6 ALLOW and REFUSE: two renders interleaved on one server each send only their own site's key", async (t) => {
  const request = new AsyncLocalStorage<CurrentSite>();
  const keys: Record<string, string> = { [SITE_A]: KEY_A, [SITE_B]: KEY_B };
  t.mock.method(siteSource, 'currentSite', async () => request.getStore() ?? null);
  t.mock.method(siteSource, 'credentialsFor', async (siteId: string) =>
    keys[siteId] ? { groupID: siteId === SITE_A ? GROUP_A : GROUP_B, apiKey: keys[siteId], internalMeterKey: null } : null,
  );
  const render = (siteId: string, delays: number[]) =>
    request.run({ siteId, version: '1', host: null }, async () => {
      const sent: string[] = [];
      for (const ms of delays) {
        await new Promise((r) => setTimeout(r, ms));
        sent.push(await currentApiKey());
      }
      return sent;
    });
  const [a, b] = await Promise.all([render(SITE_A, [5, 0, 5]), render(SITE_B, [0, 5, 0])]);
  assert.deepEqual(a, [KEY_A, KEY_A, KEY_A]);
  assert.deepEqual(b, [KEY_B, KEY_B, KEY_B]);
  mock.restoreAll();
});

/** A token of Secure's wire shape (`base64url(groupID:expires_ms).hex`); the signature is made up. */
const tokenFor = (groupID: string) => `${Buffer.from(`${groupID}:1765000000000`, 'utf8').toString('base64url')}.${'c'.repeat(64)}`;
const previewOn = (token: string, siteGroupID: string | null) =>
  resolvePreviewToken(
    async () => ({ isEnabled: true }),
    async () => ({ get: (name: string) => (name === PREVIEW_TOKEN_COOKIE ? { value: token } : undefined) }),
    async () => siteGroupID,
  );

test('boundary 7 ALLOW: a preview link for site A turns preview on for A', async () => {
  const token = tokenFor(GROUP_A);
  assert.equal(await previewOn(token, GROUP_A), token);
});

test("boundary 7 REFUSE: A's preview cookie on B's host is not relayed, so B renders its public page", async () => {
  assert.equal(await previewOn(tokenFor(GROUP_A), GROUP_B), null);
  assert.equal(await previewOn(tokenFor(GROUP_A), null), null, 'no site group: no preview');
  assert.equal(await previewOn(tokenFor(GROUP_A.toUpperCase()), GROUP_A), null, 'mixed case is another id');
  assert.equal(await previewOn(tokenFor(` ${GROUP_A}`), GROUP_A), null, 'padded is another id');
  assert.equal(await previewOn(`${Buffer.from('no-group', 'utf8').toString('base64url')}.${'c'.repeat(64)}`, GROUP_A), null);
});

test('boundaries 1 to 8: each module spec that carries the rest of a boundary still holds its test', () => {
  const proofs: Array<[number, string, string]> = [
    [1, 'src/lib/hosting/resolverCore.test.ts', 'a never-seen host'],
    [3, 'src/lib/hosting/gate.test.ts', 'TPL-ORIGIN-AUTH REFUSE'],
    [5, 'src/lib/api/siteCacheKey.test.ts', 'REFUSE: a read of site B never joins site A'],
    [5, 'src/lib/edgeSiteMapSites.test.ts', 'REFUSE: site B frozen never freezes site A'],
    [5, 'eslint-rules/hosting-boundaries.test.mjs', 'REFUSE through the real config: a new process.env.SITE_ID read'],
    [6, 'src/lib/hosting/viewerToken.test.ts', 'test('],
    [8, 'src/app/rootRoutesDynamic.test.ts', 'now say force-dynamic'],
    [8, 'eslint-rules/hosting-boundaries.test.mjs', 'REFUSE revalidate or force-static on any other route'],
  ];
  for (const [boundary, file, name] of proofs) {
    const full = path.join(ROOT, file);
    assert.ok(existsSync(full), `boundary ${boundary}: ${file} is gone`);
    assert.ok(readFileSync(full, 'utf8').includes(name), `boundary ${boundary}: ${file} lost "${name}"`);
  }
});
