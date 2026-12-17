import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { collectionFloor, storefrontCollectionIds, type StorefrontPageLike } from './storefrontCollections.ts';
import { readCachedWithFloor } from './seam.ts';
import { createFailureMemo } from '../failureMemo.ts';
import { readOrDegrade } from '../degradedRead.ts';
import { floorHarness } from './testSupport.ts';
import { collectionObjectsPath } from '../readPaths.ts';

/**
 * F-TPL-5 (main-thread call TPL-FLOOR-STOREFRONT-OPTOUT, owner decision 2: products and prices stay
 * out of the floor). The build-time snapshot dropped a resale shop's collection at build; the shared
 * server has no build, so every collection read names its floor and the caller derives it from the
 * site's pages. These cases drive the REAL decision, the REAL site floor over an in-memory store and
 * the REAL seam (`readCachedWithFloor`, what `clientFetchCached` runs); only the network read is
 * faked. The two lines of `clientFetchCached` and `getCollectionItems` that carry the decision into
 * the floor are server-only, so they are pinned by source below. Ids are invented.
 */

const SITE = 'c3'.repeat(12);
type Page = StorefrontPageLike & { name: string; integrations?: string[] };

/** A resale shop: a `products` page bound to a collection, on a site that sells through stripe. */
const RESALE_SHOP: Page = {
  name: 'Shop',
  format: 'products',
  integrations: ['stripe'],
  detailPage: { itemCollectionId: 'resale-rack' },
};
const BLOG: Page = { name: 'Journal', format: 'blog', detailPage: { itemCollectionId: 'journal' } };
const MENU: Page = { name: 'Menu', format: 'menu', collectionId: 'menu' };
const typesOf = (p: Page) => p.integrations ?? [];

const RESALE_LIST = collectionObjectsPath('resale-rack', { limit: 100 });
const JOURNAL_LIST = collectionObjectsPath('journal', { limit: 100 });
const RESALE_ROWS = { items: [{ _id: 'r1', objectValue: { title: 'Wool coat', price: 4200 } }], totalCount: 1 };
const JOURNAL_ROWS = { items: [{ _id: 'j1', objectValue: { title: 'Spring hours' } }], totalCount: 1 };

type List = { items: unknown[]; totalCount: number };
const empty = (): List => ({ items: [], totalCount: 0 });

/**
 * One collection read end to end, as the server makes it: a live read kept (only when the floor is
 * on, `clientFetchCached`'s `opts?.floor === false ? null : siteFloorFor(...)` and
 * `await floor?.keep(...)`, pinned below), then a later failed read through the seam.
 */
async function liveThenDown(path: string, rows: List, read: { floor: boolean }) {
  const h = floorHarness({ siteId: SITE });
  const keepFloor = read.floor ? h.floor : null;
  await keepFloor?.keep(path, rows);
  const lookupsBefore = h.gets.length;
  let fallbacks = 0;
  const out = await readOrDegrade<List>(empty, (fallback) =>
    readCachedWithFloor<List>(
      { memo: createFailureMemo(), floor: keepFloor, now: Date.now },
      {
        path,
        fallback,
        floorOptOut: !read.floor,
        preview: null,
        read: async () => {
          throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
        },
        onFailure: () => {},
        onFallback: () => {
          fallbacks += 1;
        },
      },
    ),
  );
  return { h, out, fallbacks, lookups: h.gets.length - lookupsBefore };
}

test('the resale shop\'s collection is a storefront collection; a blog and a menu are not', () => {
  const ids = storefrontCollectionIds([RESALE_SHOP, BLOG, MENU], typesOf);
  assert.deepEqual([...ids], ['resale-rack']);
  assert.deepEqual(collectionFloor(ids, 'resale-rack'), { floor: false });
  assert.deepEqual(collectionFloor(ids, 'journal'), { floor: true });
  assert.deepEqual(collectionFloor(ids, 'menu'), { floor: true });
});

test('a page bound to a payments provider that serves collection detail sells that collection too', () => {
  const catalog: Page = { name: 'Catalog', format: 'collection-list', integrations: ['square'], detailPage: { itemCollectionId: 'gear' } };
  assert.deepEqual([...storefrontCollectionIds([catalog], typesOf)], ['gear']);
});

test('a products page with no collection detail names no collection; a missing page is skipped', () => {
  const plain: Page = { name: 'Shop', format: 'products', integrations: ['stripe'] };
  assert.equal(storefrontCollectionIds([plain, null as unknown as Page], typesOf).size, 0);
});

test('ALLOW: a non-product list read is kept, and a failed read is served from the floor', async () => {
  const read = collectionFloor(storefrontCollectionIds([RESALE_SHOP, BLOG], typesOf), 'journal');
  const { h, out, fallbacks } = await liveThenDown(JOURNAL_LIST, JOURNAL_ROWS, read);
  assert.equal(h.puts.length, 1, 'the live read is kept on the floor');
  assert.equal(out.fromFloor, true);
  assert.equal(out.degraded, false);
  assert.deepEqual(out.value, JOURNAL_ROWS);
  assert.equal(fallbacks, 0);
});

