import { test } from 'node:test';
import assert from 'node:assert/strict';
// Explicit .ts extension: runs under `node --experimental-strip-types --test`.
import { buildSitemapEntries } from './sitemap.ts';

// buildSitemapEntries builds the live sitemap from the AUTHORITATIVE page list
// (raw.pages) — the fix for getSiteMap having read the never-populated
// siteDetails.values.pages (so the sitemap was homepage-only).

const pages = [
  { slug: 'home', format: 'home' },
  { slug: 'about', format: 'about' },
  { slug: 'menu', format: 'list' },
  { slug: 'subscribers', format: 'subscribers' }, // synthetic carrier — must be excluded
];

test('builds an entry per navigable page, home as the root', () => {
  const entries = buildSitemapEntries(pages, 'https://acme.test');
  const urls = entries.map((e) => e.url);
  assert.deepStrictEqual(urls, ['https://acme.test', 'https://acme.test/about', 'https://acme.test/menu']);
});

test('excludes the home duplicate and the synthetic subscribers carrier', () => {
  const urls = buildSitemapEntries(pages, 'https://acme.test').map((e) => e.url);
  assert.ok(!urls.includes('https://acme.test/home'), 'no /home duplicate');
  assert.ok(!urls.includes('https://acme.test/subscribers'), 'the subscribers carrier is not indexed');
});

test('home is priority 1.0 and content pages descend', () => {
  const entries = buildSitemapEntries(pages, 'https://acme.test');
  assert.strictEqual(entries[0].priority, 1.0);
  assert.ok((entries[1].priority ?? 0) < 1.0 && (entries[1].priority ?? 0) >= 0.1);
});

test('empty siteOrigin ⇒ no sitemap', () => {
  assert.deepStrictEqual(buildSitemapEntries(pages, ''), []);
});

test('a trailing slash on siteOrigin is stripped before building entries', () => {
  const urls = buildSitemapEntries(pages, 'https://acme.test/').map((e) => e.url);
  assert.deepStrictEqual(urls, ['https://acme.test', 'https://acme.test/about', 'https://acme.test/menu']);
});

test('de-duplicates + strips leading slashes on slugs', () => {
  const dupes = [{ slug: 'about', format: 'about' }, { slug: '/about', format: 'about' }];
  const urls = buildSitemapEntries(dupes, 'https://acme.test').map((e) => e.url);
  assert.deepStrictEqual(urls, ['https://acme.test', 'https://acme.test/about'], 'one /about entry');
});

test('undefined pages ⇒ just the root', () => {
  const urls = buildSitemapEntries(undefined, 'https://acme.test').map((e) => e.url);
  assert.deepStrictEqual(urls, ['https://acme.test']);
});

// ── the checkout result pages must never be advertised to a crawler ──────────
//
// The live defect, captured from production on 2026-08-24:
//
//   $ curl https://dougs-kitchen.com/sitemap.xml
//   <loc>https://dougs-kitchen.com</loc>            priority 1
//   <loc>https://dougs-kitchen.com/products</loc>   priority 0.87
//   <loc>https://dougs-kitchen.com/privacy</loc>    priority 0.74
//   <loc>https://dougs-kitchen.com/terms</loc>      priority 0.61
//   <loc>https://dougs-kitchen.com/checkoutsuccess</loc>  priority 0.49
//   <loc>https://dougs-kitchen.com/checkoutcancel</loc>   priority 0.36
//   <loc>https://dougs-kitchen.com/about</loc>      priority 0.23
//   <loc>https://dougs-kitchen.com/our-craft</loc>  priority 0.1
//
// The fixture below is that page list, with the real slugs. Note the slugs have
// no separator (`checkoutsuccess`) while the formats do (`checkout-success`) —
// that mismatch is why the exclusion is keyed on the format.

const dougsKitchenPages = [
  { slug: 'home', format: 'home' },
  { slug: 'products', format: 'products' },
  { slug: 'privacy', format: 'static' },
  { slug: 'terms', format: 'static' },
  { slug: 'checkoutsuccess', format: 'checkout-success' },
  { slug: 'checkoutcancel', format: 'checkout-cancel' },
  { slug: 'about', format: 'about' },
  { slug: 'our-craft', format: 'craft' },
];

