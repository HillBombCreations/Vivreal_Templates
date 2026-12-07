import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  NOINDEX,
  ROBOTS_HEADER,
  ROOT_ROUTE_SEGMENTS,
  SERVED_BY_HEADER,
  SPIKE_BUILD_HEADER,
  decideGate,
  isImageRoutePath,
  secretsEqual,
  siteRewritePath,
  withoutReporting,
  type EdgeCheck,
  type GateDecision,
} from './gate.ts';
import { createSpikeResolver } from './resolverCore.ts';
import { FRAME_ANCESTORS_DIRECTIVE, IMAGE_CONTENT_SECURITY_POLICY, IMAGE_ROUTE_SOURCES } from '../securityHeaders.ts';

// R-SPIKE-SERVER T4: the front gate. Each ALLOW sits beside its REFUSE on the same mechanism
// (P-allow-refuse): the edge secret, the internal prefixes, the 405 rule (design 3.2) and the
// noindex rule (design 3.3), both decided from the host.

const id = (suffix: string) => suffix.padStart(24, '0');
const SITE_A = id('a1');
const SITE_APEX = id('c1');
const GROUP_A = id('a2');
const GROUP_PARK = id('a3');
const GROUP_APEX = id('c2');
const SECRET = 'gateTestSecretNotReal0123456789';
const A = 'spike-a.example.test';
const PARK = 'spike-park.example.test';
const APEX = 'fixture-apex.example.test';
const BUILD = 'server-abc1234';

const everySwitch = { failReads: true, meterKeyOf: SITE_A };

function baseMap(over: { aEntry?: Record<string, unknown>; parkState?: 'parked' | 'active'; apexCsp?: Record<string, string> | null } = {}) {
  return {
    v: 1,
    hosts: {
      // No `test` key at all: the noindex REFUSE case of design 3.3.
      [A]: over.aEntry ?? { state: 'active', siteId: SITE_A, groupID: GROUP_A, canonicalHost: A, csp: null, parked: null },
      [PARK]:
        over.parkState === 'active'
          ? { state: 'active', siteId: SITE_A, groupID: GROUP_A, canonicalHost: PARK, csp: null, parked: null }
          : { state: 'parked', siteId: null, groupID: GROUP_PARK, canonicalHost: PARK, csp: null, parked: { businessName: 'Gate Bakery', accent: '#123456' } },
      // The apex entry carries every test switch: they must be ignored on a non-spike host.
      [APEX]: {
        state: 'active', siteId: SITE_APEX, groupID: GROUP_APEX, canonicalHost: APEX,
        csp: over.apexCsp === undefined ? { 'Content-Security-Policy': "frame-ancestors 'self'; report-uri https://reports.example.test/x; script-src 'self'; report-to grp" } : over.apexCsp,
        parked: null, test: everySwitch,
      },
    },
  };
}

function harness(opts: { map?: unknown; mapFails?: boolean; edge?: EdgeCheck } = {}) {
  const counts = { version: 0, resolve: 0, edge: 0 };
  const resolver = createSpikeResolver({
    readHostMap: async () => {
      if (opts.mapFails) throw new Error('map refused by the test');
      return opts.map ?? baseMap();
    },
    readCredentials: async () => ({
      [SITE_A]: { apiKey: 'gate-key-a', internalMeterKey: null, groupID: GROUP_A },
      [SITE_APEX]: { apiKey: 'gate-key-apex', internalMeterKey: null, groupID: GROUP_APEX },
    }),
    readSiteVersion: async () => {
      counts.version += 1;
      return '2026-12-01T10:00:00.000Z';
    },
    now: () => 1_000_000,
    log: () => {},
  });
  const deps = {
    checkEdgeSecret: async (presented: string | null): Promise<EdgeCheck> => {
      counts.edge += 1;
      if (opts.edge) return opts.edge;
      return presented && secretsEqual(presented, SECRET) ? 'ok' : 'mismatch';
    },
    isPublicFile: (p: string) => p === '/vrlogo.png',
    resolve: (host: string) => {
      counts.resolve += 1;
      return resolver.resolve(host);
    },
    isParked: (host: string) => resolver.isParked(host),
    buildLabel: BUILD,
  };
  const decide = (method: string, url: string, edge: string | null = SECRET): Promise<GateDecision> => {
    const u = new URL(url, 'http://origin.example.test');
    return decideGate({ method, pathname: u.pathname, search: u.search, edgeHeader: edge }, deps);
  };
  return { decide, counts };
}

