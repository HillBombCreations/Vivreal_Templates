/**
 * D-116 (release D walk fix plan revision 7; walk B lane 8, WK-769-1): every
 * product name on QA scratch-2's shop linked to `/shop/<id>`, and every one of
 * those addresses answered 404, on the live site too.
 *
 * THE READ. The shop is a `products` page whose Detail pages switch is off
 * (`detailPage.enabled: false`) with one Vitrine storefront bound to the
 * payments provider, and no `detailEligible` on that binding. The item route
 * answers 404 at its Detail pages guard (`[slug]/[itemId]/page.tsx`,
 * `pageConfig.detailPage?.enabled === false`), before any item read. The route
 * is right: it is the rule the sitemap, the build list and the linked-item
 * rule all read. The tiles are what is wrong, and two layers drop the switch:
 *   - the engine computes `detailEnabled` for the shop and hands it to the
 *     products template, whose tiles link whatever it says (D-116's engine
 *     half, in 1.103.2);
 *   - the live monolith wrapper here received it and never passed it on, so
 *     the engine fix alone would reach the Studio preview, never the live
 *     shop (D-116's Templates half, this file's REFUSE).
 *
 * The end-to-end proof (no tile on the built site links to an address that
 * answers 404; a shop with Detail pages on opens its product, 200) lands with
 * the 1.103.2 re-pin, because only that engine draws the difference.
 *
 * The shop below is QA scratch-2's stored page, its shape only (walk snapshot
 * `site-lane8-final`, 2026-12-01): slug, format, the switch, the block and its
 * binding's keys. The engine runs for real, by path, as
 * `src/lib/api/composition/pageEmptinessDraws.test.ts` does (the package entry
 * imports `next/link`, which plain Node cannot load). The two wrappers are
 * client components in `.tsx`, which this runner cannot load, so they are
 * read as source with comments stripped.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as composition from '../../../node_modules/@hillbombcreations/site-renderer/dist/composition/composePage.js';
import { SiteRendererProvider } from '../../../node_modules/@hillbombcreations/site-renderer/dist/context/SiteRendererContext.js';
import { isPageTurnedOff } from '../../lib/pages/pageEnabled.ts';
import { providerMissIsFinal, readsProviderProduct } from '../../lib/detail/storefrontSources.ts';
import { servesCollectionDetail } from '../../lib/detail/detailFormats.ts';

const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
const read = (rel: string): string => stripComments(readFileSync(new URL(rel, import.meta.url), 'utf8'));

const ROUTE = read('../../app/sr/[site]/[v]/[slug]/[itemId]/page.tsx');
const MONOLITH = read('./ProductsPageComposed/index.tsx');
const COORDINATED = read('./CoordinatedProductsComposed/index.tsx');

/** QA scratch-2's shop binding: the payments provider, the Vitrine look, no `detailEligible`. */
const SHOP_BINDING: { integrationProvider: string; role: string; displayAs: string; sectionConfig: Record<string, unknown> } = {
  integrationProvider: 'stripe',
  role: 'primary',
  displayAs: 'offer-tiles',
  sectionConfig: { shell: 'vitrine-storefront', columns: 4, searchable: true },
};

/** The stored page fields this file reads: what the route's predicates and the engine take. */
type StoredShop = {
  name: string;
  slug: string;
  format: string;
  enabled?: boolean;
  collectionId: null;
  collections: never[];
  integrations: never[];
  detailPage?: { enabled?: boolean; itemCollectionId?: string; sections?: string[]; sitemap?: boolean };
  blocks: { id: string; type: { kind: string; dispatchId: string }; order: number; enabled: boolean; config: { bindings: (typeof SHOP_BINDING)[] } }[];
};

/** QA scratch-2's `/shop`, as stored: Detail pages off. */
const SHOP: StoredShop = {
  name: 'Shop',
  slug: 'shop',
  format: 'products',
  collectionId: null,
  collections: [],
  integrations: [],
  detailPage: { enabled: false, sections: ['hero', 'addToCart', 'related', 'cta'], sitemap: true },
  blocks: [{ id: 'b1', type: { kind: 'page-template', dispatchId: 'products' }, order: 0, enabled: true, config: { bindings: [SHOP_BINDING] } }],
};