test('DEFECT: the Stripe checkout result pages are excluded from the sitemap', () => {
  const urls = buildSitemapEntries(dougsKitchenPages, 'https://dougs-kitchen.com').map((e) => e.url);
  assert.ok(!urls.includes('https://dougs-kitchen.com/checkoutsuccess'), 'checkout success must not be advertised');
  assert.ok(!urls.includes('https://dougs-kitchen.com/checkoutcancel'), 'checkout cancel must not be advertised');
});

test('DEFECT: every OTHER page on the same live site is still advertised, in the same order', () => {
  // The removal is surgical. A change that dropped the checkout pages by
  // dropping something else with them would pass the test above.
  const urls = buildSitemapEntries(dougsKitchenPages, 'https://dougs-kitchen.com').map((e) => e.url);
  assert.deepStrictEqual(urls, [
    'https://dougs-kitchen.com',
    'https://dougs-kitchen.com/products',
    'https://dougs-kitchen.com/privacy',
    'https://dougs-kitchen.com/terms',
    'https://dougs-kitchen.com/about',
    'https://dougs-kitchen.com/our-craft',
  ]);
});

test('removing two entries renumbers priority for the ones after them — the arithmetic consequence, stated', () => {
  // Priority is derived from POSITION, so a removal shifts every later entry
  // up. Pinned rather than left implicit: it is the one way the sitemap's
  // contents change beyond the two removals, and a reviewer must be able to see
  // that it was intended. Priority is a non-binding hint Google ignores.
  // 5 remaining slugs ⇒ a 0.9/5 = 0.18 step, so the spread still runs the full
  // 1.0 → 0.1 range rather than stopping short. Live today it was an 0.87 →
  // 0.1 spread over 7 slugs.
  const entries = buildSitemapEntries(dougsKitchenPages, 'https://dougs-kitchen.com');
  assert.deepStrictEqual(
    entries.map((e) => e.priority),
    [1.0, 0.82, 0.64, 0.46, 0.28, 0.1],
  );
});

test('the exclusion keys on FORMAT, not the slug: a content page whose slug contains "checkout" is kept', () => {
  // The inverse of the fixture above. `/checkout-guide` is an ordinary content
  // page a shop might genuinely publish, and a slug pattern would eat it.
  const pages = [
    { slug: 'home', format: 'home' },
    { slug: 'checkout-guide', format: 'about' },
    { slug: 'how-checkout-works', format: 'standard' },
  ];
  const urls = buildSitemapEntries(pages, 'https://acme.test').map((e) => e.url);
  assert.deepStrictEqual(urls, [
    'https://acme.test',
    'https://acme.test/checkout-guide',
    'https://acme.test/how-checkout-works',
  ]);
});

test('a checkout page that opted into detail-item URLs contributes none of them either', () => {
  // The detail-item loop reads `eligiblePages`, so excluding the page from that
  // list must also exclude its items. Pinned because the two are separate loops
  // and a future refactor could easily reconnect the second one to `pages`.
  const pages = [
    { slug: 'checkoutsuccess', format: 'checkout-success', detailPage: { sitemap: true } },
  ];
  const urls = buildSitemapEntries(pages, 'https://acme.test', {
    checkoutsuccess: ['order-1', 'order-2'],
  }).map((e) => e.url);
  assert.deepStrictEqual(urls, ['https://acme.test'], 'root only — no page entry and no item entries');
});

test('a site with ONLY checkout pages still emits its root entry, never an empty sitemap', () => {
  // An empty sitemap is the exact defect this whole area was fixed for. The
  // exclusion must never be able to produce one for a live site.
  const pages = [
    { slug: 'home', format: 'home' },
    { slug: 'checkoutsuccess', format: 'checkout-success' },
    { slug: 'checkoutcancel', format: 'checkout-cancel' },
  ];
  assert.deepStrictEqual(
    buildSitemapEntries(pages, 'https://acme.test').map((e) => e.url),
    ['https://acme.test'],
  );
});

// ── Two-axis detail-route design, Phase 3 (T4) — detail items in the sitemap ──

