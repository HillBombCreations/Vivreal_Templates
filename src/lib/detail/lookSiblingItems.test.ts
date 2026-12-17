/**
 * Release E, F916, then TPL-7 (walk D-W2-31; TPL7-PER-LOOK): the item page sends a look's product page
 * only the sibling fields that look reads. F916 sent the whole collection to every look, so 19 of 19
 * siblings rode the HTML and the RSC payload with their media keys and fields, while most looks read
 * none.
 *
 * The engine's own readers run for real, by dist path (its root entry imports `next/link`): the venue
 * looks' `seasonsFromItems` and Butter & Bloom's `tintCategoryOrder`, each over the whole list and over
 * the trimmed one. The engine's look list and the look pages that read siblings are read from its
 * dist, so an engine bump that adds a look, or teaches a look to read siblings, fails here. That the
 * route's wiring stays server-safe is `serverEngineCalls.test.ts` (D-W2-15).
 *
 * A namespace import, so at a base where `lookSiblingItems` took a boolean each row fails on its own
 * assertion rather than the file failing to load.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ContentItem } from '@hillbombcreations/site-renderer';
import { PRODUCT_PAGE_SHELL_IDS } from '../../../node_modules/@hillbombcreations/site-renderer/dist/DetailPage/productPageShellIds.js';
import { seasonsFromItems } from '../../../node_modules/@hillbombcreations/site-renderer/dist/PageTemplates/Products/looks/venue/venueBehaviour.js';
import { butterBloomTint, tintCategoryOrder } from '../../../node_modules/@hillbombcreations/site-renderer/dist/PageTemplates/Products/looks/bakery/ButterBloomStorefront.js';
import * as siblings from './lookSiblingItems.ts';
import { stripComments } from '../source/stripComments.ts';

const LOOKS_DIST = fileURLToPath(new URL('../../../node_modules/@hillbombcreations/site-renderer/dist/PageTemplates/Products/looks/', import.meta.url));

type Trim = (shell: unknown, items: readonly ContentItem[]) => ContentItem[] | undefined;
const trim = siblings.lookSiblingItems as unknown as Trim; // the per-look signature this row adds
const needs = (siblings as Record<string, unknown>).LOOK_SIBLING_NEEDS as Record<string, string> | undefined; // the table this row adds

const MEDIA = { mediaKeys: ['photos/hall.jpg'], mediaFields: { image: { currentFile: { source: 'https://media.example.test/hall.jpg?Signature=x' } } } };

/** A venue's whole collection: every shelf, with the media fields the walk saw riding along. */
const VENUE_ITEMS: ContentItem[] = [
  { id: 'season-peak', title: 'Peak season', source: 'collection', imageUrl: 'https://media.example.test/peak.jpg', raw: { shelf: 'Seasons', name: 'Peak', period: 'May - October', rates: ['Fri - Sat: $6,500', 'Sun - Thu: $4,000'], minimum: '120 guest minimum on Saturdays', highlighted: true, note: 'Our busiest months', ...MEDIA } },
  { id: 'season-winter', title: 'Winter', source: 'collection', raw: { shelf: 'seasons', months: [12, 1, 2], rates: 'Any day: $2,500', minimumGuests: 40, minimumDay: 'Saturday', ...MEDIA } },
  { id: 'season-by-rates', title: 'Shoulder', source: 'collection', raw: { rates: ['Weekdays: $3,000'], period: 'March - April', ...MEDIA } },
  { id: 'season-odd-shelf', title: 'Holiday', source: 'collection', raw: { shelf: 'Seasonal', rates: ['December: $8,000'], ...MEDIA } },
  { id: 'space-hall', title: 'Great Hall', source: 'collection', raw: { shelf: 'Spaces', seatedMax: 200, rates: ['Hall fee: $1,000'], ...MEDIA } },
  { id: 'space-lawn', title: 'Lawn', source: 'collection', raw: { standingMax: 300, ...MEDIA } },
  { id: 'menu-dinner', title: 'Dinner', source: 'collection', raw: { shelf: 'Menus', price: '$95', ...MEDIA } },
  { id: 'addon-bar', title: 'Bar package', source: 'collection', raw: { price: '$30', ...MEDIA } },
];

/** A bakery's whole collection: three categories, one item with none. */
const BAKERY_ITEMS: ContentItem[] = [
  { id: 'bake-1', title: 'Rose cake', source: 'collection', raw: { category: 'Cakes', tint: '#f3c', ...MEDIA } },
  { id: 'bake-2', title: 'Lemon tart', source: 'collection', raw: { category: ['Tarts', 'Seasonal'], ...MEDIA } },
  { id: 'bake-3', title: 'Plain loaf', source: 'collection', raw: { ...MEDIA } },
  { id: 'bake-4', title: 'Fig tart', source: 'collection', raw: { category: ' Tarts ', ...MEDIA } },
];

const VENUE_LOOKS = ['fernbrook-gardens-storefront', 'roosevelt-mercantile-storefront', 'windward-house-storefront'];

