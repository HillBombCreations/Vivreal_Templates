/**
 * MENU-LINK-SLASHES and TPL-REDIRECT-SLASHES-SLOW: an address holding a very long run of slashes. A trim
 * written as an expression starts again at every slash of a run that does not end the text, so its time
 * grows with the square of the run: 200,000 slashes held an address 11 seconds and a menu link over two
 * minutes, and one stored link is read on every page of its site. The limit is far under that and far over what the reading takes
 * (about a millisecond), so a slow computer does not turn it red.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deadMenuPaths, keepLiveHeadings, menuWithALink, type MenuLink } from './seo/deadMenuPaths.ts';
import { resolveRedirect } from './redirects.ts';
import { decideFixedGate } from './hosting/gate.ts';
import { resolveSiteOriginResult, type OriginSiteData } from './og/siteOrigin.ts';
import { resolveRouteCanonical } from './seo/routeMetadata.ts';
import { seedOnlyPathKey } from './seo/seedOnlyPaths.ts';
import { isSelfRedirectLoop } from './edgeSiteMap.ts';
import { buildSiteJsonLd } from '../components/JsonLd/schema.ts';
import { classifyPopupPath } from '../components/HomeSections/EmailPopup/popupPolicy.ts';

const LIMIT_MS = 2_000;
const RUN = '/'.repeat(200_000);
const LONG = `/a${RUN}b`;

/** `read`'s answer, and that it came in time. */
async function inTime<T>(read: () => T | Promise<T>): Promise<T> {
  const start = performance.now();
  const answer = await read();
  const took = performance.now() - start;
  assert.ok(took < LIMIT_MS, `took ${Math.round(took)} ms, the limit is ${LIMIT_MS}`);
  return answer;
}

// Cast: a stored link holds more than the check reads.
const link = (href: string, children?: MenuLink[]): MenuLink => ({ href, ...(children ? { children } : {}) }) as MenuLink;
const dead = (href: string, pages: string[] = ['about', 'about/team']): string[] =>
  deadMenuPaths({ pageConfigs: pages.map((slug) => ({ slug })), navigation: { menuItems: [link(href)] } }, false);
const fixedGate = (pathname: string, search = '') => decideFixedGate(
  { method: 'GET', pathname, search, edgeHeader: null },
  { fixedSite: async () => ({ siteId: 'a01'.padStart(24, '0'), version: '5', host: 'bakery.example.test' }) },
);
const location = async (pathname: string, search = ''): Promise<string | null> => {
  const decision = await fixedGate(pathname, search);
  return decision.kind === 'answer' ? (decision.headers.location ?? null) : null;
};
// Casts: a site here carries only the fields each reader reads.
const LIVE = { lifecycleState: 'live', canonicalUrl: 'https://bakery.example.test' };
const profiles = (href: string) =>
  buildSiteJsonLd({ ...LIVE, businessInfo: { name: 'Bakery', contactInfo: {} }, socialLinks: [{ type: 'x', link: href }], pageConfigs: [] } as never, { hours: null, today: '2026-12-28' })[0].sameAs;
const originOf = (fields: Record<string, unknown>) => resolveSiteOriginResult({ lifecycleState: 'live', ...fields } as OriginSiteData, { surface: 'durable' });

/* ── REFUSE: a long run holds nobody up ── */

test('REFUSE: a menu link with a very long run of slashes does not hold the page up', async () => {
  assert.deepEqual(await inTime(() => dead(LONG)), [LONG]);
});

test('REFUSE: nor does it when the run ends the link, or a page is its first part', async () => {
  assert.deepEqual(await inTime(() => dead(`${LONG}${RUN}`)), [LONG]);
  assert.deepEqual(await inTime(() => dead(`/about${RUN}b`)), [], 'an address under a page keeps its link');
});

test('REFUSE: nor in the two checks of the headings', async () => {
  const menu = [link(LONG, [link('/about')]), link('/about')];
  assert.equal((await inTime(() => keepLiveHeadings(menu, [LONG])))?.[0].href, '#');
  assert.equal(await inTime(() => menuWithALink([link(LONG)], [LONG])), null);
});

test('REFUSE: an address or a stored redirect with a very long run of slashes is matched in time', async () => {
  assert.equal(await inTime(() => resolveRedirect([{ from: '/old', to: '/new' }], LONG)), undefined);
  assert.equal(await inTime(() => resolveRedirect([{ from: LONG, to: '/new' }], `${LONG}/`)), '/new');
});

test('REFUSE: the last-slash redirect answers a very long run in time', async () => {
  assert.equal(await inTime(() => location(`${LONG}/`)), LONG);
});

test('REFUSE: a stored social link with a very long run of slashes does not hold the page up', async () => {
  const href = `https://www.instagram.com/${RUN}b`;
  assert.deepEqual(await inTime(() => profiles(href)), [href]);
  assert.equal(await inTime(() => profiles(`https://www.instagram.com/${RUN}`)), undefined, 'nothing but slashes is still no profile');
});