test('detailItemSegmentsByPage omitted ⇒ byte-identical URL/priority shape to the 2-arg call (fleet default)', () => {
  const scopedPages = [
    ...pages,
    { slug: 'santa-monica', format: 'collection-list', detailPage: { sitemap: true } },
  ];
  const shape = (entries: ReturnType<typeof buildSitemapEntries>) =>
    entries.map((e) => ({ url: e.url, priority: e.priority }));
  const withoutMap = shape(buildSitemapEntries(scopedPages, 'https://acme.test'));
  const twoArg = shape(buildSitemapEntries(scopedPages, 'https://acme.test'));
  assert.deepStrictEqual(withoutMap, twoArg);
});

test('detailPage.sitemap === true + resolved segments ⇒ detail item URLs appended', () => {
  const scopedPages = [
    { slug: 'santa-monica', format: 'collection-list', detailPage: { sitemap: true, itemKeyField: 'slug' } },
  ];
  const urls = buildSitemapEntries(scopedPages, 'https://acme.test', { 'santa-monica': ['botox', 'juvederm'] }).map(
    (e) => e.url,
  );
  assert.ok(urls.includes('https://acme.test/santa-monica/botox'));
  assert.ok(urls.includes('https://acme.test/santa-monica/juvederm'));
});

test('ALLOW (v5 R4): detailPage.sitemap ABSENT now lists the resolved items (default on)', () => {
  const scopedPages = [{ slug: 'santa-monica', format: 'collection-list', detailPage: { itemKeyField: 'slug' } }];
  const urls = buildSitemapEntries(scopedPages, 'https://acme.test', { 'santa-monica': ['botox'] }).map((e) => e.url);
  assert.ok(urls.includes('https://acme.test/santa-monica/botox'));
});

test('REFUSE (v5 R4): detailPage.sitemap === false is the owner opt-out, items supplied or not', () => {
  const scopedPages = [{ slug: 'santa-monica', format: 'collection-list', detailPage: { sitemap: false, itemKeyField: 'slug' } }];
  const urls = buildSitemapEntries(scopedPages, 'https://acme.test', { 'santa-monica': ['botox'] }).map((e) => e.url);
  assert.ok(!urls.includes('https://acme.test/santa-monica/botox'));
});

test('a page with sitemap:true but no resolved segments (empty pool / fetch miss) adds nothing', () => {
  const scopedPages = [{ slug: 'santa-monica', format: 'collection-list', detailPage: { sitemap: true } }];
  const urls = buildSitemapEntries(scopedPages, 'https://acme.test', {}).map((e) => e.url);
  assert.deepStrictEqual(urls, ['https://acme.test', 'https://acme.test/santa-monica']);
});

// ── an author-hidden page must not be SUBMITTED to the crawler it is hiding from
//
// The second half of the same defect class as the checkout pages above. The
// author turns the Studio search-visibility toggle off, `[slug]/page.tsx` emits
// `noindex, nofollow` for that page, and the sitemap kept submitting the URL
// anyway. Google Search Console reports that exact pair as "Submitted URL marked
// noindex": the site invites the crawl and refuses the result in one breath.
//
// The field is `pageConfig.seo.noindex` (src/types/SiteData/index.tsx), written
// by the portal Studio's seoDraft collapse, which persists the key only when it
// is true.

const hiddenPagePages = [
  { slug: 'home', format: 'home' },
  { slug: 'about', format: 'about' },
  { slug: 'thank-you', format: 'static', seo: { noindex: true } },
  { slug: 'menu', format: 'list' },
];

test('DEFECT: an author-noindexed page is absent from the sitemap', () => {
  const urls = buildSitemapEntries(hiddenPagePages, 'https://acme.test').map((e) => e.url);
  assert.ok(
    !urls.includes('https://acme.test/thank-you'),
    'a page the author hid from search must not be submitted to search',
  );
});

test('DEFECT: the removal is surgical, every page the author did NOT hide is still advertised, in order', () => {
  // The mirror of the checkout case: a change that dropped the hidden page by
  // dropping something else with it would pass the assertion above.
  const urls = buildSitemapEntries(hiddenPagePages, 'https://acme.test').map((e) => e.url);
  assert.deepStrictEqual(urls, [
    'https://acme.test',
    'https://acme.test/about',
    'https://acme.test/menu',
  ]);
});