test('control: the engine lists 20 looks and the trimmed table is keyed by exactly those', () => {
  assert.equal(PRODUCT_PAGE_SHELL_IDS.length, 20);
  assert.ok(needs, 'LOOK_SIBLING_NEEDS is exported');
  assert.deepEqual(Object.keys(needs!).sort(), [...PRODUCT_PAGE_SHELL_IDS].sort());
});

test("TPL-7 control: the engine's look pages that read siblings are exactly the four the table sends any to", () => {
  const readers: string[] = [];
  for (const entry of fs.readdirSync(LOOKS_DIST, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('ProductPage.js')) continue;
    const code = stripComments(fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8'));
    if (code.includes('collectionItems')) readers.push(entry.name.replace(/\.js$/, ''));
  }
  assert.ok(readers.length > 0, 'control: the scan finds look pages that read siblings');
  assert.deepEqual(readers.sort(), ['ButterBloomProductPage', 'FernbrookGardensProductPage', 'RooseveltMercantileProductPage', 'WindwardHouseProductPage']);
  const sending = Object.entries(needs ?? {}).filter(([, need]) => need !== 'none').map(([shell]) => shell).sort();
  assert.deepEqual(sending, ['butter-bloom-storefront', ...VENUE_LOOKS].sort());
});

test("TPL-7 REFUSE: a look that reads no sibling (Marquee, Plainsong, every other) gets nothing", () => {
  for (const shell of PRODUCT_PAGE_SHELL_IDS) {
    if (shell === 'butter-bloom-storefront' || VENUE_LOOKS.includes(shell)) continue;
    assert.equal(trim(shell, [...VENUE_ITEMS, ...BAKERY_ITEMS]), undefined, shell);
  }
});

test('TPL-7 REFUSE: a standard product page, an unknown shell or a prototype key gets nothing', () => {
  for (const shell of [undefined, null, '', 'not-a-look', 'Marquee-Storefront', 'constructor', '__proto__', 'toString', 42]) {
    assert.equal(trim(shell, VENUE_ITEMS), undefined, String(shell));
  }
});

test("TPL-7 REFUSE: a venue page's list carries no item outside the Seasons shelf, no id and no media field", () => {
  for (const shell of VENUE_LOOKS) {
    const sent = trim(shell, VENUE_ITEMS) ?? [];
    assert.deepEqual(sent.map((item) => item.title), ['Peak season', 'Winter', 'Shoulder', 'Holiday'], shell);
    const wire = JSON.stringify(sent);
    for (const word of ['mediaKeys', 'mediaFields', 'imageUrl', 'Signature', 'seatedMax', 'standingMax', 'price']) {
      assert.ok(!wire.includes(word), `${shell}: ${word} crossed`);
    }
    assert.ok(sent.every((item) => item.id === ''), `${shell}: no sibling id`);
  }
});

test('TPL-7 ALLOW: a Windward House product page draws the same seasons and rates as from the whole list', () => {
  for (const shell of VENUE_LOOKS) {
    const whole = seasonsFromItems(VENUE_ITEMS);
    assert.equal(whole.length, 4, 'control: the fixture holds four seasons');
    assert.ok(whole[0].rates.length === 2 && whole[1].months?.length === 3 && whole[1].minimumGuests === 40, 'control: the season fields are read');
    assert.deepEqual(seasonsFromItems(trim(shell, VENUE_ITEMS) ?? []), whole, shell);
  }
});

test("TPL-7 ALLOW: a Butter & Bloom product page's tint is unchanged, with at least two categories", () => {
  const whole = tintCategoryOrder(BAKERY_ITEMS);
  assert.ok(whole.length >= 2, `control: ${whole.join(', ')}`);
  const sent = trim('butter-bloom-storefront', BAKERY_ITEMS) ?? [];
  assert.deepEqual(tintCategoryOrder(sent), whole);
  const tints = ['#111111', '#222222', '#333333', '#444444'];
  for (const own of BAKERY_ITEMS) {
    const source = own.raw ?? {};
    assert.equal(butterBloomTint(source, tintCategoryOrder(sent), tints), butterBloomTint(source, whole, tints), own.title);
  }
  const wire = JSON.stringify(sent);
  for (const word of ['mediaKeys', 'mediaFields', 'tint', 'Rose cake']) assert.ok(!wire.includes(word), `${word} crossed`);
  assert.ok(sent.every((item) => item.id === '' && Object.keys(item.raw ?? {}).join() === 'category'));
});

test('TPL-7 REFUSE: no sibling id rides the page for any look (the props both payloads serialize)', () => {
  const ids = [...VENUE_ITEMS, ...BAKERY_ITEMS].map((item) => item.id);
  assert.ok(JSON.stringify([...VENUE_ITEMS, ...BAKERY_ITEMS]).includes('season-peak'), 'control: the check sees an id in the whole list');
  for (const shell of [...PRODUCT_PAGE_SHELL_IDS, undefined]) {
    const wire = JSON.stringify(trim(shell, [...VENUE_ITEMS, ...BAKERY_ITEMS]) ?? null);
    for (const id of ids) assert.ok(!wire.includes(id), `${String(shell)}: ${id} crossed`);
  }
});
