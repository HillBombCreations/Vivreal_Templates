// Release E hosting (design 6.3, 6.6 boundaries 1 to 3; plan 7.2; delta 5 TPL-ORIGIN-AUTH, TPL-MW-RUNTIME):
// the shared server's front gate and the front-door builds' fixed gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  decideFixedGate,
  decideGate,
  EDGE_HEADER,
  isInternalPath,
  ROOT_ROUTE_SEGMENTS,
  RENDER_AGAIN_KEY,
  siteRewritePath,
  type EdgeCheck,
  type GateDecision,
  type GateRequest,
  UNKNOWN_HOST_EVENT,
} from './gate.ts';
import type { Resolution } from './resolverCore.ts';
import { EDGE_HEADER as FLEET_DIFF_EDGE_HEADER } from '../../../scripts/fleet-diff.mjs';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SITE = 'a01'.padStart(24, '0');
const SECRET = 'edge-secret-made-up-for-tests-only';

const siteResolution = (host: string): Resolution => ({
  kind: 'site',
  host,
  canonicalHost: host,
  siteId: SITE,
  groupID: 'a0a'.padStart(24, '0'),
  version: '1764583200000',
  lifecycle: 'live',
  scriptPolicy: 'enforce',
  paused: false,
});

function gate(table: Record<string, Resolution> = {}, edge: 'ok-if-match' | 'unavailable' = 'ok-if-match') {
  const resolved: string[] = [];
  const logged: string[] = [];
  const deps = {
    checkEdgeSecret: async (presented: string | null): Promise<EdgeCheck> =>
      edge === 'unavailable' ? 'unavailable' : presented === SECRET ? 'ok' : 'mismatch',
    isPublicFile: (p: string) => p === '/robots-static.txt',
    resolve: async (host: string): Promise<Resolution> => {
      resolved.push(host);
      return table[host] ?? { kind: 'unknown', host };
    },
    log: (line: string) => {
      logged.push(line);
    },
  };
  const run = (req: Partial<GateRequest> & { pathname: string }): Promise<GateDecision> =>
    decideGate({ method: 'GET', search: '', edgeHeader: SECRET, ...req }, deps);
  return { run, resolved, logged };
}

const status = (d: GateDecision) => (d.kind === 'answer' ? d.status : d.kind);

/**
 * EDGE-HEADER-NAME-PIN. The edge that sends this header is built in Vivreal_EventHandler (`infra/vivreal-sites-edge.yaml`,
 * the shared origin's `OriginCustomHeaders`, pinned there by `test/unit/sites-edge-stack.test.js`). Neither repo can read
 * the other in its tests, so each holds the same written name. A new name ships on both sides or closes every site.
 */
test('EDGE-HEADER-NAME-PIN: the gate and the fleet diff read the header by the name the edge sends', () => {
  const sentByTheEdge = 'x-vivreal-edge';
  assert.equal(EDGE_HEADER, sentByTheEdge, 'src/lib/hosting/gate.ts');
  assert.equal(FLEET_DIFF_EDGE_HEADER, sentByTheEdge, 'scripts/fleet-diff.mjs');
});

test('TPL-ORIGIN-AUTH REFUSE: without the edge secret a page, an image and a post answer 403 no-store, with 0 resolutions', async () => {
  const g = gate({ 'bakery-a.example.test': siteResolution('bakery-a.example.test') });
  const requests: Array<Partial<GateRequest> & { pathname: string }> = [
    { pathname: '/_h/bakery-a.example.test/' },
    { pathname: '/_h/bakery-a.example.test/img/hero.jpg' },
    { pathname: '/_next/image', search: '?url=%2Fimg%2Fhero.jpg&w=640&q=75' },
    { pathname: '/_h/bakery-a.example.test/api/contact', method: 'POST' },
  ];
  for (const presented of [null, '', 'wrong-secret', `${SECRET} `]) {
    for (const req of requests) {
      const d = await g.run({ ...req, edgeHeader: presented });
      assert.equal(status(d), 403, `${req.method ?? 'GET'} ${req.pathname} with ${JSON.stringify(presented)}`);
      assert.ok(d.kind === 'answer' && d.headers['cache-control'] === 'no-store');
    }
  }
  assert.deepEqual(g.resolved, []);
});