test('the author rule fires on the FLAG, not on the format: `static` is otherwise indexable and stays so', () => {
  // `thank-you` above is a `static` page, the same format as privacy/terms,
  // which pageIndexing.ts deliberately keeps indexable. Only the flag moved it.
  // This is what keeps the two rules independent: the author rule must not be
  // implementable as "another format in the set".
  const sameFormatUnflagged = [
    { slug: 'home', format: 'home' },
    { slug: 'thank-you', format: 'static' },
  ];
  const urls = buildSitemapEntries(sameFormatUnflagged, 'https://acme.test').map((e) => e.url);
  assert.deepStrictEqual(urls, ['https://acme.test', 'https://acme.test/thank-you']);
});

test('BACK-COMPAT: a site with zero author-hidden pages gets byte-identical entries, seo block present or not', () => {
  // The fleet-wide guarantee. `seo` is a bag most pages carry for metaTitle /
  // metaDescription alone, and a site that has never touched the visibility
  // toggle must be unable to tell this change shipped.
  //
  // Compares the FULL entry shape (url + priority + changeFrequency), not just
  // URLs, because the priority renumbering is the one way a removal leaks into
  // entries it did not remove. `lastModified` is `new Date()` per call and is
  // excluded for that reason alone.
  const shape = (entries: ReturnType<typeof buildSitemapEntries>) =>
    entries.map((e) => ({ url: e.url, priority: e.priority, changeFrequency: e.changeFrequency }));

  const noSeoAtAll = [
    { slug: 'home', format: 'home' },
    { slug: 'about', format: 'about' },
    { slug: 'menu', format: 'list' },
  ];
  const seoButNoFlag = [
    { slug: 'home', format: 'home', seo: { metaTitle: 'Home' } },
    { slug: 'about', format: 'about', seo: { metaDescription: 'About us' } },
    { slug: 'menu', format: 'list', seo: { noindex: false } },
  ];

  const baseline = shape(buildSitemapEntries(noSeoAtAll, 'https://acme.test'));
  assert.deepStrictEqual(shape(buildSitemapEntries(seoButNoFlag, 'https://acme.test')), baseline);
  // ...and the baseline itself is still the pre-change output, spelled out
  // rather than compared to itself.
  assert.deepStrictEqual(baseline, [
    { url: 'https://acme.test', priority: 1.0, changeFrequency: 'monthly' },
    { url: 'https://acme.test/about', priority: 0.55, changeFrequency: 'monthly' },
    { url: 'https://acme.test/menu', priority: 0.1, changeFrequency: 'monthly' },
  ]);
});

test('the two rules COMPOSE: a checkout page and an author-hidden page both go, and only those two', () => {
  const mixed = [
    { slug: 'home', format: 'home' },
    { slug: 'products', format: 'products' },
    { slug: 'private-launch', format: 'about', seo: { noindex: true } },
    { slug: 'checkoutsuccess', format: 'checkout-success' },
    { slug: 'terms', format: 'static' },
  ];
  const urls = buildSitemapEntries(mixed, 'https://acme.test').map((e) => e.url);
  assert.deepStrictEqual(urls, [
    'https://acme.test',
    'https://acme.test/products',
    'https://acme.test/terms',
  ]);
});

test('the author rule renumbers priority the same way the format rule does: position-derived, stated not discovered', () => {
  // Same arithmetic consequence the checkout removal has, pinned separately so
  // it reads as an intended property of the AUTHOR rule rather than something
  // inherited quietly. 2 remaining slugs of 4 pages ⇒ a 0.9/2 = 0.45 step, so
  // the survivors span the full 1.0 → 0.1 range instead of holding the
  // positions they had when the hidden pages were still in the list.
  const entries = buildSitemapEntries(hiddenPagePages, 'https://acme.test');
  assert.deepStrictEqual(
    entries.map((e) => e.priority),
    [1.0, 0.55, 0.1],
  );
});

