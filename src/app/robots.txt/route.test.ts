// TPL-COST-1: `/robots.txt` keeps a five minute edge lifetime, so the two uptime checks stop reaching
// the server about 9,000 times a day. The REAL route (only the site data read is a stand-in, see
// ./testSupport/routeLoader.mjs), the real policy, the real writer.
//
// The three bodies are what the old `src/app/robots.tsx` answered through Next's own robots wrapper,
// captured at 9a64241c9 before that file was deleted; `sha` is the digest of those captured bytes, so
// the text below cannot be retyped to match a changed answer. The vivreal.io capture was also byte for
// byte what https://vivreal.io/robots.txt answered that day.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { createRequire, register } from 'node:module';
import type { MetadataRoute } from 'next';
import { FALLBACK_SITE_DATA } from '../../lib/api/siteData/fallback.ts';
import { markFloorValue } from '../../lib/api/floor/floorValue.ts';
import { decideGate, type GateDecision } from '../../lib/hosting/gate.ts';
import type { Resolution } from '../../lib/hosting/resolverCore.ts';
import { buildRobotsPolicy } from '../../lib/seo/robotsPolicy.ts';

register(new URL('./testSupport/routeLoader.mjs', import.meta.url).href);

const { resolveRobots } = createRequire(import.meta.url)('next/dist/build/webpack/loaders/metadata/resolve-route-data.js') as { resolveRobots: (data: MetadataRoute.Robots) => string }; // Next's CJS writer, typed by hand

type Route = { GET?: () => Promise<Response>; dynamic?: string };
type Site = Record<string, unknown>;

/** The route as a build with `VIVREAL_SITE_PATH_SITES` inlined as `pathSites`; empty where the tree has no such route. */
async function routeBuiltWith(build: string, pathSites: string): Promise<Route> {
  const prior = process.env.VIVREAL_SITE_PATH_SITES;
  process.env.VIVREAL_SITE_PATH_SITES = pathSites;
  try {
    return (await import(`./route.ts?build=${build}`)) as Route; // fields checked by the assertions
  } catch (error) {
    if ((error as { code?: string }).code === 'ERR_MODULE_NOT_FOUND') return {};
    throw error;
  } finally {
    if (prior === undefined) delete process.env.VIVREAL_SITE_PATH_SITES;
    else process.env.VIVREAL_SITE_PATH_SITES = prior;
  }
}

const customer = await routeBuiltWith('customer', '');
const marketing = await routeBuiltWith('marketing', '/help');

const currentSite = new AsyncLocalStorage<Site>();
(globalThis as unknown as { __robotsSiteData: () => Promise<Site> }).__robotsSiteData = async () => {
  const site = currentSite.getStore();
  await new Promise((resolve) => setImmediate(resolve)); // a read always yields, so two requests interleave
  assert.ok(site, 'the route read the site outside its request');
  return site;
};

async function answer(route: Route, site: Site): Promise<Response> {
  assert.equal(typeof route.GET, 'function', 'src/app/robots.txt/route.ts answers GET');
  return currentSite.run(site, route.GET as () => Promise<Response>); // asserted a function above
}

const EDGE = 'public, max-age=0, s-maxage=300, stale-if-error=0';
const UNSTORED = 'public, max-age=0, must-revalidate'; // what Next's robots wrapper sent for every site
const LIVE = { lifecycleState: 'live', domainInformation: { live_url: 'https://shop.example.com' } };
const VIVREAL = { lifecycleState: 'live', canonicalUrl: 'https://vivreal.io' };
const DEMO = { lifecycleState: 'demo', canonicalUrl: 'https://prospect.example.com', domainInformation: { live_url: 'https://demo.example.com' } };

const RULES = [
  'User-Agent: *', 'Allow: /', 'Disallow: /private/', 'Disallow: /mcp', 'Disallow: /.well-known/mcp.json', 'Disallow: /.well-known/llms.txt', '',
  'User-Agent: ChatGPT-User', 'Allow: /', '', 'User-Agent: OAI-SearchBot', 'Allow: /', '', 'User-Agent: PerplexityBot', 'Allow: /', '',
  'User-Agent: Claude-User', 'Allow: /', '', 'User-Agent: Claude-Web', 'Allow: /', '',
  'User-Agent: GPTBot', 'Disallow: /', '', 'User-Agent: ClaudeBot', 'Disallow: /', '', 'User-Agent: anthropic-ai', 'Disallow: /', '',
  'User-Agent: CCBot', 'Disallow: /', '', 'User-Agent: Applebot-Extended', 'Disallow: /', '', 'User-Agent: meta-externalagent', 'Disallow: /', '',
];