test('TPL-ORIGIN-AUTH ALLOW: through the edge a form post is served (no body hash asked), and a page too', async () => {
  const g = gate({ 'bakery-a.example.test': siteResolution('bakery-a.example.test') });
  const post = await g.run({ pathname: '/_h/bakery-a.example.test/api/contact', method: 'POST' });
  assert.equal(post.kind, 'site');
  const page = await g.run({ pathname: '/_h/bakery-a.example.test/about' });
  assert.ok(page.kind === 'site');
  assert.equal(page.viewerPath, '/about');
  assert.equal(page.headers['x-vivreal-served-by'], 'shared');
});

test('REFUSE: an unreadable edge secret fails closed (503 no-store); static build files pass unchecked', async () => {
  const g = gate({}, 'unavailable');
  assert.equal(status(await g.run({ pathname: '/_h/bakery-a.example.test/' })), 503);
  assert.equal((await g.run({ pathname: '/_next/static/chunks/a.js', edgeHeader: null })).kind, 'static');
  assert.equal((await g.run({ pathname: '/robots-static.txt', edgeHeader: null })).kind, 'static');
  // Under a host, a public file is that host's request, checked like any other.
  assert.equal(status(await gate().run({ pathname: '/_h/bakery-a.example.test/robots-static.txt', edgeHeader: null })), 403);
});

test('REFUSE: a viewer path under /_h/, /sr/ or /pk/ is 400; look-alikes are not internal', async () => {
  const g = gate({ 'bakery-a.example.test': siteResolution('bakery-a.example.test') });
  for (const p of ['/sr/x/1/', '/pk/host', '/_h/other.example.test/']) {
    assert.equal(status(await g.run({ pathname: `/_h/bakery-a.example.test${p}` })), 400);
    // Bare (no host prefix), /sr/ and /pk/ are never a viewer's to ask for.
    if (!p.startsWith('/_h/')) assert.equal(status(await g.run({ pathname: p })), 400);
  }
  for (const p of ['/srx', '/pkg', '/_hx', '/a/sr/b']) assert.equal(isInternalPath(p), false, p);
});

test('boundary 1: unknown 404 noindex, unavailable 503, a redirect 301 to the canonical address, never the site', async () => {
  const g = gate({
    'down.example.test': { kind: 'unavailable', host: 'down.example.test', reason: 'resolver-unreadable' },
    'old.example.test': { kind: 'redirect', host: 'old.example.test', location: 'https://bakery-a.example.test' },
    'aliased.example.test': { kind: 'redirect', host: 'aliased.example.test', location: 'https://bakery-a.example.test/shop' },
  });
  const unknown = await g.run({ pathname: '/_h/nobody.example.test/' });
  assert.ok(unknown.kind === 'answer' && unknown.status === 404 && unknown.headers['x-robots-tag'] === 'noindex, nofollow');
  assert.equal(status(await g.run({ pathname: '/_h/down.example.test/' })), 503);
  const moved = await g.run({ pathname: '/_h/old.example.test/menu', search: '?a=1&_rsc=x' });
  assert.ok(moved.kind === 'answer' && moved.status === 301);
  assert.equal(moved.headers.location, 'https://bakery-a.example.test/menu?a=1');
  const home = await g.run({ pathname: '/_h/old.example.test/' });
  assert.ok(home.kind === 'answer' && home.headers.location === 'https://bakery-a.example.test/');
  const authored = await g.run({ pathname: '/_h/aliased.example.test/' });
  assert.ok(authored.kind === 'answer' && authored.headers.location === 'https://bakery-a.example.test/shop');
});

