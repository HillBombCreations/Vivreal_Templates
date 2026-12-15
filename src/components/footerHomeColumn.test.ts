import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PageConfig, SiteData } from '@/types/SiteData';
// Leaf files of the renderer, by path: its root entry imports `next/link`,
// which plain Node cannot resolve (same as `homeMenu.test.ts`).
import { deriveFooterColumns } from '../../node_modules/@hillbombcreations/site-renderer/dist/chrome/deriveChrome.js';
import RendererFooter from '../../node_modules/@hillbombcreations/site-renderer/dist/chrome/Footer.js';
import { SiteRendererProvider } from '../../node_modules/@hillbombcreations/site-renderer/dist/context/SiteRendererContext.js';
import type { PageConfig as RendererPageConfig } from '../../node_modules/@hillbombcreations/site-renderer/dist/index.js';
import { menuPageConfigs } from '../lib/api/composition/rendererSiteData.ts';

/**
 * Release E fix round, F3 (RW-w3-1, R4 row FOOTER-ONEPAGE), the Templates part.
 *
 * The engine derives the footer's "Pages" column from the `pageConfigs` the
 * footer is handed, and lists the home page there only when the owner turned on
 * "Show in footer" for it (`deriveFooterColumns`). The Studio preview hands it
 * every page, home included (portal `buildPreviewContext.ts`); the live footer
 * handed it `siteData.pageConfigs`, which `getSiteData` builds with the home page
 * split out. So the Studio showed "PAGES / Home" and the live site did not (engine
 * builder's trace, vivreal-site-renderer 0c233d3). The live footer now hands the
 * derive the same list as the Studio: `menuPageConfigs(siteData)`.
 *
 * `Footer/index.tsx` is a `.tsx` Server Component the runner cannot load, so the
 * list it passes is read from its source (the one `pageConfigs={...}` binding on
 * `<RendererFooter>`) and resolved to the value that name holds there. Every
 * assertion below is then made on what the installed engine derives and draws.
 */
type FooterSite = Pick<SiteData, 'homePageConfig' | 'pageConfigs'>;

const FOOTER_SOURCE = fs.readFileSync(new URL('./Footer/index.tsx', import.meta.url), 'utf8');

/** The list the live footer hands the engine's `pageConfigs`, resolved from the binding it uses. */
function liveFooterPageConfigs(site: FooterSite): PageConfig[] {
  const bindings = [...FOOTER_SOURCE.matchAll(/^\s*pageConfigs=\{(\w+)\}/gm)].map((m) => m[1]);
  assert.equal(bindings.length, 1, `exactly one pageConfigs binding on <RendererFooter>, found ${bindings.length}`);
  const sources: Record<string, (s: FooterSite) => PageConfig[]> = {
    // `const pageConfigs = (siteData?.pageConfigs ?? [])`, the list with home split out.
    pageConfigs: (s) => s?.pageConfigs ?? [],
    // `const menuPages = menuPageConfigs(siteData)`, home first, then every other page.
    menuPages: (s) => menuPageConfigs(s),
  };
  const resolve = sources[bindings[0]];
  assert.ok(resolve, `the footer passes pageConfigs={${bindings[0]}}, which this test cannot resolve`);
  const declared = bindings[0] === 'menuPages' ? /const menuPages = menuPageConfigs\(siteData\)/ : /const pageConfigs = \(siteData\?\.pageConfigs \?\? \[\]\)/;
  assert.match(FOOTER_SOURCE, declared, `${bindings[0]} holds the value this test resolves it to`);
  return resolve(site);
}

/** What the Studio hands the engine: every stored page, home included. */
const studioPageConfigs = (site: FooterSite): PageConfig[] => [...(site.homePageConfig ? [site.homePageConfig] : []), ...site.pageConfigs];

// Templates' PageConfig mirrors the renderer's; the Footer shell makes the same cast.
const asRenderer = (pages: PageConfig[]) => pages as unknown as RendererPageConfig[];
const columns = (pages: PageConfig[]) => deriveFooterColumns(asRenderer(pages)).map((c: { heading?: string; links: { label: string; href: string }[] }) => ({ heading: c.heading, links: c.links.map((l) => [l.label, l.href]) }));