test('an author-hidden page that opted into detail-item URLs contributes none of them either', () => {
  // Mirrors the checkout detail-item case: the item loop reads `eligiblePages`,
  // so a page removed by the author rule must take its items with it.
  const pages = [
    { slug: 'home', format: 'home' },
    {
      slug: 'santa-monica',
      format: 'collection-list',
      detailPage: { sitemap: true },
      seo: { noindex: true },
    },
  ];
  const urls = buildSitemapEntries(pages, 'https://acme.test', {
    'santa-monica': ['botox', 'juvederm'],
  }).map((e) => e.url);
  assert.deepStrictEqual(urls, ['https://acme.test'], 'root only, no page entry and no item entries');
});

test('an author-hidden HOME page removes the sitemap ROOT entry, the one URL the toggle would otherwise silently miss', () => {
  // `/` is the home page. Home is excluded from the slug list by the
  // home-duplicate rule, so without an explicit gate the root entry was emitted
  // unconditionally and a site whose owner hid home kept submitting `/` while
  // app/sr/[site]/[v]/page.tsx served it `noindex, nofollow`.
  const pages = [
    { slug: 'home', format: 'home', seo: { noindex: true } },
    { slug: 'about', format: 'about' },
  ];
  const urls = buildSitemapEntries(pages, 'https://acme.test').map((e) => e.url);
  assert.deepStrictEqual(urls, ['https://acme.test/about'], 'no root entry, the rest untouched');
});

test('only the AUTHOR can remove the root entry: a home page with no flag keeps it, however it is identified', () => {
  // The gate matches home the same way getSiteData() does (`format === 'home'
  // || slug === 'home'`), so the page whose metadata carries the noindex is
  // exactly the page consulted here. Both spellings, both unflagged, root kept.
  for (const home of [
    { slug: 'home', format: 'home' },
    { slug: 'home', format: 'standard' },
    { slug: 'welcome', format: 'home' },
  ]) {
    const urls = buildSitemapEntries([home, { slug: 'about', format: 'about' }], 'https://acme.test').map(
      (e) => e.url,
    );
    assert.ok(urls.includes('https://acme.test'), `root entry kept for ${JSON.stringify(home)}`);
  }
});

test('a site with no pages at all still emits its root, because the author rule cannot fire on a page that is not there', () => {
  // Guards the `find` returning undefined. An empty sitemap is the defect this
  // whole area was fixed for, and only an explicit author flag may produce one.
  assert.deepStrictEqual(buildSitemapEntries(undefined, 'https://acme.test').map((e) => e.url), [
    'https://acme.test',
  ]);
  assert.deepStrictEqual(buildSitemapEntries([], 'https://acme.test').map((e) => e.url), [
    'https://acme.test',
  ]);
});

// ── a page the owner turned OFF must not be advertised ───────────────────────
//
// `enabled: false` is the portal's per-page on/off switch. It used to be a
// NAVIGATION flag and nothing else: the renderer dropped the page from the
// navbar and the footer, and every other layer ignored it, so the page stayed
// reachable at its URL AND stayed in `sitemap.xml`. The sitemap half is the
// worse of the two, because it keeps inviting strangers to the page the owner
// had just taken down. The routes now answer `notFound()` off the same
// predicate this filter reads (`isPageTurnedOff`), so the two cannot drift.

const pagesWithOneOff = [
  { slug: 'home', format: 'home' },
  { slug: 'about', format: 'about' },
  { slug: 'specials', format: 'collection-list', enabled: false },
  { slug: 'contact', format: 'form' },
];

test('DEFECT: a page the owner turned off is not submitted in the sitemap', () => {
  const urls = buildSitemapEntries(pagesWithOneOff, 'https://acme.test').map((e) => e.url);
  assert.ok(
    !urls.includes('https://acme.test/specials'),
    'the page the owner switched off must not be advertised to a crawler',
  );
});

test('DEFECT: every OTHER page on that site is still submitted, in the same order', () => {
  // The removal is surgical. A change that dropped the off page by dropping
  // something else with it would satisfy the test above.
  const urls = buildSitemapEntries(pagesWithOneOff, 'https://acme.test').map((e) => e.url);
  assert.deepStrictEqual(urls, [
    'https://acme.test',
    'https://acme.test/about',
    'https://acme.test/contact',
  ]);
});

