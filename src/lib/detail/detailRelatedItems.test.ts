/**
 * F771 A3 (release D, design-f771-resale-product-page.md 5, 7; T-5): one rule
 * for a related row's pool in every detail arm, mirroring the engine's
 * `relatedPool` (1.103.0), which the package barrel does not export.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as detailItems from "./detailItems.ts";

const ROUTE = readFileSync(new URL("../../app/[slug]/[itemId]/page.tsx", import.meta.url), "utf8");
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
  assert.deepEqual(open.map((e) => e.id), ["a", "b", "c"], "an item with no category relates to the whole list but itself");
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
  assert.deepEqual(detailItems.relatedPoolOf(undefined, looks[0]), engine(undefined, looks[0]));
});

test("T-5 route: every detail arm passes the one related rule", () => {
  // shows, team, provider products, products from a list, other collection items, menu.
  const calls = ROUTE.match(/detailRelatedItems\(/g) ?? [];
  assert.equal(calls.length, 6, `expected one call per arm, found ${calls.length}`);
  assert.match(ROUTE, /relatedItems=\{showRelated as unknown as ContentItem\[\]\}/);
  assert.match(ROUTE, /relatedItems=\{memberRelated as unknown as ContentItem\[\]\}/);
  assert.match(ROUTE, /relatedItems=\{productRelated\}/);
  // The provider arm no longer strips `related` as route-owned.
  const owned = /const ROUTE_OWNED_SECTIONS = new Set<DetailSection>\(\[([\s\S]*?)\]\)/.exec(ROUTE);
  assert.ok(owned, "the route-owned set is still declared");
  assert.doesNotMatch(owned[1], /"related"/);
});
