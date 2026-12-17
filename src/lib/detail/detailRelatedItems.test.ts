/**
 * F771 A3 (release D, design-f771-resale-product-page.md 5, 7; T-5): one rule
 * for a related row's pool in every detail arm, mirroring the engine's
 * `relatedPool` (1.103.0), which the package barrel does not export.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as detailItems from "./detailItems.ts";

const ROUTE = readFileSync(new URL("../../app/sr/[site]/[v]/[slug]/[itemId]/page.tsx", import.meta.url), "utf8");
const ENGINE = readFileSync(
  new URL("../../../node_modules/@hillbombcreations/site-renderer/dist/DetailPage/DetailRelated.js", import.meta.url),
  "utf8",
);

type Entry = { id: string; title?: string; raw?: Record<string, unknown> };
const looks: Entry[] = [
  { id: "a", title: "Blowout", raw: { category: "cut-and-style" } },
  { id: "b", title: "Trim", raw: { category: "cut-and-style " } },
  { id: "c", title: "Gift card", raw: { category: "gift-cards" } },
  { id: "d", title: "No category" },
  // Review N2: a non-string category relates like none.
  { id: "e", title: "Odd category", raw: { category: 7 } },
];

/** The engine's compiled `relatedPool`, read out of its own module (it uses nothing else). */
function engineRelatedPool(): (list: unknown, item: unknown) => Entry[] {
  const m = /export function relatedPool\(([^)]*)\) \{([\s\S]*?)\n\}/.exec(ENGINE);
  assert.ok(m, "the engine still exports relatedPool from DetailRelated.js");
  return new Function(...m[1].split(",").map((p) => p.trim()), m[2]) as (list: unknown, item: unknown) => Entry[];
}

test("T-5 ALLOW: the scoped pool without the item, each linking to its own page", () => {
  assert.equal(typeof detailItems.detailRelatedItems, "function", "detailRelatedItems is exported");
  const row = detailItems.detailRelatedItems(looks, looks[0], "looks", (e) => `seg-${e.id}`);
  assert.deepEqual(row.map((e) => [e.id, e.href]), [["b", "/looks/seg-b"]]);
  const open = detailItems.detailRelatedItems(looks, looks[3], "looks", (e) => e.id);
  assert.deepEqual(open.map((e) => e.id), ["a", "b", "c", "e"],"an item with no category relates to the whole list but itself");
});

test("T-5 REFUSE: a list of one is empty; a gift card never relates to a cut-and-style look", () => {
  assert.equal(typeof detailItems.detailRelatedItems, "function", "detailRelatedItems is exported");
  assert.deepEqual(detailItems.detailRelatedItems([looks[0]], looks[0], "looks", (e) => e.id), []);
  assert.deepEqual(detailItems.detailRelatedItems(null, looks[0], "looks", (e) => e.id), []);
  const row = detailItems.detailRelatedItems(looks, looks[0], "looks", (e) => e.id);
  assert.ok(!row.some((e) => e.id === "c"), "no gift card under a look");
});

test("T-5 parity: the mirror answers as the engine's compiled relatedPool on one table", () => {
  assert.equal(typeof detailItems.relatedPoolOf, "function", "relatedPoolOf is exported");
  const engine = engineRelatedPool();
  for (const item of [...looks, { id: "x" }, null]) {
    assert.deepEqual(detailItems.relatedPoolOf(looks, item), engine(looks, item), JSON.stringify(item));
  }
  // Review N2: a null entry in the list is dropped by both.
  const withNull = [...looks, null] as unknown as Entry[];
  assert.deepEqual(detailItems.relatedPoolOf(withNull, looks[0]), engine(withNull, looks[0]));
  assert.deepEqual(detailItems.relatedPoolOf(undefined, looks[0]), engine(undefined, looks[0]));
});