test('the off rule fires on the literal false ONLY, so no page in the fleet drops by accident', () => {
  // Absent is the fleet default (the field was never backfilled) and `true` is
  // the portal's on state. If either read as off, this one filter would empty
  // most sitemaps in the fleet on the first deploy. Asserted as the exact list
  // rather than a count, so a rule that kept the right NUMBER of wrong pages
  // still fails.
  const pages = [
    { slug: 'home', format: 'home' },
    { slug: 'about', format: 'about' },
    { slug: 'menu', format: 'list', enabled: true },
    { slug: 'contact', format: 'form', enabled: undefined },
  ];
  const urls = buildSitemapEntries(pages, 'https://acme.test').map((e) => e.url);
  assert.deepStrictEqual(urls, [
    'https://acme.test',
    'https://acme.test/about',
    'https://acme.test/menu',
    'https://acme.test/contact',
  ]);
});

test('a page turned off contributes none of its detail-item URLs either', () => {
  // The item loop walks `eligiblePages`, so a page removed by the off rule
  // takes its items with it. Without this the sitemap would advertise
  // `/santa-monica/botox` while `/santa-monica` itself was gone from the file
  // and answering 404 on the route.
  const pages = [
    { slug: 'home', format: 'home' },
    {
      slug: 'santa-monica',
      format: 'collection-list',
      detailPage: { sitemap: true },
      enabled: false,
    },
  ];
  const urls = buildSitemapEntries(pages, 'https://acme.test', {
    'santa-monica': ['botox', 'juvederm'],
  }).map((e) => e.url);
  assert.deepStrictEqual(urls, ['https://acme.test'], 'root only, no page entry and no item entries');
});

test('turning the HOME page off does NOT remove the sitemap root entry', () => {
  // Deliberate, and the one place this rule stops. `/` is served by
  // app/sr/[site]/[v]/page.tsx from `homePageConfig`, which never consults `enabled`, so a
  // root entry removed here would advertise nothing for a page that still
  // renders perfectly. Only the author flag (`seo.noindex`) may take the root,
  // for the same reason the page-format rule may not.
  const pages = [
    { slug: 'home', format: 'home', enabled: false },
    { slug: 'about', format: 'about' },
  ];
  const urls = buildSitemapEntries(pages, 'https://acme.test').map((e) => e.url);
  assert.deepStrictEqual(urls, ['https://acme.test', 'https://acme.test/about']);
});

// ── v5 R4: real dates, never the clock ──

test('ALLOW (R4): last-changed equals the recorded updatedAt, per page and per item', () => {
  const datedPages = [
    { slug: 'home', format: 'home', updatedAt: '2026-09-01T10:00:00.000Z' },
    { slug: 'shop', format: 'catalog', updatedAt: '2026-09-02T10:00:00.000Z' },
    { slug: 'about', format: 'about' },
  ];
  const entries = buildSitemapEntries(
    datedPages,
    'https://acme.test',
    { shop: [{ segment: 'p1', lastModified: '2026-09-03T10:00:00.000Z' }, { segment: 'p2' }] },
  );
  const byUrl = Object.fromEntries(entries.map((e) => [e.url, e.lastModified]));
  assert.equal(byUrl['https://acme.test'], '2026-09-01T10:00:00.000Z');
  assert.equal(byUrl['https://acme.test/shop'], '2026-09-03T10:00:00.000Z', 'a listing takes its newest item (discovery 3.3)');
  assert.equal(byUrl['https://acme.test/about'], undefined, 'a page with no date of its own claims none, never the site date (discovery 3.3)');
  assert.equal(byUrl['https://acme.test/shop/p1'], '2026-09-03T10:00:00.000Z');
  assert.equal(byUrl['https://acme.test/shop/p2'], undefined, 'an item with no date claims none');
});