const status = (d: GateDecision) => (d.kind === 'answer' ? d.status : d.kind);

// ---- 1 and 2: what is served with no check, and the edge secret before everything else ----

test('ALLOW: /_next/static/* and a bare file of public/ are served with no edge secret, carrying served-by', async () => {
  const { decide, counts } = harness();
  for (const url of ['/_next/static/chunks/app.js', '/vrlogo.png']) {
    const d = await decide('GET', url, null);
    assert.equal(d.kind, 'static', url);
    assert.equal(d.headers[SERVED_BY_HEADER], 'shared');
  }
  assert.equal(counts.edge, 0);
});

test('REFUSE: design 3.3 SS-5 set without the edge secret: every one 403 no-store, before any resolution', async () => {
  const { decide, counts } = harness();
  const set: Array<[string, string]> = [
    ['GET', '/'],
    ['GET', `/_h/${A}/`],
    ['GET', `/sr/${SITE_A}/1764583200000/`],
    ['GET', `/pk/${PARK}`],
    ['POST', '/api/subscribe'],
    ['POST', `/_h/${PARK}/api/subscribe`],
    ['GET', '/robots.txt'],
    ['GET', `/_h/${A}/robots.txt`],
    ['GET', '/icon'],
    ['GET', `/_h/${A}/icon`],
    ['GET', '/_next/image?url=%2Fvrlogo.png&w=64&q=75'],
    ['GET', `/_h/${A}/?vivreal_preview=x`],
    // A file of public/ under a host is that host's request, so it is checked.
    ['GET', `/_h/${A}/vrlogo.png`],
  ];
  for (const [method, url] of set) {
    for (const presented of [null, 'wrong-value', `${SECRET}x`]) {
      const d = await decide(method, url, presented);
      assert.equal(status(d), 403, `${method} ${url} with ${presented}`);
      assert.equal(d.headers['cache-control'], 'no-store');
    }
  }
  assert.equal(counts.resolve, 0);
  assert.equal(counts.version, 0);
});

test('REFUSE: a secret this server cannot read answers 503 no-store on every checked path (fail closed)', async () => {
  const { decide, counts } = harness({ edge: 'unavailable' });
  for (const url of ['/', `/_h/${A}/`, '/_next/image?url=%2Fvrlogo.png&w=64&q=75']) {
    const d = await decide('GET', url, SECRET);
    assert.equal(status(d), 503, url);
    assert.equal(d.headers['cache-control'], 'no-store');
  }
  assert.equal(counts.resolve, 0);
});

test('ALLOW: with the edge secret a spike host page reaches the site; the image optimiser path is served with no site', async () => {
  const { decide } = harness();
  const page = await decide('GET', `/_h/${A}/about`);
  assert.equal(page.kind, 'site');
  assert.equal(page.kind === 'site' && page.viewerPath, '/about');
  assert.equal((await decide('GET', `/_h/${A}`)).kind, 'site');
  assert.equal((await decide('GET', '/_next/image?url=%2Fvrlogo.png&w=64&q=75')).kind, 'hostless');
  assert.equal(status(await decide('POST', '/_next/image?url=x')), 405);
  assert.equal(status(await decide('GET', '/')), 404, 'no /_h/: this server answers hosts only through /_h/');
});

test('secretsEqual: equal only for the same value, whatever the lengths', () => {
  assert.equal(secretsEqual(SECRET, SECRET), true);
  assert.equal(secretsEqual(SECRET, `${SECRET}x`), false);
  assert.equal(secretsEqual('', SECRET), false);
});

// ---- 3: the internal prefixes ----