test('parked (R-PARK 3.3): the holding page at /, the signup post, 404 noindex for every other path', async () => {
  const parked: Resolution = { kind: 'parked', host: 'p.example.test', canonicalHost: 'p.example.test', groupID: 'b0b'.padStart(24, '0'), businessName: 'Example', accent: null };
  const g = gate({ 'p.example.test': parked });
  assert.equal((await g.run({ pathname: '/_h/p.example.test/' })).kind, 'parked-page');
  assert.equal((await g.run({ pathname: '/_h/p.example.test/api/subscribe', method: 'POST' })).kind, 'parked-subscribe');
  for (const req of [{ pathname: '/_h/p.example.test/about' }, { pathname: '/_h/p.example.test/api/contact', method: 'POST' }]) {
    const d = await g.run(req);
    assert.ok(d.kind === 'answer' && d.status === 404 && d.headers['x-robots-tag'] === 'noindex, nofollow');
  }
});

test('TPL-3 (W1-D-B5): a parked host reads /icon and /apple-icon as the static mark; nothing else moves', async () => {
  const parked: Resolution = { kind: 'parked', host: 'p.example.test', canonicalHost: 'p.example.test', groupID: 'b0b'.padStart(24, '0'), businessName: 'Example', accent: null };
  const g = gate({ 'p.example.test': parked, 'bakery-a.example.test': siteResolution('bakery-a.example.test') });
  for (const [pathname, method] of [['/icon', 'GET'], ['/apple-icon', 'GET'], ['/icon', 'HEAD']]) {
    const d = await g.run({ pathname: `/_h/p.example.test${pathname}`, method });
    assert.ok(d.kind === 'parked-icon' && d.headers['x-robots-tag'] === 'noindex, nofollow', `${method} ${pathname}`);
  }
  for (const [pathname, method] of [['/icon', 'POST'], ['/favicon.ico', 'GET'], ['/icon/', 'GET'], ['/icons', 'GET']]) {
    const d = await g.run({ pathname: `/_h/p.example.test${pathname}`, method });
    assert.ok(d.kind === 'answer' && d.status === 404, `REFUSE: ${method} ${pathname} is the parked 404`);
  }
  const site = await g.run({ pathname: '/_h/bakery-a.example.test/icon' });
  assert.equal(site.kind, 'site', "REFUSE: a site host's /icon is the site's own");
});

test('a site answer: the picture routes keep their sandbox on the viewer path, pages do not; a trailing slash 308s relative', async () => {
  const g = gate({ 'bakery-a.example.test': siteResolution('bakery-a.example.test') });
  for (const p of ['/img/a.jpg', '/brand/logo', '/og/home']) {
    const d = await g.run({ pathname: `/_h/bakery-a.example.test${p}` });
    assert.ok(d.kind === 'site' && /sandbox/.test(d.headers['content-security-policy'] ?? ''), p);
  }
  for (const p of ['/', '/brand', '/imgs/x', '/ogx']) {
    const d = await g.run({ pathname: `/_h/bakery-a.example.test${p}` });
    assert.ok(d.kind === 'site' && d.headers['content-security-policy'] === undefined, p);
  }
  const slash = await g.run({ pathname: '/_h/bakery-a.example.test/about/', search: '?x=1' });
  assert.ok(slash.kind === 'answer' && slash.status === 308 && slash.headers.location === '/about?x=1');
});

test('the rewrite: a page under /sr/<site>/<version>, a root route at its own path; the root segments match the app directory', () => {
  const site = { siteId: SITE, version: '5' };
  const isPublic = () => false;
  assert.equal(siteRewritePath(site, '/', isPublic, ''), `/sr/${SITE}/5`);
  assert.equal(siteRewritePath(site, '/menu/item', isPublic, ''), `/sr/${SITE}/5/menu/item`);
  assert.equal(siteRewritePath(site, '/robots.txt', isPublic, ''), '/robots.txt');
  assert.equal(siteRewritePath(site, '/api/contact', isPublic, ''), '/api/contact');
  const appRoots = readdirSync(path.join(SRC, 'app'), { withFileTypes: true })
    .map((e) => (e.isDirectory() ? e.name : e.name.replace(/\.(tsx|ts)$/, '')))
    .filter((n) => !['sr', 'pk', 'layout', 'not-found', 'error', 'global-error', 'globals.css'].includes(n) && !n.endsWith('.test'))
    .map((n) => ({ robots: 'robots.txt', sitemap: 'sitemap.xml', 'favicon.ico': 'favicon.ico' })[n] ?? n);
  for (const name of appRoots) assert.ok(ROOT_ROUTE_SEGMENTS.has(name), `root route ${name} is in ROOT_ROUTE_SEGMENTS`);
});