/** The same shop with its Detail pages switch on, as the owner would flip it in Studio. */
const SHOP_ON: StoredShop = { ...SHOP, detailPage: { ...SHOP.detailPage, enabled: true } };

/** The same shop before any Detail pages setting was saved (absent means on). */
const SHOP_UNSET: StoredShop = { ...SHOP, detailPage: undefined };

/** Two provider products, as `buildPageContext` hands them to composition. */
const PRODUCTS = [
  { id: '6aed1fe9d4a317564cda44a0', title: 'QA TEST Cookie box', price: '$12.00', source: 'stripe' },
  { id: '6aed1fe9d4a317564cda44a1', title: 'QA TEST Cinnamon roll', price: '$4.00', source: 'stripe' },
];

/**
 * What the live Products override receives from the REAL engine composition
 * for `page`: the props `renderSection` hands `options.components.ProductsPage`.
 */
function productsOverrideProps(page: StoredShop): Record<string, unknown>[] {
  const seen: Record<string, unknown>[] = [];
  const input = {
    page,
    pages: [page],
    data: {
      getItems: () => [],
      getIntegrationItems: (type: string) => (type === 'stripe' ? PRODUCTS : []),
      siteData: { name: 'QA scratch-2 site', primary: '#365b99' },
    },
    isHome: false,
    options: {
      mode: 'live',
      emitSectionAnchors: false,
      components: {
        ProductsPage: (props: Record<string, unknown>) => {
          seen.push(props);
          return null;
        },
      },
    },
  } as unknown as Parameters<typeof composition.composePage>[0]; // The stored page shape the engine reads, not Templates' declared type.
  renderToStaticMarkup(createElement(SiteRendererProvider, { children: composition.composePage(input) } as never)); // JS leaf import: its props type is not resolved by path.
  return seen;
}

/**
 * The shop's tiles as the REAL engine draws them (its own `ProductsPage`, the
 * arm the Studio preview renders, handed `detailEnabled` by composition as the
 * live wrapper now hands it on), read by D-116's tile test reader.
 */
async function drawnTiles(page: StoredShop) {
  const reader = (await import('../../../scripts/shop-tile-links.mjs')) as unknown as {
    tileLinks(html: string, shopPath: string): string[];
    tileCounts(html: string): { tiles: number; openers: number };
  }; // a plain .mjs with no types: the two functions used here
  const input = {
    page,
    pages: [page],
    data: { getItems: () => [], getIntegrationItems: (type: string) => (type === 'stripe' ? PRODUCTS : []), siteData: { name: 'QA scratch-2 site', primary: '#365b99' } },
    isHome: false,
    options: { mode: 'live', emitSectionAnchors: false },
  } as unknown as Parameters<typeof composition.composePage>[0]; // The stored page shape the engine reads, not Templates' declared type.
  const html = renderToStaticMarkup(createElement(SiteRendererProvider, { children: composition.composePage(input) } as never)); // JS leaf import: its props type is not resolved by path.
  return { links: reader.tileLinks(html, '/shop'), ...reader.tileCounts(html) };
}

/** The one `<ProductsPage ... />` (or `<ProductsProvider ...>`) element's attributes in a wrapper's source. */
function elementAttributes(src: string, tag: 'ProductsPage' | 'ProductsProvider'): string {
  const start = src.indexOf(`<${tag}\n`);
  assert.ok(start >= 0, `the wrapper renders <${tag}>`);
  const end = src.indexOf('>', src.indexOf('onProductClick', start));
  assert.ok(end > start, `<${tag}> passes onProductClick, the attribute this reads up to`);
  return src.slice(start, end);
}

test('D-116 read: the shop is served and not turned off, and its Detail pages switch is off', () => {
  assert.equal(isPageTurnedOff(SHOP), false, 'the page itself is live, so the earlier off guard does not answer');
  assert.equal(SHOP.detailPage?.enabled, false, "QA scratch-2's stored switch");
  assert.equal(servesCollectionDetail(SHOP), false, 'no collection arm could serve the id either');
});