test('REFUSE: nor does a stored site address, which is refused as it was', async () => {
  const origin = 'https://bakery.example.test';
  assert.deepEqual(await inTime(() => originOf({ canonicalUrl: `${origin}/${RUN}b`, domainInformation: { live_url: origin } })), { origin, refused: [{ level: 'canonicalUrl', cause: 'malformed' }] });
  assert.deepEqual(await inTime(() => originOf({ domainName: `bakery.example.test/${RUN}b` })), { origin: '', refused: [{ level: 'domainName', cause: 'malformed' }] });
});

test('REFUSE: nor does it in the four other places that trim one', async () => {
  assert.equal(await inTime(() => resolveRouteCanonical(LIVE as OriginSiteData, LONG)), `https://bakery.example.test${LONG}`);
  assert.equal(await inTime(() => seedOnlyPathKey(LONG)), LONG);
  assert.equal(await inTime(() => isSelfRedirectLoop(LONG, '/about')), false);
  assert.equal(await inTime(() => classifyPopupPath([{ slug: LONG, format: 'products' }], '/about')), null);
});

/* ── ALLOW: everyday addresses read as they did ── */

test('ALLOW: a menu link is matched to its page whatever slashes stand at its ends', () => {
  for (const href of ['/about', '/about/', '/about//', '/About/?a=1#b', '/about/team', '/about/team/', '/about/anything', '/']) {
    assert.deepEqual(dead(href), [], href);
  }
  for (const [href, named] of [['/music', '/music'], ['/music//', '/music'], ['/music/a/?x=1', '/music/a'], ['/abouts', '/abouts'], ['/team/about', '/team/about']]) {
    assert.deepEqual(dead(href), [named], href);
  }
  assert.deepEqual(dead('/about', ['about/team']), ['/about'], 'a page under it is not the page itself');
});

test('ALLOW: a redirect still matches with or without a slash at either end', () => {
  const redirects = [{ from: 'old/', to: '/new' }, { from: '/', to: '/start' }];
  for (const path of ['/old', '/old/', 'old', '/old//', '/old/?a=1', '/old#b']) assert.equal(resolveRedirect(redirects, path), '/new', path);
  for (const path of ['/', '//', '']) assert.equal(resolveRedirect(redirects, path), '/start', JSON.stringify(path));
  assert.equal(resolveRedirect(redirects, '/older'), undefined);
});

test('ALLOW: an address with a slash at its end is sent to the one without, its query kept', async () => {
  assert.equal(await location('/about/', '?x=1'), '/about?x=1');
  assert.equal(await location('/about//'), '/about');
  assert.equal(await location('/a//b/'), '/a//b');
  for (const path of ['/', '/about', '/a/b']) assert.equal(await location(path), null, path);
});

test("ALLOW: a business's own profile is claimed, and a network's front page is not", () => {
  for (const href of ['https://www.instagram.com/bakery', 'https://www.instagram.com/bakery/', 'https://bakery.example.test//']) assert.deepEqual(profiles(href), [href]);
  for (const href of ['https://www.instagram.com', 'https://www.instagram.com/', 'https://www.instagram.com//']) assert.equal(profiles(href), undefined, href);
});

test('ALLOW: a stored site address is read with or without slashes at its end', () => {
  const read = { origin: 'https://bakery.example.test', refused: [] };
  for (const end of ['', '/', '//', '/ ']) {
    assert.deepEqual(originOf({ canonicalUrl: `https://bakery.example.test${end}` }), read, JSON.stringify(end));
    assert.deepEqual(originOf({ domainName: `bakery.example.test${end}` }), read, JSON.stringify(end));
  }
  assert.deepEqual(originOf({ canonicalUrl: ' // ' }), { origin: '', refused: [] }, 'only slashes is no address, not a wrong one');
});

test('ALLOW: the four other places read an everyday path as they did', () => {
  for (const [path, canonical] of [['/', ''], ['/about', '/about'], ['about/', '/about'], ['//a/b//', '/a/b']]) {
    assert.equal(resolveRouteCanonical(LIVE as OriginSiteData, path), `https://bakery.example.test${canonical}`, path);
  }
  for (const [path, key] of [['/', '/'], ['//', '/'], ['/About/', '/about'], ['about//', '/about']]) assert.equal(seedOnlyPathKey(path), key, path);
  assert.equal(isSelfRedirectLoop('/about', '/about//'), true);
  assert.equal(isSelfRedirectLoop('/about', '/about/us/'), false);
  const shop = [{ slug: '/shop/', format: 'products' }, { format: 'about' }];
  for (const path of ['/shop', '/shop/', 'shop//', '/shop/bread']) assert.equal(classifyPopupPath(shop, path), 'shop', path);
  for (const path of ['/', '//', '', null, undefined, '/about']) assert.equal(classifyPopupPath(shop, path), null, String(path));
});