test('REFUSE: a viewer request to /sr/, /_h/ or /pk/ that the gate did not write itself answers 400, with the secret', async () => {
  const { decide, counts } = harness();
  for (const url of [`/sr/${SITE_A}/1`, '/sr', `/pk/${PARK}`, `/_h/${A}/sr/${SITE_A}/1`, `/_h/${A}/_h/${A}/`, `/_h/${A}/pk/${PARK}`, `/_h/${A}/pk`]) {
    const d = await decide('GET', url);
    assert.equal(status(d), 400, url);
    assert.equal(d.headers['cache-control'], 'no-store');
  }
  assert.equal(counts.resolve, 0);
});

test('ALLOW: a viewer path that only starts with the same letters is a page', async () => {
  const { decide } = harness();
  for (const viewer of ['/srx', '/pkg', '/_hx']) {
    const d = await decide('GET', `/_h/${A}${viewer}`);
    assert.equal(d.kind, 'site', viewer);
  }
});

// ---- 4: the 405 rule, decided from the host (design 3.2) ----

test('REFUSE: POST /api/contact and POST /api/subscribe on spike-a, with the secret, answer 405 with no version read (0 Client calls)', async () => {
  const { decide, counts } = harness();
  for (const viewer of ['/api/contact', '/api/subscribe', '/api/checkout', '/api/review']) {
    const d = await decide('POST', `/_h/${A}${viewer}`);
    assert.equal(status(d), 405, viewer);
    assert.equal(d.headers.allow, 'GET, HEAD');
    assert.equal(d.headers[ROBOTS_HEADER], NOINDEX);
  }
  for (const method of ['PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    assert.equal(status(await decide(method, `/_h/${A}/`)), 405, method);
  }
  assert.equal(counts.version, 0);
  assert.equal(counts.resolve, 0);
});

test('REFUSE: spike-park promoted to a site, its POST /api/subscribe answers 405 with no version read', async () => {
  const { decide, counts } = harness({ map: baseMap({ parkState: 'active' }) });
  assert.equal(status(await decide('POST', `/_h/${PARK}/api/subscribe`)), 405);
  assert.equal(counts.version, 0);
});

test('ALLOW: while spike-park is parked its POST /api/subscribe reaches the parked branch, with no version read', async () => {
  const { decide, counts } = harness();
  const d = await decide('POST', `/_h/${PARK}/api/subscribe`);
  assert.equal(d.kind, 'parked-subscribe');
  assert.equal(d.kind === 'parked-subscribe' && d.host, PARK);
  assert.equal(d.headers['cache-control'], 'no-store');
  assert.equal(counts.version, 0);
});

test('ALLOW: a non-spike host takes its own writes: POST /api/contact and /api/subscribe reach the site', async () => {
  const { decide } = harness();
  for (const viewer of ['/api/contact', '/api/subscribe']) {
    const d = await decide('POST', `/_h/${APEX}${viewer}`);
    assert.equal(d.kind, 'site', viewer);
  }
});

// ---- the noindex rule, decided from the host (design 3.3) ----

test('ALLOW: every spike-* answer carries X-Robots-Tag noindex and the build header: page, root route, holding page, unknown host, refusals', async () => {
  const { decide } = harness();
  const cases: Array<[string, string]> = [
    ['GET', `/_h/${A}/`],
    ['GET', `/_h/${A}/robots.txt`],
    ['GET', `/_h/${PARK}/`],
    ['GET', '/_h/spike-zz9.example.test/'],
    ['POST', `/_h/${A}/api/contact`],
    ['GET', `/_h/www.${A}/x`],
  ];
  for (const [method, url] of cases) {
    const d = await decide(method, url);
    assert.equal(d.headers[ROBOTS_HEADER], NOINDEX, url);
    assert.equal(d.headers[SPIKE_BUILD_HEADER], BUILD, url);
    assert.equal(d.headers[SERVED_BY_HEADER], 'shared', url);
  }
  // The same without the secret: a 403 to a spike host is noindex too.
  assert.equal((await decide('GET', `/_h/${A}/`, null)).headers[ROBOTS_HEADER], NOINDEX);
  assert.equal(status(await decide('GET', '/_h/spike-zz9.example.test/')), 404);
});

test('REFUSE (design 3.3): spike-a with no test flag in its entry is still noindex; the apex entry with every switch is not, and its switches are ignored', async () => {
  const { decide } = harness();
  const a = await decide('GET', `/_h/${A}/`);
  assert.equal(a.kind, 'site');
  assert.equal(a.headers[ROBOTS_HEADER], NOINDEX);
  const apex = await decide('GET', `/_h/${APEX}/`);
  assert.equal(apex.kind, 'site');
  assert.equal(apex.headers[ROBOTS_HEADER], undefined);
  assert.equal(apex.headers[SPIKE_BUILD_HEADER], undefined);
  assert.equal(apex.headers[SERVED_BY_HEADER], 'shared');
  assert.deepEqual(apex.kind === 'site' && apex.site.test, { failReads: false, meterKeyOf: null });
  // The same map entry flags cannot turn noindex off on a spike host either.
  const flagged = harness({ map: baseMap({ aEntry: { state: 'active', siteId: SITE_A, groupID: GROUP_A, canonicalHost: A, csp: null, parked: null, test: everySwitch } }) });
  assert.equal((await flagged.decide('GET', `/_h/${A}/`)).headers[ROBOTS_HEADER], NOINDEX);
});

// ---- the resolution's answers ----

test('parked host (R-PARK 3.3): GET / is the holding page; any other path is 404 noindex before any site route; www is 301', async () => {
  const { decide, counts } = harness();
  const page = await decide('GET', `/_h/${PARK}/`);
  assert.equal(page.kind, 'parked-page');
  assert.equal(page.kind === 'parked-page' && page.host, PARK);
  assert.equal(page.headers[ROBOTS_HEADER], NOINDEX);
  assert.equal((await decide('HEAD', `/_h/${PARK}/`)).kind, 'parked-page');
  for (const viewer of ['/menu', '/icon', '/sitemap.xml', '/api/contact', '/api/checkout', '/robots.txt']) {
    const d = await decide('GET', `/_h/${PARK}${viewer}`);
    assert.equal(status(d), 404, viewer);
    assert.equal(d.headers[ROBOTS_HEADER], NOINDEX);
  }
  const www = await decide('GET', `/_h/www.${PARK}/`);
  assert.equal(status(www), 301);
  assert.equal(www.headers.location, `https://${PARK}/`);
  assert.equal(counts.version, 0, 'a parked host makes no Client read');
});

test('a www or non-canonical host answers 301 to https://<canonical><path>, the router cache key dropped', async () => {
  const { decide } = harness();
  const d = await decide('GET', `/_h/www.${A}/about?x=1&_rsc=abc`);
  assert.equal(status(d), 301);
  assert.equal(d.headers.location, `https://${A}/about?x=1`);
});

test('unknown host 404 with noindex; an unreadable map 503 no-store', async () => {
  assert.equal(status(await harness().decide('GET', '/_h/unknown.example.test/')), 404);
  assert.equal((await harness().decide('GET', '/_h/unknown.example.test/')).headers[ROBOTS_HEADER], NOINDEX);
  assert.equal(status(await harness().decide('GET', '/_h/not a host/')), 404);
  const down = await harness({ mapFails: true }).decide('GET', `/_h/${A}/`);
  assert.equal(status(down), 503);
  assert.equal(down.headers['cache-control'], 'no-store');
});

test('a trailing slash answers 308 to the viewer path, relative (never naming /_h/); the home path is not redirected', async () => {
  const { decide } = harness();
  const d = await decide('GET', `/_h/${A}/about/?x=1`);
  assert.equal(status(d), 308);
  assert.equal(d.headers.location, '/about?x=1');
  const home = await decide('GET', `/_h/${A}/`);
  assert.equal(home.kind === 'site' && home.viewerPath, '/');
});

test('CSP (B7): the apex entry headers are set with report-uri and report-to dropped; a spike host never takes an entry csp', async () => {
  const apex = await harness().decide('GET', `/_h/${APEX}/`);
  assert.equal(apex.headers['content-security-policy'], "frame-ancestors 'self'; script-src 'self'");
  const noCsp = await harness({ map: baseMap({ apexCsp: null }) }).decide('GET', `/_h/${APEX}/`);
  assert.equal(noCsp.headers['content-security-policy'], undefined);
  const spikeWithCsp = harness({
    map: baseMap({ aEntry: { state: 'active', siteId: SITE_A, groupID: GROUP_A, canonicalHost: A, csp: { 'Content-Security-Policy': "script-src 'none'" }, parked: null } }),
  });
  assert.equal((await spikeWithCsp.decide('GET', `/_h/${A}/`)).headers['content-security-policy'], undefined);
  assert.equal(withoutReporting("default-src 'self'; Report-URI /x;report-to y"), "default-src 'self'");
});

test('ALLOW: a picture route keeps its sandbox policy on every host (over the entry csp); REFUSE: a page never takes it', async () => {
  const sandbox = `${IMAGE_CONTENT_SECURITY_POLICY}; ${FRAME_ANCESTORS_DIRECTIVE}`;
  for (const host of [A, APEX]) {
    for (const viewer of ['/brand/logo', '/img/menu/item1', '/og/home', '/og']) {
      const d = await harness().decide('GET', `/_h/${host}${viewer}`);
      assert.equal(d.kind, 'site', `${host}${viewer}`);
      assert.equal(d.headers['content-security-policy'], sandbox, `${host}${viewer}`);
    }
    for (const viewer of ['/', '/brand', '/brand/logos', '/imgs/x', '/ogx']) {
      assert.notEqual((await harness().decide('GET', `/_h/${host}${viewer}`)).headers['content-security-policy'], sandbox, `${host}${viewer}`);
    }
  }
  // Parity: every next.config picture source is one the gate matches.
  for (const source of IMAGE_ROUTE_SOURCES) assert.equal(isImageRoutePath(source.replace('/:path*', '/x')), true, source);
});

// ---- where a site host's request is served from ----

test('siteRewritePath: a page under /sr/<site>/<version>, a root route and a public file at their own path', () => {
  const site = { siteId: SITE_A, version: '1764583200000' };
  const pub = (p: string) => p === '/vrlogo.png';
  assert.equal(siteRewritePath(site, '/', pub), `/sr/${SITE_A}/1764583200000`);
  assert.equal(siteRewritePath(site, '/about', pub), `/sr/${SITE_A}/1764583200000/about`);
  assert.equal(siteRewritePath(site, '/blog/first-post', pub), `/sr/${SITE_A}/1764583200000/blog/first-post`);
  for (const root of ['/robots.txt', '/icon', '/apple-icon', '/api/contact', '/.well-known/llms.txt', '/og/home', '/sitemaps/pages.xml', '/vrlogo.png', `/${'ab'.repeat(16)}.txt`]) {
    assert.equal(siteRewritePath(site, root, pub), root, root);
  }
  // A page whose slug only looks like a root segment is still a page.
  assert.equal(siteRewritePath(site, '/icons', pub), `/sr/${SITE_A}/1764583200000/icons`);
});

test('ROOT_ROUTE_SEGMENTS is exactly the app root (outside /sr and /pk): a new root route cannot be left out', () => {
  const app = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'app');
  const special = new Set(['error.tsx', 'global-error.tsx', 'not-found.tsx', 'sr', 'pk']);
  const fromApp = fs
    .readdirSync(app)
    .filter((name) => !special.has(name) && !name.endsWith('.test.ts'))
    .map((name) => (name === 'robots.tsx' ? 'robots.txt' : name.replace(/\.tsx$/, '')));
  // `_next` is Next's own (the image optimiser and assets), not an app directory.
  assert.deepEqual([...ROOT_ROUTE_SEGMENTS].filter((s) => s !== '_next').sort(), fromApp.sort());
});
