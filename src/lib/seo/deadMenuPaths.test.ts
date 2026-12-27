/**
 * MENU-LINKS-NO-PAGE: a menu link into the site that matches no page, no redirect and no built-in
 * route is not drawn. Seen live on gsp-app.vivreal.io (2026-12-25): five menu links, no such pages.
 * The header and footer below are the INSTALLED engine's own, given what Templates passes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { deadMenuPaths, keepLiveHeadings, menuWithALink, type MenuLink, type MenuSite } from './deadMenuPaths.ts';

// Cast: some cases hand over a stored href of the wrong type on purpose.
const link = (href: unknown, children?: MenuLink[]): MenuLink => ({ id: String(href), label: `To ${String(href)}`, href, ...(children ? { children } : {}) }) as MenuLink;
const site = (menuItems: MenuLink[], more: Partial<MenuSite> = {}): MenuSite => ({
  pageConfigs: [{ slug: 'about' }, { slug: 'shows' }, { slug: 'about/providers' }],
  homePageConfig: { slug: 'home' },
  navigation: { menuItems },
  ...more,
});
const dead = (href: unknown, more?: Partial<MenuSite>): string[] => deadMenuPaths(site([link(href)], more), false);

/* ── Not drawn ── */

test('ALLOW: the five live links to pages the site does not have are named', () => {
  const gig = { pageConfigs: [{ slug: 'g-s-p-app' }], homePageConfig: { slug: 'home' } };
  const five = ['/music', '/videos', '/merch', '/tour', '/mailing-list'];
  assert.deepEqual(deadMenuPaths(site(five.map((h) => link(h)), gig), false), five);
});

test('ALLOW: at every level of the menu, in a footer column and in the footer legal line', () => {
  const s = site([link('/about', [link('/gone-2', [link('/gone-3')])]), link('#', [link('/gone-4')])], {
    footer: { columns: [{ links: [link('/gone-5'), link('/about')] }], legal: { links: [link('/gone-6')] } },
  });
  assert.deepEqual(deadMenuPaths(s, false).sort(), ['/gone-2', '/gone-3', '/gone-4', '/gone-5', '/gone-6']);
});

test('ALLOW: a query, an anchor or a last slash does not hide that the page is missing, and a deep address counts', () => {
  assert.deepEqual(dead('/music/?tab=1#top'), ['/music']);
  assert.deepEqual(dead('/music/albums'), ['/music/albums']);
});

/* ── Still drawn ── */

for (const [what, href] of [
  ['another website', 'https://example.com/music'],
  ['another website with no scheme', '//example.com/music'],
  ['another website written with a backslash', '/\\example.com/music'],
  ['a phone number', 'tel:+15551234567'],
  ['an email', 'mailto:hello@example.com'],
  ['an anchor', '#visit'],
  ['an anchor on the home page', '/#visit'],
  ['the home page', '/'],
  ['the home page with a query', '/?ref=menu'],
  ['the home page by its slug', '/home'],
  ['a file', '/files/menu.pdf'],
  ['a page', '/about'],
  ['a page in another letter case', '/About'],
  ['a page in a folder', '/about/providers'],
  ['an item of a page', '/shows/friday-night'],
  ['the paid page', '/checkoutsuccess'],
  ['the booking page', '/book'],
  ['the calendar feed', '/feeds/schedule'],
  ['a heading that is no link', ''],
  ['a link that is not words', 12],
  ['a word with no slash', 'music'],
  ['an address that cannot be read', '/%c0'],
] as const) {
  test(`REFUSE: ${what} is never named (${JSON.stringify(href)})`, () => assert.deepEqual(dead(href), []));
}

test('REFUSE: a page switched off for visitors keeps its link', () => {
  assert.deepEqual(dead('/tour', { pageConfigs: [{ slug: 'tour', enabled: false }] }), []);
});

test('REFUSE: an address the owner forwards keeps its link, in either letter case', () => {
  const redirects = [{ from: '/old-shows/', to: '/shows' }, { from: '/Old/Deep', to: '/about' }];
  assert.deepEqual(dead('/old-shows', { redirects }), []);
  assert.deepEqual(dead('/old/deep', { redirects }), []);
});

test('REFUSE: a page with letters outside English is matched however the link writes them', () => {
  const pageConfigs = [{ slug: 'café' }];
  assert.deepEqual(dead('/café', { pageConfigs }), []);
  assert.deepEqual(dead('/caf%C3%A9', { pageConfigs }), []);
});