test('REFUSE: a resale shop\'s storefront collection read is never written to the floor', async () => {
  const read = collectionFloor(storefrontCollectionIds([RESALE_SHOP, BLOG], typesOf), 'resale-rack');
  const { h } = await liveThenDown(RESALE_LIST, RESALE_ROWS, read);
  assert.equal(h.puts.length, 0, 'no product row or price is ever kept');
  assert.equal(h.held.size, 0);
});

test('REFUSE: a failed storefront read answers the error state (degraded fallback), never a floor copy', async () => {
  const read = collectionFloor(storefrontCollectionIds([RESALE_SHOP], typesOf), 'resale-rack');
  const { out, fallbacks, lookups } = await liveThenDown(RESALE_LIST, RESALE_ROWS, read);
  assert.equal(out.degraded, true, 'the page sees a failed read, its error state');
  assert.equal(out.fromFloor, false);
  assert.deepEqual(out.value, empty());
  assert.equal(fallbacks, 1);
  assert.equal(lookups, 0, 'the floor is never asked');
});

/* ---------------- the server-only links, pinned by source ---------------- */

const SRC = join(process.cwd(), 'src');
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');

test('clientFetchCached: { floor: false } keeps nothing and never answers from the floor', () => {
  const client = read('lib/api/client.ts');
  assert.match(client, /const floor = opts\?\.floor === false \? null : siteFloorFor\(siteId, version\);/);
  assert.match(client, /await floor\?\.keep\(floorPath, value\);/);
  assert.match(client, /floorOptOut: opts\?\.floor === false,/);
});

test('every collection reader passes the caller\'s floor decision to clientFetchCached', () => {
  assert.match(read('lib/api/collections/index.ts'), /collectionTags\(siteId, collectionId\),[\s\S]{0,400}?\{ floor: read\.floor \}\s*\)/);
  assert.match(read('lib/api/shows/index.tsx'), /collectionTags\(siteId, id\),[\s\S]{0,300}?collectionFloor\(storefront, id\)\s*\)/);
  assert.match(read('lib/api/team/index.tsx'), /collectionTags\(siteId, id\),[\s\S]{0,300}?collectionFloor\(storefront, id\)\s*\)/);
});

test('the products reads and the storefront filter list opt out (every clientFetchCached call there)', () => {
  const products = read('lib/api/products/index.ts');
  const calls = products.match(/clientFetchCached<[^>]+>\(/g) ?? [];
  assert.equal(calls.length, 2, 'positive control: the products list and the filter list');
  assert.equal((products.match(/\{ floor: false \}/g) ?? []).length, calls.length);
});

/** Every non-test source file under src. */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sources(full));
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

/** The argument text of each call of `fn(` in `src`, comments removed, balanced parentheses. */
function callArgs(src: string, fn: string): string[] {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const out: string[] = [];
  const re = new RegExp(`(?<![\\w.])${fn}\\(`, 'g');
  for (let m = re.exec(code); m; m = re.exec(code)) {
    const before = code.slice(Math.max(0, m.index - 30), m.index);
    if (/function\s+$|typeof\s+$/.test(before)) continue;
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < code.length && depth > 0; i += 1) {
      if (code[i] === '(') depth += 1;
      else if (code[i] === ')') depth -= 1;
    }
    out.push(code.slice(m.index + m[0].length, i - 1));
  }
  return out;
}

/** A call's arguments split at top-level commas only. */
function topLevelArgs(args: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < args.length; i += 1) {
    const c = args[i];
    if (c === '(' || c === '{' || c === '[') depth += 1;
    else if (c === ')' || c === '}' || c === ']') depth -= 1;
    else if (c === ',' && depth === 0) {
      out.push(args.slice(start, i));
      start = i + 1;
    }
  }
  out.push(args.slice(start));
  return out.filter((a) => a.trim() !== '');
}

const DECIDED = /collectionFloor(For)?\(|storefrontCollectionsOf\(|^\s*(floor|read|storefront)\s*$/;

test('every caller of a collection reader passes a floor decided from the site\'s pages, never a literal', () => {
  const readers = ['getCollectionItems', 'getAllCollectionItems', 'getShowsRead', 'getShows', 'getTeamMembersRead', 'getTeamMembers'];
  const seen: string[] = [];
  for (const file of sources(SRC)) {
    const src = readFileSync(file, 'utf8');
    for (const fn of readers) {
      for (const args of callArgs(src, fn)) {
        const last = topLevelArgs(args).pop() ?? '';
        const where = `${relative(SRC, file)} ${fn}(${args.replace(/\s+/g, ' ').slice(0, 80)})`;
        seen.push(where);
        assert.match(last, DECIDED, `${where}: the floor must come from the site's pages`);
        assert.doesNotMatch(args, /floor:\s*(true|false)/, `${where}: a literal floor`);
      }
    }
  }
  // Positive control: the scan finds the callers it guards (buildPageContext, the detail route,
  // lookupItem, the sitemap's detail items, booking's service names, the context read, itemImage).
  assert.ok(seen.length >= 15, `found ${seen.length} calls:\n${seen.join('\n')}`);
});