test("T-5 route: every detail arm passes the one related rule", () => {
  // shows, team, provider products, products from a list, other collection items, menu.
  const calls = ROUTE.match(/relatedRowFor\(/g) ?? [];
  assert.equal(calls.length, 6, `expected one call per arm, found ${calls.length}`);
  assert.doesNotMatch(ROUTE, /detailRelatedItems\(/, "no arm builds the row without the switch (review B1)");
  for (const name of ["showRelated", "memberRelated", "productRelated"]) {
    assert.match(ROUTE, new RegExp(`relatedItems=\\{${name} as unknown as ContentItem\\[\\] \\| undefined\\}`));
  }
  assert.equal((ROUTE.match(/withoutSeedCopyItems[,)]/g) ?? []).length, 6, "the engine's seed filter runs before the server limit in every arm");
  // The provider arm no longer strips `related` as route-owned.
  const owned = /const ROUTE_OWNED_SECTIONS = new Set<DetailSection>\(\[([\s\S]*?)\]\)/.exec(ROUTE);
  assert.ok(owned, "the route-owned set is still declared");
  assert.doesNotMatch(owned[1], /"related"/);
});

// ---- Review pass 1 B1: the row crosses to the browser only when drawn, limited and trimmed.

const DIST = new URL("../../../node_modules/@hillbombcreations/site-renderer/dist/", import.meta.url);
// Cast: a plain-JS dist module (it imports only cardExcerpt.js); its exported filter.
const { withoutSeedCopyItems } = (await import(new URL("lib/seedCopy.js", DIST).href)) as { withoutSeedCopyItems: (items: never) => readonly unknown[] };

const heavy = Array.from({ length: 30 }, (_, i) => ({
  id: `p${i}`,
  title: `Piece ${i}`,
  imageUrl: `https://media.vivreal.io/p${i}.jpg`,
  price: "$40.00",
  source: "integration",
  raw: { name: `Piece ${i}`, price: "$40.00", gallery: Array.from({ length: 8 }, (_, k) => `https://media.vivreal.io/p${i}-${k}.jpg?Signature=${"S".repeat(200)}`), body: "x".repeat(4000), default_price: { Small: "price_s" } },
}));

test("B1 ALLOW: with the row on, the list is limited on the server and each entry trimmed to what the row draws", () => {
  assert.equal(typeof detailItems.relatedRowFor, "function", "relatedRowFor is exported");
  const row = detailItems.relatedRowFor({ relatedItems: { enabled: true, limit: 4 } }, () => heavy, heavy[0], "shop", (e) => e.id, withoutSeedCopyItems);
  assert.ok(row, "the row is built");
  assert.equal(row!.length, 4, "limited to the page's limit on the server");
  assert.deepEqual(row!.map((e) => e.href), ["/shop/p1", "/shop/p2", "/shop/p3", "/shop/p4"]);
  for (const entry of row!) {
    assert.deepEqual(Object.keys(entry.raw as object).sort(), ["name", "price"], "raw keeps only what a tile reads");
    assert.equal("gallery" in (entry.raw as object), false);
    assert.equal("body" in (entry.raw as object), false);
  }
  const bytes = Buffer.byteLength(JSON.stringify(row));
  const whole = Buffer.byteLength(JSON.stringify(detailItems.detailRelatedItems(heavy, heavy[0], "shop", (e) => e.id)));
  assert.ok(bytes * 50 < whole, `trimmed and limited (${bytes} bytes) is a small fraction of the whole list (${whole} bytes)`);
});

test("B1 REFUSE: with the row off (any falsy switch, the engine's own test), or no row at all, nothing is built and the list is never read", () => {
  assert.equal(typeof detailItems.relatedRowFor, "function", "relatedRowFor is exported");
  let read = 0;
  const list = () => { read += 1; return heavy; };
  for (const detailPage of [undefined, null, {}, { relatedItems: null }, { relatedItems: { enabled: false, limit: 4 } }, { relatedItems: { enabled: 0 } }, { relatedItems: { enabled: "" } }]) {
    assert.equal(detailItems.relatedRowFor(detailPage as never, list, heavy[0], "shop", (e) => e.id, withoutSeedCopyItems), undefined, JSON.stringify(detailPage));
  }
  assert.equal(read, 0, "the list (and its map) is never built for a page without the row");
});

test("N6 ALLOW: a truthy stored switch builds the row, as the engine draws it on any truthy value", () => {
  const row = detailItems.relatedRowFor({ relatedItems: { enabled: "true" } } as never, () => heavy, heavy[0], "shop", (e) => e.id, withoutSeedCopyItems);
  assert.ok(Array.isArray(row) && row.length === 29);
});