function drawnFooter(pages: PageConfig[]): string {
  const footer = createElement(RendererFooter, { siteName: 'Acme Bakery', navItems: [], pageConfigs: asRenderer(pages) });
  return renderToStaticMarkup(createElement(SiteRendererProvider, { children: footer }));
}
/** The column heading as the engine draws it (an uppercase-styled <p> holding the column's name). */
const drawsHeading = (html: string, name: string) => new RegExp(`<p[^>]*>${name}</p>`).test(html);

const page = (fields: Record<string, unknown>) => fields as unknown as PageConfig; // Only the fields the derive reads.

// VR_Secure_API `createSiteWithExistingCollections.js`: the home page a Blank site is seeded with ("Show in footer" on).
const ONE_PAGE_HOME_IN_FOOTER: FooterSite = {
  homePageConfig: page({ slug: 'home', path: '/', name: 'Home', format: 'home', displayOnHeader: true, displayOnFooter: true, enabled: true }),
  pageConfigs: [],
};
// The same site after the owner turned "Show in footer" off for Home.
const ONE_PAGE_HOME_NOT_IN_FOOTER: FooterSite = {
  homePageConfig: page({ slug: 'home', path: '/', name: 'Home', format: 'home', displayOnHeader: true, displayOnFooter: false, enabled: true }),
  pageConfigs: [],
};
const TWO_PAGE_RENAMED_HOME: FooterSite = {
  homePageConfig: page({ slug: 'home', name: 'Welcome', format: 'home', displayOnHeader: true, displayOnFooter: true }),
  pageConfigs: [page({ slug: 'about', name: 'About', format: 'static', displayOnHeader: true, displayOnFooter: true })],
};
// An older home page that never stored the toggle: absent is not "on" (the derive asks `=== true`).
const TWO_PAGE_HOME_TOGGLE_ABSENT: FooterSite = {
  homePageConfig: page({ slug: 'home', name: 'Home', format: 'home' }),
  pageConfigs: [page({ slug: 'about', name: 'About', format: 'static', displayOnFooter: true })],
};

test('REFUSE (RW-w3-1): the live footer columns never differ from the Studio preview\'s, for the same site', () => {
  for (const site of [ONE_PAGE_HOME_IN_FOOTER, ONE_PAGE_HOME_NOT_IN_FOOTER, TWO_PAGE_RENAMED_HOME, TWO_PAGE_HOME_TOGGLE_ABSENT]) {
    assert.deepEqual(columns(liveFooterPageConfigs(site)), columns(studioPageConfigs(site)));
  }
});

test('ALLOW (F3): a one-page site whose Home is shown in the footer draws "Pages" with Home, live as in the Studio', () => {
  assert.deepEqual(columns(liveFooterPageConfigs(ONE_PAGE_HOME_IN_FOOTER)), [{ heading: 'Pages', links: [['Home', '/']] }]);
  const html = drawnFooter(liveFooterPageConfigs(ONE_PAGE_HOME_IN_FOOTER));
  assert.ok(drawsHeading(html, 'Pages'), 'the Pages heading is drawn');
  assert.match(html, /<a[^>]*href="\/"[^>]*>Home<\/a>/, 'over the Home link');
});

test('REFUSE (RW-w3-1, engine 1.108.0): a one-page site whose Home is not shown in the footer draws no "Pages" heading over nothing', () => {
  assert.deepEqual(columns(liveFooterPageConfigs(ONE_PAGE_HOME_NOT_IN_FOOTER)), [{ heading: 'Pages', links: [] }], 'the derive still emits the empty column (the toggle\'s destination)');
  assert.ok(!drawsHeading(drawnFooter(liveFooterPageConfigs(ONE_PAGE_HOME_NOT_IN_FOOTER)), 'Pages'), 'the engine drops it at the draw');
});

test('REFUSE: Home joins the footer only when the owner turned "Show in footer" on; a renamed Home keeps its name', () => {
  assert.deepEqual(columns(liveFooterPageConfigs(TWO_PAGE_HOME_TOGGLE_ABSENT)), [{ heading: 'Pages', links: [['About', '/about']] }]);
  assert.deepEqual(columns(liveFooterPageConfigs(TWO_PAGE_RENAMED_HOME)), [{ heading: 'Pages', links: [['Welcome', '/'], ['About', '/about']] }]);
});

test('ALLOW: no site data (the degraded fallback) hands the footer an empty list, never a throw', () => {
  assert.deepEqual(liveFooterPageConfigs(null as unknown as FooterSite), []); // The shell passes `siteData`, which can be null.
});