test('D-116 read: /shop/<id> answers at the Detail pages guard, after the page checks and before any item read', () => {
  const offGuard = ROUTE.indexOf('if (isPageTurnedOff(pageConfig)) {');
  const detailGuard = ROUTE.indexOf('if (pageConfig.detailPage?.enabled === false) return notFound();');
  // F-TPL-5: the shows read carries the site's storefront set (owner decision 2).
  const firstItemRead = ROUTE.indexOf('getShowsRead(collectionId, ');
  const productRead = ROUTE.indexOf('const { integrationTypes } = collectBindingTargets(pageConfig);');
  assert.ok(offGuard > 0 && detailGuard > 0 && firstItemRead > 0 && productRead > 0, 'every marker is found in the route');
  assert.ok(offGuard < detailGuard, 'the page-off guard runs first');
  assert.ok(detailGuard < firstItemRead && detailGuard < productRead, 'the Detail pages guard answers before any item is read');
});

test('D-116 read ALLOW: the shop section is detail-eligible, so with the switch on its names are products the provider arm serves', () => {
  assert.notEqual(SHOP_BINDING.sectionConfig.detailEligible, false, 'the binding does not opt out');
  assert.equal(readsProviderProduct(SHOP_ON, 'stripe'), true, 'the item is read from the payments provider');
  assert.equal(providerMissIsFinal(SHOP_ON), true, 'and only from it: a miss there is the 404');
});

test('D-116: the engine hands the live Products override detailEnabled false for this shop, true with the switch on or unset', () => {
  const off = productsOverrideProps(SHOP);
  assert.equal(off.length, 1, 'the shop composes one products template');
  assert.equal(off[0].detailEnabled, false);
  assert.equal(off[0].slug, 'shop');
  // Cast: `items` is the engine's ContentItem[] at runtime; only the id is read.
  assert.deepEqual((off[0].items as { id: string }[]).map((i) => i.id), PRODUCTS.map((p) => p.id), 'the tiles it draws are these products');
  assert.equal(productsOverrideProps(SHOP_ON)[0].detailEnabled, true);
  assert.equal(productsOverrideProps(SHOP_UNSET)[0].detailEnabled, true, 'absent means on, as the route reads it');
});

test('D-116 REFUSE: the live monolith wrapper hands the switch on to the engine, never dropping it', () => {
  // The wrapper receives `detailEnabled` (the engine passes it, above) and must
  // pass it on: dropped, the live shop keeps every tile linked to a 404 after
  // the engine learns to draw none.
  assert.match(MONOLITH, /detailEnabled = true,/, 'the wrapper reads the prop, absent meaning on');
  assert.match(elementAttributes(MONOLITH, 'ProductsPage'), /\bdetailEnabled=\{detailEnabled\}/, '<ProductsPage> is given detailEnabled');
});

test('D-116 ALLOW: the coordinated wrapper hands the same switch to the engine provider', () => {
  assert.match(elementAttributes(COORDINATED, 'ProductsProvider'), /\bdetailEnabled=\{shaped\.detailEnabled\}/);
});

// D-116's engine half, re-pinned for engine 1.104.0 (release E row 269, DETAIL-PAGES-OFF-NO-CLICK, owners
// by 2026-12-04T23:21:31Z): with Detail pages off a card opens nothing, neither the item page (a 404) nor
// the in-page view 1.103.2 opened instead, whose Quick view added to the cart from a product view the owner
// turned off. The engine's own shop, drawn for QA scratch-2's page.
test('row 269 REFUSE (engine 1.104.0): with Detail pages off no tile links to /shop/<id> and no tile opens the in-page view', async () => {
  const off = await drawnTiles(SHOP);
  assert.equal(off.tiles, PRODUCTS.length, 'control: the two tiles are drawn');
  assert.deepEqual(off.links, [], 'no tile links to an item page the route answers 404 to');
  assert.equal(off.openers, 0, 'no tile opens the in-page view, so its Quick view never offers Add');
});

test('row 269 ALLOW (engine 1.104.0): with Detail pages on, or never set, every tile links to its item page', async () => {
  for (const page of [SHOP_ON, SHOP_UNSET]) {
    const on = await drawnTiles(page);
    assert.deepEqual(on.links, PRODUCTS.map((p) => `/shop/${p.id}`), JSON.stringify(page.detailPage));
  }
});
