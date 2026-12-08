/**
 * The spike server's fixture sites (R-SPIKE-SERVER T14): made-up hosts, made-up ids and made-up
 * words, nothing real. This repository is public, so the ids are built from short suffixes here
 * rather than written out, and every host is under `example.test`, a name that never resolves.
 *
 * Holds the three things the real server reads from AWS and VR_Client_API: the host map (the shape
 * of design 2.5's SSM parameter), the credentials (the shape of the credentials secret, with
 * made-up keys) and each site's content as VR_Client_API would answer it. `fixtureClientAnswer`
 * plays VR_Client_API: a key reads only its own site, as the Client's authorizer scopes it.
 */
import { assertSpikeFixtureModeAllowed } from './fixtureMode.ts';

/** A made-up 24-hex id from a short suffix (never a real id). */
const fixtureId = (suffix: string): string => suffix.padStart(24, '0');

export const FIXTURE_SITE_A = fixtureId('a01');
export const FIXTURE_SITE_B = fixtureId('b01');
export const FIXTURE_SITE_APEX = fixtureId('c01');
const FIXTURE_GROUP_A = fixtureId('a0a');
const FIXTURE_GROUP_B = fixtureId('b0b');
const FIXTURE_GROUP_APEX = fixtureId('c0c');
const POSTS_A = fixtureId('a0c1');
const POSTS_B = fixtureId('b0c1');
const POSTS_APEX = fixtureId('c0c1');
/** Site A's one made-up product (fix 3 after part A5: the shop and product pages read products). */
export const FIXTURE_PRODUCT_A = fixtureId('a0e1');

export const FIXTURE_HOST_A = 'spike-a.example.test';
export const FIXTURE_HOST_B = 'spike-b.example.test';
export const FIXTURE_HOST_PARK = 'spike-park.example.test';
export const FIXTURE_HOST_PARK2 = 'spike-park2.example.test';
/** A non-spike host, standing in for the apex sitting's customer host (csp carried, no noindex). */
export const FIXTURE_HOST_APEX = 'fixture-apex.example.test';

const noTest = { failReads: false, meterKeyOf: null };

/** Design 2.5's host map shape, `{"v":1,"hosts":{...}}`. */
export const FIXTURE_HOST_MAP = {
  v: 1,
  hosts: {
    [FIXTURE_HOST_A]: { state: 'active', siteId: FIXTURE_SITE_A, groupID: FIXTURE_GROUP_A, canonicalHost: FIXTURE_HOST_A, csp: null, parked: null, test: noTest },
    [FIXTURE_HOST_B]: { state: 'active', siteId: FIXTURE_SITE_B, groupID: FIXTURE_GROUP_B, canonicalHost: FIXTURE_HOST_B, csp: null, parked: null, test: noTest },
    [FIXTURE_HOST_PARK]: {
      state: 'parked', siteId: null, groupID: FIXTURE_GROUP_A, canonicalHost: FIXTURE_HOST_PARK, csp: null,
      parked: { businessName: 'Fixture Bakery A', accent: '#2f6f4e' }, test: noTest,
    },
    [FIXTURE_HOST_PARK2]: {
      state: 'parked', siteId: null, groupID: FIXTURE_GROUP_B, canonicalHost: FIXTURE_HOST_PARK2, csp: null,
      parked: { businessName: 'Fixture Records B', accent: '#7a3b8f' }, test: noTest,
    },
    [FIXTURE_HOST_APEX]: {
      state: 'active', siteId: FIXTURE_SITE_APEX, groupID: FIXTURE_GROUP_APEX, canonicalHost: FIXTURE_HOST_APEX,
      csp: { 'Content-Security-Policy': "frame-ancestors 'self'; script-src 'self' 'unsafe-inline'" },
      parked: null, test: noTest,
    },
  },
} as const;

/** The edge secret in fixture mode (T4): made up, letters and digits like the real one, never a real value. */
export const FIXTURE_EDGE_SECRET = 'fixtureEdgeSecretNotRealUsedOnlyByTheLocalProof';

/** A made-up internal-meter key, 64 hex like a real derived key (T7), built from a pair so no key is written out. */
const fixtureMeterKey = (pair: string): string => pair.repeat(32);

/** The credentials secret's shape, with made-up values. */
export const FIXTURE_CREDENTIALS: Readonly<Record<string, { apiKey: string; internalMeterKey: string; groupID: string }>> = {
  [FIXTURE_SITE_A]: { apiKey: 'fixture-api-key-a', internalMeterKey: fixtureMeterKey('a1'), groupID: FIXTURE_GROUP_A },
  [FIXTURE_SITE_B]: { apiKey: 'fixture-api-key-b', internalMeterKey: fixtureMeterKey('b1'), groupID: FIXTURE_GROUP_B },
  [FIXTURE_SITE_APEX]: { apiKey: 'fixture-api-key-apex', internalMeterKey: fixtureMeterKey('c1'), groupID: FIXTURE_GROUP_APEX },
};

const sectionHeader = (id: string, title: string, subtitle?: string) => ({
  id,
  type: { kind: 'static', dispatchId: 'section-header' },
  order: 0,
  enabled: true,
  config: { labels: { title, ...(subtitle ? { subtitle } : {}) } },
});