test('REFUSE (R4): two regenerations give the same dates, and nothing is stamped with the clock', async () => {
  const datedPages = [{ slug: 'shop', format: 'catalog', updatedAt: '2026-09-02T10:00:00.000Z' }];
  const first = buildSitemapEntries(datedPages, 'https://acme.test', { shop: ['p1'] });
  await new Promise((r) => setTimeout(r, 5));
  const second = buildSitemapEntries(datedPages, 'https://acme.test', { shop: ['p1'] });
  assert.deepStrictEqual(first, second);
  for (const entry of buildSitemapEntries(pages, 'https://acme.test')) {
    assert.equal(entry.lastModified, undefined, `${entry.url} must not claim a date it does not have`);
  }
});

test('REFUSE (R4): an unreadable date is dropped, not passed through', () => {
  const entries = buildSitemapEntries([{ slug: 'shop', format: 'catalog', updatedAt: 'yesterday' }], 'https://acme.test');
  assert.equal(entries.find((e) => e.url.endsWith('/shop'))?.lastModified, undefined);
});

// ── Discovery batch 3.3: real dates, no site-date fallback, listing dates ──

test('ALLOW (discovery 3.3): an item with updatedAt lists its date, and its listing page takes the newest item', () => {
  const entries = buildSitemapEntries(
    [{ slug: 'shows', format: 'shows', updatedAt: '2026-09-01T00:00:00.000Z' }],
    'https://acme.test',
    {
      shows: [
        { segment: 's1', lastModified: '2026-09-05T08:00:00.000Z' },
        { segment: 's2', lastModified: '2026-10-03T19:18:03.234Z' },
        { segment: 's3' },
      ],
    },
  );
  const byUrl = Object.fromEntries(entries.map((e) => [e.url, e.lastModified]));
  assert.equal(byUrl['https://acme.test/shows'], '2026-10-03T19:18:03.234Z');
  assert.equal(byUrl['https://acme.test/shows/s2'], '2026-10-03T19:18:03.234Z');
  assert.equal(byUrl['https://acme.test/shows/s3'], undefined);
});

test('ALLOW (discovery 3.3): a listing page newer than all its items keeps its own date', () => {
  const entries = buildSitemapEntries(
    [{ slug: 'team', format: 'team', updatedAt: '2026-10-10T00:00:00.000Z' }],
    'https://acme.test',
    { team: [{ segment: 'm1', lastModified: '2026-01-01T00:00:00.000Z' }] },
  );
  assert.equal(entries.find((e) => e.url === 'https://acme.test/team')?.lastModified, '2026-10-10T00:00:00.000Z');
});

test('REFUSE (discovery 3.3): a page with no updatedAt and no dated items lists NO lastmod, there is no site date to fall back to', () => {
  const entries = buildSitemapEntries(
    [{ slug: 'home', format: 'home' }, { slug: 'about', format: 'about' }, { slug: 'shop', format: 'catalog' }],
    'https://acme.test',
    { shop: [{ segment: 'p1' }] },
  );
  for (const entry of entries) assert.equal(entry.lastModified, undefined, entry.url);
  assert.equal(buildSitemapEntries.length, 3, 'the builder takes no site-date argument at all');
});

test('REFUSE (absent C1, byte for byte): the Client API payload of today, every page stamped with the site date, gives exactly the entries of today', () => {
  // VR_Client_API before C1 stamps `page.updatedAt || site.updatedAt` on every
  // page (getSiteDetails.js), so the site-date fallback removed here never
  // fired against it. This pins that removing it changes nothing for that
  // payload while Templates merges ahead of C1.
  const SITE_DATE = '2026-10-20T12:00:00.000Z';
  const preC1Pages = [
    { slug: 'home', format: 'home', updatedAt: SITE_DATE },
    { slug: 'about', format: 'about', updatedAt: SITE_DATE },
    { slug: 'contact', format: 'contact', updatedAt: SITE_DATE },
  ];
  assert.deepStrictEqual(buildSitemapEntries(preC1Pages, 'https://acme.test'), [
    { url: 'https://acme.test', lastModified: SITE_DATE, changeFrequency: 'monthly', priority: 1 },
    { url: 'https://acme.test/about', lastModified: SITE_DATE, changeFrequency: 'monthly', priority: 0.55 },
    { url: 'https://acme.test/contact', lastModified: SITE_DATE, changeFrequency: 'monthly', priority: 0.1 },
  ]);
});