const CASES: Array<{ name: string; route: Route; site: Site; body: string; sha: string }> = [
  {
    name: 'a live site', route: customer, site: LIVE,
    body: [...RULES, 'Sitemap: https://shop.example.com/sitemap.xml', ''].join('\n'),
    sha: 'ed985c68dae712ab1b3d3cc90f66510aba469d3c34c6c21a3055dd9e0e0e0cc6',
  },
  {
    name: 'vivreal.io, with its /help sitemap line', route: marketing, site: VIVREAL,
    body: [...RULES, 'Sitemap: https://vivreal.io/sitemap.xml', 'Sitemap: https://vivreal.io/help/sitemap.xml', ''].join('\n'),
    sha: 'a414267026d57369ea7ad0a730a6ce96518634b1c2c32c15ae56200321e32039',
  },
  {
    name: 'a demo', route: customer, site: DEMO,
    body: 'User-Agent: *\nAllow: /\n\n',
    sha: 'deb2d519e27823e1176f59665d329b01cbcf000143420e19a45081e7c0accfb9',
  },
];

for (const { name, route, site, body, sha } of CASES) {
  test(`ALLOW: ${name} answers the old route's bytes, held at the edge for five minutes`, async () => {
    const response = await answer(route, site);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.toString('utf8'), body);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha, 'the bytes captured at the base');
    assert.equal(response.status, 200);
    assert.deepEqual([...response.headers], [['cache-control', EDGE], ['content-type', 'text/plain']], 'the old headers, apart from the lifetime');
  });
}

test('ALLOW: the text is what Next writes for the same policy, for every origin shape', async () => {
  for (const site of [LIVE, VIVREAL, DEMO, { lifecycleState: 'live' }, { lifecycleState: 'live', domainName: 'legacy.example' }]) {
    const expected = resolveRobots(buildRobotsPolicy(site as Parameters<typeof buildRobotsPolicy>[0])); // partial site data, as the policy reads it
    assert.equal(await (await answer(customer, site)).text(), expected, JSON.stringify(site));
  }
});

test('ALLOW: the route renders per request, so the server itself stores no answer', () => {
  assert.equal(customer.dynamic, 'force-dynamic');
});

test('REFUSE: a degraded read answers no 200 and nothing an edge may store: the handler throws, a 5xx', async () => {
  await assert.rejects(answer(customer, FALLBACK_SITE_DATA as unknown as Site), { name: 'DegradedUpstreamError' }); // the real constant, as a plain record
});

test('REFUSE: a kept copy (the live read failed) answers as before, with no edge lifetime', async () => {
  for (const site of [LIVE, DEMO]) {
    const response = await answer(customer, markFloorValue({ ...site }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), UNSTORED);
    assert.equal(await response.text(), await (await answer(customer, site)).text(), 'the same text as the live read');
  }
});

// Two hosts. The edge's cache key holds `/_h/<host>/robots.txt` (the router function in EventHandler's
// infra/vivreal-sites-edge.yaml), so what this repository must hold is: the host in that address alone
// picks the site, and nothing between two requests is shared. The real gate decides; the route answers
// for the site it names.
const HOSTS = ['bakery-a.example.test', 'florist-b.example.test'];
const siteOf = (host: string): Site => ({ lifecycleState: 'live', domainInformation: { live_url: `https://${host}` } });

const gateAt = (pathname: string): Promise<GateDecision> =>
  decideGate(
    { method: 'GET', search: '', edgeHeader: 'invented', pathname },
    {
      checkEdgeSecret: async () => 'ok',
      isPublicFile: () => false,
      log: () => {},
      resolve: async (host): Promise<Resolution> =>
        HOSTS.includes(host)
          ? { kind: 'site', host, canonicalHost: host, siteId: host, groupID: 'g', version: '1', lifecycle: 'live', scriptPolicy: 'enforce', paused: false }
          : { kind: 'unknown', host },
    },
  );

test('REFUSE: two hosts never share one robots answer, asked at the same moment', async () => {
  const ask = async (host: string) => {
    const decision = await gateAt(`/_h/${host}/robots.txt`);
    assert.ok(decision.kind === 'site', host);
    assert.equal(decision.viewerPath, '/robots.txt', 'control: both hosts ask for the same path');
    return (await answer(customer, siteOf(decision.site.siteId))).text();
  };
  const [a, b, again] = await Promise.all([ask(HOSTS[0]), ask(HOSTS[1]), ask(HOSTS[0])]);
  assert.match(a, /^Sitemap: https:\/\/bakery-a\.example\.test\/sitemap\.xml$/m);
  assert.match(b, /^Sitemap: https:\/\/florist-b\.example\.test\/sitemap\.xml$/m);
  assert.doesNotMatch(a, /florist-b/);
  assert.doesNotMatch(b, /bakery-a/);
  assert.equal(again, a);
});

test("CONTROL: an address that names no host, or an unknown one, gets the gate's own answer and no edge lifetime", async () => {
  for (const pathname of ['/robots.txt', '/_h/nobody.example.test/robots.txt']) {
    const decision = await gateAt(pathname);
    assert.ok(decision.kind === 'answer' && decision.status >= 400, pathname);
    assert.equal(decision.headers['cache-control'], 'no-store', pathname);
  }
});