test('fixed mode ALLOW: the front-door build serves its one site and reads no host from the path', async () => {
  let reads = 0;
  const fixed = { fixedSite: async () => ((reads += 1), { siteId: SITE, version: '7', host: 'fixed.site.invalid' }) };
  const d = await decideFixedGate({ method: 'GET', pathname: '/about', search: '', edgeHeader: null }, fixed);
  assert.ok(d.kind === 'site' && d.site.siteId === SITE && d.viewerPath === '/about' && d.resolution === null);
  assert.equal(reads, 1);
  // The middleware's fixed branch never reaches the resolver or the edge secret.
  const mw = readFileSync(path.join(SRC, 'middleware.ts'), 'utf8');
  assert.match(mw, /currentSiteMode\(\) === 'fixed'\s*\?\s*await decideFixedGate\(gateRequest, \{ fixedSite: readFixedServedSite \}\)/);
});

test('fixed mode REFUSE: a /_h/ or /sr/ (or /pk/) path answers 404 and never another site', async () => {
  const fixed = { fixedSite: async () => ({ siteId: SITE, version: '7', host: 'fixed.site.invalid' }) };
  for (const p of ['/_h/other.example.test/', `/sr/${'b01'.repeat(8)}/1/`, '/pk/other.example.test', '/sr', '/_h']) {
    const d = await decideFixedGate({ method: 'GET', pathname: p, search: '', edgeHeader: null }, fixed);
    assert.ok(d.kind === 'answer' && d.status === 404, p);
  }
});

test('TPL-MW-RUNTIME: the middleware runs on nodejs (the render realm); edge fails this', () => {
  const mw = readFileSync(path.join(SRC, 'middleware.ts'), 'utf8');
  const m = mw.match(/export const config = \{ runtime: '([a-z]+)' \}/);
  assert.ok(m, 'the middleware declares its runtime');
  assert.equal(m[1], 'nodejs');
});

test('TPL-F794 ALLOW: a [slug] or [slug]/[itemId] page that carries a query renders under its per-request twin', () => {
  const site = { siteId: SITE, version: '5' };
  const isPublic = () => false;
  assert.equal(siteRewritePath(site, '/search', isPublic, '?q=bread'), `/sr/${SITE}/5/~q/search`);
  assert.equal(siteRewritePath(site, '/shop', isPublic, '?sort=price&_rsc=1a2b'), `/sr/${SITE}/5/~q/shop`);
  assert.equal(siteRewritePath(site, '/help/search', isPublic, '?q=bread'), `/sr/${SITE}/5/~q/help/search`);
});

test('TPL-F794 REFUSE: no query (or only the router key), the home page, a named page, a deeper path and a root route keep their own path', () => {
  const site = { siteId: SITE, version: '5' };
  const isPublic = () => false;
  assert.equal(siteRewritePath(site, '/search', isPublic, ''), `/sr/${SITE}/5/search`);
  assert.equal(siteRewritePath(site, '/search', isPublic, '?'), `/sr/${SITE}/5/search`);
  assert.equal(siteRewritePath(site, '/search', isPublic, '?_rsc=1a2b'), `/sr/${SITE}/5/search`);
  assert.equal(siteRewritePath(site, '/', isPublic, '?q=bread'), `/sr/${SITE}/5`);
  assert.equal(siteRewritePath(site, '/book', isPublic, '?service=cut'), `/sr/${SITE}/5/book`);
  assert.equal(siteRewritePath(site, '/booking/manage', isPublic, '?token=t'), `/sr/${SITE}/5/booking/manage`);
  assert.equal(siteRewritePath(site, '/a/b/c', isPublic, '?q=bread'), `/sr/${SITE}/5/a/b/c`);
  assert.equal(siteRewritePath(site, '/robots.txt', isPublic, '?q=bread'), '/robots.txt');
});