test("REFUSE: Vivreal's own two sites are left alone, their address also serves the portal", () => {
  const own = site([link('/app/login'), link('/about')]);
  assert.deepEqual(deadMenuPaths(own, true), []);
  assert.deepEqual(deadMenuPaths(own, false), ['/app/login'], 'the control: the same menu on any other site');
});

test('REFUSE: a site with no menu, or menu data of the wrong shape, names nothing and never throws', () => {
  const misshapen = { navigation: { menuItems: [null, 'x', {}] }, footer: { columns: [null, { links: null }], legal: { links: 'x' } } };
  for (const s of [{}, { navigation: null, footer: null }, misshapen]) {
    // Cast: stored data the types do not promise.
    assert.deepEqual(deadMenuPaths(s as unknown as MenuSite, false), []);
  }
});

test('REFUSE: every route this app serves by itself is known, so a new one cannot lose its links', () => {
  const names = (rel: string): string[] =>
    fs.readdirSync(new URL(rel, import.meta.url), { withFileTypes: true }).filter((e) => e.isDirectory() && !/^[[(_~]/.test(e.name)).map((e) => e.name);
  const routes = [...names('../../app/'), ...names('../../app/sr/[site]/[v]/')];
  assert.ok(routes.includes('book') && routes.includes('mcp'), 'the control: both folders were read');
  for (const name of routes) assert.deepEqual(dead(`/${name}`), [], name);
});

/* ── A menu left with nothing ── */

test('ALLOW: a menu whose every link is hidden is handed over as none, so the header lists the pages', () => {
  assert.equal(menuWithALink([link('/music'), link('#', [link('/tour')])], ['/music', '/tour']), null);
});

test('REFUSE: a menu that still draws something, or one the owner emptied, is handed over untouched', () => {
  const kept = [link('/music'), link('/about')];
  assert.equal(menuWithALink(kept, ['/music']), kept);
  const heading = [link('#', [link('/music'), link('/about')])];
  assert.equal(menuWithALink(heading, ['/music']), heading);
  const nothingHidden = [link('/music')];
  assert.equal(menuWithALink(nothingHidden, []), nothingHidden);
  const emptied: MenuLink[] = [];
  assert.equal(menuWithALink(emptied, ['/music']), emptied);
  assert.equal(menuWithALink(null, ['/music']), null);
  assert.equal(menuWithALink(undefined, ['/music']), null);
});

test('REFUSE: a menu with no such heading, or none at all, is handed over untouched', () => {
  const gone = [link('/looks', [link('/gone')]), link('/about', [link('/shows')]), link('https://example.com/looks', [link('/about')])];
  assert.equal(keepLiveHeadings(gone, ['/looks', '/gone']), gone);
  const live = [link('/looks', [link('/about')])];
  assert.equal(keepLiveHeadings(live, []), live);
  assert.equal(keepLiveHeadings(null, ['/looks']), null);
  assert.equal(keepLiveHeadings(undefined, ['/looks']), null);
});

test('ALLOW: only the address of the dead heading changes, and the stored menu itself does not', () => {
  const stored = [link('/About'), { ...link('/Looks?x=1', [link('/about')]), overviewHeading: 'All looks' }];
  const before = structuredClone(stored);
  assert.deepEqual(keepLiveHeadings(stored, ['/looks']), [stored[0], { ...stored[1], href: '#' }]);
  assert.deepEqual(stored, before);
});

/* ── Rendered ── */

const NM = new URL('../../../node_modules/', import.meta.url);
const DIST = new URL('@hillbombcreations/site-renderer/dist/', NM);
// Casts: plain-JS modules loaded by file URL have no types; these are the signatures used.
const { createElement } = (await import(new URL('react/index.js', NM).href)) as { createElement: (type: unknown, props: Record<string, unknown> | null) => unknown };
const { renderToStaticMarkup } = (await import(new URL('react-dom/server.node.js', NM).href)) as { renderToStaticMarkup: (el: unknown) => string };
const Footer = ((await import(new URL('chrome/Footer.js', DIST).href)) as { default: unknown }).default;
const Navbar = ((await import(new URL('chrome/Navbar.js', DIST).href)) as { default: unknown }).default;
const { SiteRendererProvider } = (await import(new URL('context/SiteRendererContext.js', DIST).href)) as { SiteRendererProvider: unknown };
const draw = (type: unknown, props: Record<string, unknown>): string => renderToStaticMarkup(createElement(SiteRendererProvider, { children: createElement(type, props) }));
const HOME = { name: 'Home', label: 'Home', slug: '', path: '/' };
/** `more`: `menuOpen` holds the first list open, as the Studio does, so the links under a heading are drawn. */
const header = (menuItems: MenuLink[], more: Record<string, unknown> = {}): string => {
  const hiddenPaths = deadMenuPaths(site(menuItems), false);
  const kept = keepLiveHeadings(menuItems, hiddenPaths);
  return draw(Navbar, { siteName: 'Gig', cta: null, navItems: [HOME], menuItems: menuWithALink(kept, hiddenPaths), hiddenPaths, ...more });
};
const hrefs = (html: string): string[] => [...html.matchAll(/<a\b[^>]*href="([^"]*)"/g)].map((m) => m[1]).filter((h) => h !== '/');

test('rendered: the header drops the dead link and keeps its neighbours', () => {
  assert.deepEqual(hrefs(header([link('/music'), link('/about'), link('https://example.com/a')])), ['/about', 'https://example.com/a']);
});

test('rendered: with every link dead the menu lists Home, never a menu button that opens on nothing', () => {
  const html = header([link('/music'), link('/tour')]);
  assert.deepEqual(hrefs(html), []);
  assert.match(html.slice(html.indexOf('<nav')), /<a\b[^>]*href="\/"/, 'Home is in the menu itself');
});

test('REFUSE, rendered: a heading whose own page is missing loses neither itself nor the good links under it', () => {
  const html = header([link('/about'), link('/looks', [link('/shows'), link('/about/providers')])], { menuOpen: true });
  assert.match(html, /To \/looks/, 'the heading is drawn');
  const drawn = hrefs(html);
  for (const good of ['/about', '/shows', '/about/providers']) assert.ok(drawn.includes(good), `${good} is a link in ${drawn}`);
  assert.ok(!drawn.includes('/looks'), 'and nothing links to the missing page');
});

test('REFUSE, rendered: the same one level further down, where the dead neighbour still goes', () => {
  const html = header([link('/looks', [link('/gone-a'), link('/styles', [link('/shows')])])], { menuOpen: true });
  assert.match(html, /To \/looks/);
  assert.match(html, /To \/styles/);
  assert.deepEqual([...new Set(hrefs(html))].filter((h) => h !== '#'), ['/shows']);
  assert.doesNotMatch(html, /gone-a/);
});

test('ALLOW, rendered: a heading with nothing live under it goes with everything under it', () => {
  for (const under of [[link('/gone-a'), link('/gone-b')], [link('#')], [link('/gone-a', [link('/gone-b')])]]) {
    const html = header([link('/about'), link('/looks', under)], { menuOpen: true });
    assert.deepEqual([...new Set(hrefs(html))], ['/about']);
    assert.doesNotMatch(html, /looks|gone/);
  }
});

test('rendered: the footer drops the dead link and keeps its neighbour', () => {
  const columns = [{ id: 'c', heading: 'More', links: [link('/music'), link('/about')] }];
  const html = draw(Footer, { siteName: 'Gig', navItems: [], footerColumns: columns, hiddenPaths: deadMenuPaths(site([], { footer: { columns } }), false) });
  assert.deepEqual(hrefs(html).filter((h) => !h.includes('vivreal.io')), ['/about']);
});

/* ── The wiring (the components are JSX and cannot load here) ── */

test('the header and the footer ask for the menu list; the sitemap and the privacy link do not', () => {
  const src = (rel: string): string => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
  const navbar = src('../../components/Navigation/Navbar.tsx');
  assert.match(navbar, /const hiddenPaths = await getMenuHiddenPaths\(\);/);
  assert.match(navbar, /hiddenPaths=\{hiddenPaths\}/);
  assert.match(navbar, /const menuItems = keepLiveHeadings\(siteData\?\.navigation\?\.menuItems, await getDeadMenuPaths\(\)\);/);
  assert.match(navbar, /menuItems=\{menuWithALink\(menuItems, hiddenPaths\)\}/);
  assert.match(src('../../components/Footer/index.tsx'), /hiddenPaths=\{await getMenuHiddenPaths\(\)\}/);
  assert.doesNotMatch(src('./loadSitemapEntries.ts'), /getMenuHiddenPaths/);
  const wrapper = src('./getMenuHiddenPaths.ts');
  assert.equal(wrapper.match(/if \(isDegradedSiteData\(.+\)\) return \[\];/g)?.length, 2, 'neither list hides anything on data that was not read');
  assert.match(wrapper, /deadMenuPaths\(siteData, isVivrealOwnSite\(await currentSiteId\(\)\)\)/);
  assert.match(wrapper, /combineHiddenPaths\(await getHiddenPaths\(\), await getDeadMenuPaths\(\)\)/);
});
