/**
 * D-116's end-to-end tile test (`scripts/shop-tile-links.mjs`): its pure parts,
 * fed tiles in the engine's own markup (QA scratch-2's Vitrine `/shop` before
 * and after 1.103.2, and a standard card with Detail pages on, as the affected
 * sites diff served them), so a PASS can fail. Namespace import, exports
 * asserted first.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as tiles from './shop-tile-links.mjs';

/** A Vitrine tile at 1.103.1: its name links to the item page. */
const vitrineLinked = (id) => `<article class="vr-offer-tile" data-vivreal-role="offer-tile" data-vivreal-item-id="${id}" data-offer-state="flat"><div><img alt="x"/></div><button type="button">Add to cart</button><div><a href="/shop/${id}"><span>QA TEST ${id}</span></a></div></article>`;
/** The same tile at 1.103.2 on a shop with Detail pages off: no link; the tile itself opens the in-page view. */
const vitrineOpener = (id) => `<article class="vr-offer-tile" data-vivreal-role="offer-tile" data-vivreal-item-id="${id}" data-offer-state="flat" role="link" tabindex="0"><div><img alt="x"/></div><button type="button">Add to cart</button><div><span>QA TEST ${id}</span></div></article>`;
/** A standard card with Detail pages on: its name links to the product page. */
const standardCard = (id) => `<div data-vivreal-role="product"><div><a style="color:inherit" href="/products/${id}">Muffins<span aria-hidden="true"></span></a></div></div>`;
/** A standard card with Detail pages off at 1.103.2: the name is text, an overlay button opens the in-page view. */
const standardOpener = (id) => `<div data-vivreal-role="product"><span aria-hidden="true">Muffins</span><button type="button" data-vivreal-tile-open="" aria-label="Muffins ${id}"></button></div>`;
/** The Vitrine tile at 1.104.0 with Detail pages off (row 269): a plain article, no link, no opener. */
const vitrinePlain = (id) => `<article class="vr-offer-tile" data-vivreal-role="offer-tile" data-vivreal-item-id="${id}" data-offer-state="flat"><div><img alt="x"/></div><button type="button">Add to cart</button><div><span>QA TEST ${id}</span></div></article>`;
/** A standard card at 1.104.0 with Detail pages off: the name is text and nothing opens. */
const standardPlain = () => `<div data-vivreal-role="product"><span aria-hidden="true">Muffins</span></div>`;

const page = (...cards) => `<html><body><nav><a href="/shop">Shop</a><a href="/about">About</a></nav><main>${cards.join('')}</main><footer><a href="/shop/not-a-tile">x</a></footer></body></html>`;

test('the reader takes only links inside tiles, one segment under the shop, without repeats', () => {
  assert.equal(typeof tiles.tileLinks, 'function', 'tileLinks is exported');
  const html = page(vitrineLinked('a1'), vitrineLinked('a2'), vitrineLinked('a1'));
  assert.deepEqual(tiles.tileLinks(html, '/shop'), ['/shop/a1', '/shop/a2'], 'the footer link is not a tile link');
  assert.deepEqual(tiles.tileLinks(page(standardCard('p1')), '/products'), ['/products/p1']);
  assert.deepEqual(tiles.tileCounts(page(vitrineLinked('a1'), vitrineOpener('a2'), standardOpener('p1'))), { tiles: 3, openers: 2 });
});

test('D-116 REFUSE: a tile linking to an address that answers 404 fails (QA scratch-2 at 1.103.1)', () => {
  assert.equal(typeof tiles.shopVerdict, 'function', 'shopVerdict is exported');
  const html = page(...['a1', 'a2', 'a3'].map(vitrineLinked));
  const links = tiles.tileLinks(html, '/shop').map((href) => ({ href, status: 404 }));
  const failures = tiles.shopVerdict({ shopPath: '/shop', mode: 'off', pageStatus: 200, counts: tiles.tileCounts(html), links });
  assert.equal(failures.filter((f) => /answers 404/.test(f)).length, 3, 'each 404 named');
  assert.ok(failures.some((f) => /still draws 3 tile link/.test(f)));
  // Even on a shop meant to have item pages, a 404 link fails.
  assert.match(tiles.shopVerdict({ shopPath: '/shop', mode: 'on', pageStatus: 200, counts: { tiles: 1, openers: 0 }, links: [{ href: '/shop/a1', status: 404 }] }).join(' '), /answers 404/);
});

test('row 269 ALLOW: Detail pages off at engine 1.104.0: no tile link and no tile opens anything', () => {
  assert.equal(typeof tiles.shopVerdict, 'function', 'shopVerdict is exported');
  const html = page(...['a1', 'a2'].map(vitrinePlain), standardPlain());
  assert.deepEqual(tiles.tileCounts(html), { tiles: 3, openers: 0 }, 'control: three tiles read');
  assert.deepEqual(tiles.shopVerdict({ shopPath: '/shop', mode: 'off', pageStatus: 200, counts: tiles.tileCounts(html), links: [] }), []);
});

test("row 269 REFUSE: Detail pages off with 1.103.2's in-page opener fails (its Quick view added to the cart)", () => {
  const html = page(...['a1', 'a2'].map(vitrineOpener), standardOpener('p1'));
  assert.match(tiles.shopVerdict({ shopPath: '/shop', mode: 'off', pageStatus: 200, counts: tiles.tileCounts(html), links: [] }).join(' '), /3 of 3 tiles still open the in-page view/);
  // One opener among plain tiles is enough to fail.
  const mixed = page(vitrinePlain('a1'), standardOpener('p1'));
  assert.match(tiles.shopVerdict({ shopPath: '/shop', mode: 'off', pageStatus: 200, counts: tiles.tileCounts(mixed), links: [] }).join(' '), /1 of 2 tiles still open/);
});

test('D-116 ALLOW: Detail pages on: every tile link opens its product page (200); none at all fails', () => {
  const html = page(standardCard('p1'), standardCard('p2'));
  const ok = tiles.tileLinks(html, '/products').map((href) => ({ href, status: 200 }));
  assert.deepEqual(tiles.shopVerdict({ shopPath: '/products', mode: 'on', pageStatus: 200, counts: tiles.tileCounts(html), links: ok }), []);
  assert.match(tiles.shopVerdict({ shopPath: '/products', mode: 'on', pageStatus: 200, counts: tiles.tileCounts(html), links: [] }).join(' '), /draws no tile link/);
  assert.match(tiles.shopVerdict({ shopPath: '/products', mode: 'on', pageStatus: 200, counts: tiles.tileCounts(html), links: [{ href: '/products/p1', status: 500 }] }).join(' '), /answers 500, not its product page/);
});

test('control: a page with no tile, or one that did not answer, fails rather than passing on nothing', () => {
  assert.match(tiles.shopVerdict({ shopPath: '/shop', mode: 'off', pageStatus: 200, counts: { tiles: 0, openers: 0 }, links: [] }).join(' '), /draws no tile/);
  assert.match(tiles.shopVerdict({ shopPath: '/shop', mode: 'off', pageStatus: 500, counts: { tiles: 0, openers: 0 }, links: [] }).join(' '), /answered 500/);
});