interface FixtureSite {
  name: string;
  updatedAt: string;
  postsId: string;
  posts: { _id: string; objectValue: { title: string; slug: string; description: string }; publishDate: string }[];
  /** Stripe products, as `/tenant/integrationObjects?type=stripe` answers them; a site with any gets a `shop` page. */
  products: { _id: string; objectValue: { name: string; description: string; price: string; default_price: string } }[];
}

const SITES: Readonly<Record<string, FixtureSite>> = {
  [FIXTURE_SITE_A]: {
    name: 'Fixture Bakery A',
    updatedAt: '2026-12-01T10:00:00.000Z',
    postsId: POSTS_A,
    posts: [
      { _id: fixtureId('a0d1'), objectValue: { title: 'First loaf at A', slug: 'first-loaf', description: 'A made-up post' }, publishDate: '2026-11-01T00:00:00.000Z' },
    ],
    products: [
      { _id: FIXTURE_PRODUCT_A, objectValue: { name: 'Fixture loaf at A', description: 'A made-up product', price: '$5.00', default_price: 'price_fixture_a1' } },
    ],
  },
  [FIXTURE_SITE_B]: {
    name: 'Fixture Records B',
    updatedAt: '2026-12-02T11:00:00.000Z',
    postsId: POSTS_B,
    posts: [
      { _id: fixtureId('b0d1'), objectValue: { title: 'First record at B', slug: 'first-record', description: 'A made-up post' }, publishDate: '2026-11-02T00:00:00.000Z' },
    ],
    products: [],
  },
  [FIXTURE_SITE_APEX]: {
    name: 'Fixture Apex Cafe',
    updatedAt: '2026-12-03T12:00:00.000Z',
    postsId: POSTS_APEX,
    posts: [],
    products: [],
  },
};

/** The words each fixture home page draws, so a proof can tell the sites apart. */
export function fixtureHomeTitle(siteId: string): string {
  return `${SITES[siteId]?.name ?? 'Unknown'} home`;
}

function siteDetails(siteId: string, site: FixtureSite) {
  const businessInfo = { name: site.name, contactInfo: { phoneNumber: '555 0100' } };
  return {
    name: site.name,
    siteDetails: { schema: {}, values: { timezone: 'America/Chicago', businessInfo } },
    businessInfo,
    socialLinks: [],
    pages: [
      { slug: 'home', name: 'Home', format: 'home', blocks: [sectionHeader('h1', fixtureHomeTitle(siteId))] },
      { slug: 'about', name: 'About', format: 'about', blocks: [sectionHeader('a1', `About ${site.name}`, 'Made-up words')] },
      {
        slug: 'blog', name: 'Blog', format: 'collection-list',
        detailPage: { enabled: true, itemCollectionId: site.postsId, itemKeyField: 'slug' },
      },
      // A storefront page, the shape of QA scratch-2's /shop (a products grid bound to the payments provider): its
      // first render and its product pages read products, the read that answered 500 in part A5.
      ...(site.products.length > 0
        ? [{
            slug: 'shop', name: 'Shop', format: 'products',
            blocks: [{
              id: 's1', type: { kind: 'layout', dispatchId: 'products-grid' }, order: 0, enabled: true,
              config: { bindings: [{ integrationProvider: 'stripe' }] },
            }],
          }]
        : []),
    ],
    updatedAt: site.updatedAt,
  };
}

export interface FixtureAnswer {
  status: number;
  data: unknown;
}

const notFound: FixtureAnswer = { status: 404, data: null };

/**
 * VR_Client_API's answer to `path` for the holder of `apiKey`, from the fixtures. A key no fixture
 * site holds answers 401; a key used for another site's id answers 403. Refuses (throws) wherever
 * fixture mode may not run.
 */
export function fixtureClientAnswer(path: string, apiKey: string, env: Record<string, string | undefined>): FixtureAnswer {
  assertSpikeFixtureModeAllowed(env);
  const ownSiteId = Object.keys(FIXTURE_CREDENTIALS).find((id) => FIXTURE_CREDENTIALS[id].apiKey === apiKey);
  if (!ownSiteId) return { status: 401, data: null };
  const own = SITES[ownSiteId];
  const url = new URL(path, 'http://fixture.example.test');
  const asked = url.searchParams.get('siteId');
  switch (url.pathname) {
    case '/tenant/siteDetails':
      if (asked !== ownSiteId) return { status: 403, data: null };
      return { status: 200, data: siteDetails(ownSiteId, own) };
    case '/tenant/siteVersion':
      if (asked !== ownSiteId) return { status: 403, data: null };
      return { status: 200, data: { siteId: ownSiteId, updatedAt: own.updatedAt } };
    case '/tenant/collectionObjects': {
      const items = url.searchParams.get('collectionId') === own.postsId ? own.posts : [];
      return { status: 200, data: { items, totalCount: items.length } };
    }
    case '/tenant/integrationObjects': {
      const items = url.searchParams.get('type') === 'stripe' ? own.products : [];
      return { status: 200, data: { items, totalCount: items.length } };
    }
    default:
      return notFound;
  }
}

/** The same answer as a `Response` in the Client's `{success, data}` envelope, for a caller that reads raw responses. */
export function fixtureClientResponse(path: string, apiKey: string, env: Record<string, string | undefined>): Response {
  const answer = fixtureClientAnswer(path, apiKey, env);
  const body = answer.status < 300 ? { success: true, data: answer.data } : { success: false, data: null, error: 'fixture refusal' };
  return new Response(JSON.stringify(body), { status: answer.status, headers: { 'Content-Type': 'application/json' } });
}