test('TPL-ISR-LIST-500 ALLOW: the second render of a page whose list failed takes the per-request twin, the home page too', () => {
  const site = { siteId: SITE, version: '5' };
  const isPublic = () => false;
  assert.equal(siteRewritePath(site, '/', isPublic, `?${RENDER_AGAIN_KEY}=1`), `/sr/${SITE}/5/~q`);
  assert.equal(siteRewritePath(site, '/shop', isPublic, `?${RENDER_AGAIN_KEY}=1`), `/sr/${SITE}/5/~q/shop`);
  assert.equal(siteRewritePath(site, '/shop', isPublic, `?utm_source=x&${RENDER_AGAIN_KEY}=1`), `/sr/${SITE}/5/~q/shop`);
  // REFUSE, the same rule: no other key takes the home page off its stored copy.
  for (const search of ['', '?', '?q=bread', '?again=1', '?utm_source=vr-again']) {
    assert.equal(siteRewritePath(site, '/', isPublic, search), `/sr/${SITE}/5`, search);
  }
});

test('F-TPL-7 REFUSE: a request carrying only ad and social tracking tags never reaches the per-request twin; it keeps the cached ISR path', () => {
  const site = { siteId: SITE, version: '5' };
  const isPublic = () => false;
  for (const search of [
    '?utm_source=ig',
    '?utm_source=ig&utm_medium=social&utm_campaign=spring&utm_term=bread&utm_content=reel',
    '?UTM_Source=ig',
    '?gclid=x1&gbraid=x2&wbraid=x3&dclid=x4&gclsrc=aw.ds',
    '?fbclid=x&msclkid=y&mc_cid=z&mc_eid=w&ref=friend',
    '?igshid=a&igsh=b&ttclid=c&twclid=d&li_fat_id=e&yclid=f&srsltid=g&_gl=h',
    '?utm_source=ig&_rsc=1a2b',
  ]) {
    assert.equal(siteRewritePath(site, '/about', isPublic, search), `/sr/${SITE}/5/about`, search);
    assert.equal(siteRewritePath(site, '/menu/soup', isPublic, search), `/sr/${SITE}/5/menu/soup`, search);
  }
});

test('F-TPL-7 ALLOW: a key a page reads (search, sort, view, a facet, the lookup key, an authored lookup key) still renders per request, tracking tags beside it or not', () => {
  const site = { siteId: SITE, version: '5' };
  const isPublic = () => false;
  for (const search of [
    '?q=bread', '?search=rye', '?sort=price', '?view=month', '?f_size=large', '?find=bread',
    '?utm_source=ig&q=bread', '?f_size=large&gclid=x', '?fbclid=y&sort=price',
    '?utmsource=ig', '?referrer=x',
  ]) {
    assert.equal(siteRewritePath(site, '/shop', isPublic, search), `/sr/${SITE}/5/~q/shop`, search);
  }
});

test('alarm row 3 ALLOW: an unknown host writes one site.host.unknown line, naming no host', async () => {
  const g = gate();
  const d = await g.run({ pathname: '/_h/made-up.example.test/' });
  assert.ok(d.kind === 'answer' && d.status === 404);
  assert.deepEqual(g.logged, [JSON.stringify({ event: UNKNOWN_HOST_EVENT })]);
  assert.equal(UNKNOWN_HOST_EVENT, 'site.host.unknown');
  assert.ok(!g.logged[0].includes('made-up'));
});

test('alarm row 3 REFUSE: a known site, a parked host, a redirect and an unavailable host write no unknown-host line', async () => {
  const g = gate({
    'site.example.test': siteResolution('site.example.test'),
    'parked.example.test': { kind: 'parked', host: 'parked.example.test', canonicalHost: 'parked.example.test', groupID: 'b0b'.padStart(24, '0'), businessName: 'Example', accent: null },
    'old.example.test': { kind: 'redirect', host: 'old.example.test', location: 'https://site.example.test' },
    'down.example.test': { kind: 'unavailable', host: 'down.example.test', reason: 'resolver-unreadable' },
  });
  for (const h of ['site', 'parked', 'old', 'down']) await g.run({ pathname: `/_h/${h}.example.test/` });
  assert.deepEqual(g.logged, []);
});
