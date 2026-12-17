import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register as registerLoader } from 'node:module';

/**
 * F-TPL-5 through the REAL page reader (main-thread call TPL-FLOOR-STOREFRONT-OPTOUT, owner
 * decision 2: products and prices stay out of the floor). `buildPageContext`, the real collection
 * reader, the real storefront decision (`../floor/storefrontRead.ts` over the real binding reader)
 * and the real seam and site floor (in-memory store); only the Client API is faked, through the
 * page-context loader's client stand-in, whose keep step mirrors `client.ts` (pinned by source in
 * `../floor/storefrontCollections.test.ts`). Ids are invented.
 */
registerLoader(new URL('./testSupport/pageContextLoader.mjs', import.meta.url).href);

const { configureClientStub } = await import('./testSupport/clientStub.mjs');
const { buildPageContext } = await import('./buildPageContext.ts');
const { floorHarness } = await import('../floor/testSupport.ts');

const SITE = 'd4'.repeat(12);
const RESALE = 'resale-rack';
const JOURNAL = 'journal';
const listKey = (id: string) => `/tenant/collectionObjects?limit=100&collectionId=${id}`;

const binding = (collectionId: string) => ({
  id: `blk_${collectionId}`,
  type: { kind: 'page-template', dispatchId: 'collection' },
  order: 0,
  enabled: true,
  config: { bindings: [{ collectionId, displayAs: 'grid', role: 'primary' }] },
});

/** The resale shop: a `products` page whose items are a collection. */
const SHOP = {
  slug: 'shop',
  name: 'Shop',
  format: 'products',
  detailPage: { itemCollectionId: RESALE },
  blocks: [{ id: 'blk_shop_hero', type: { kind: 'home-section', dispatchId: 'hero' }, order: 0, enabled: true }],
};
/** The home page shows the newest rack items and the journal: two lists, one of them sold. */
const HOME = { slug: 'home', name: 'Home', format: 'standard', blocks: [binding(RESALE), { ...binding(JOURNAL), id: 'blk_j', order: 1 }] };
const JOURNAL_PAGE = { slug: 'journal', name: 'Journal', format: 'standard', blocks: [binding(JOURNAL)] };

type AnyPage = Parameters<typeof buildPageContext>[0]['page'];
const contextFor = (page: unknown, pages: unknown[]) =>
  buildPageContext({ siteData: { pageConfigs: pages } as never, page: page as AnyPage, isHome: false });

const ROWS: Record<string, unknown> = {
  [RESALE]: { items: [{ _id: 'r1', objectValue: { title: 'Wool coat', price: 4200 } }], totalCount: 1, richTextImageUrls: {} },
  [JOURNAL]: { items: [{ _id: 'j1', objectValue: { title: 'Spring hours' } }], totalCount: 1, richTextImageUrls: {} },
};

function upstream(down: boolean) {
  const requests: string[] = [];
  const api = (path: string) => {
    requests.push(path);
    if (down) throw new Error('503 from the fake Client API');
    const id = new URLSearchParams(path.split('?')[1]).get('collectionId') ?? '';
    return ROWS[id] ?? { items: [], totalCount: 0, richTextImageUrls: {} };
  };
  return { requests, api };
}

test('ALLOW: a non-product list read is kept, then served from the floor on a failed read', async () => {
  const h = floorHarness({ siteId: SITE });
  configureClientStub({ api: upstream(false).api, floor: h.floor });
  await contextFor(JOURNAL_PAGE, [SHOP, JOURNAL_PAGE]);
  assert.equal(h.puts.length, 1, 'the journal list is kept');

  configureClientStub({ api: upstream(true).api, floor: h.floor });
  const down = await contextFor(JOURNAL_PAGE, [SHOP, JOURNAL_PAGE]);
  assert.equal(down.input.data.getItems(JOURNAL).length, 1, 'the floor copy renders');
  assert.equal(down.listReadFailed, false);
});

test('REFUSE: a resale shop\'s storefront collection read is never written to the floor, on any page that reads it', async () => {
  const h = floorHarness({ siteId: SITE });
  configureClientStub({ api: upstream(false).api, floor: h.floor });
  const ctx = await contextFor(HOME, [SHOP, HOME]);
  assert.equal(ctx.input.data.getItems(RESALE).length, 1, 'the live rack renders');
  const keptKeys = [...h.held.keys()];
  assert.equal(keptKeys.length, 1, `only the journal is kept: ${keptKeys.join(', ')}`);
  assert.ok(keptKeys[0].endsWith(listKey(JOURNAL)));
  assert.ok(!keptKeys.some((k) => k.includes(RESALE)), 'no rack row or price is kept');
});

test('REFUSE: a failed storefront read answers the page\'s error state, never a floor copy', async () => {
  // A copy held under the rack's own key (as an older server could have left) is never served.
  const h = floorHarness({ siteId: SITE, kept: { [listKey(RESALE)]: ROWS[RESALE], [listKey(JOURNAL)]: ROWS[JOURNAL] } });
  configureClientStub({ api: upstream(true).api, floor: h.floor });
  const ctx = await contextFor(HOME, [SHOP, HOME]);
  assert.equal(ctx.input.data.getItems(RESALE).length, 0, 'the rack is not drawn from the floor');
  assert.equal(ctx.listReadFailed, true, 'the page sees a failed list read: its error state');
  assert.ok(!h.gets.some((k) => k.includes(RESALE)), 'the floor is never asked for the rack');
  assert.equal(ctx.input.data.getItems(JOURNAL).length, 1, 'control: the journal on the same page is served from the floor');
});
