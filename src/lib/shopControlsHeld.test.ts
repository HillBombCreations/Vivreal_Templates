/**
 * F648 (release D, design-f648-shop-filters.md 2.1, 2.3, 6) as release E leaves it (TPL-F794): a page
 * offers no control the server will not apply (SV-23, `holdShopControls`). The `[slug]` and
 * `[slug]/[itemId]` pages have a per-request twin for any request that carries a query (the gate's
 * `QUERY_TWIN_SEGMENT`), so their controls are never held; the home page has none and still holds its
 * shop's.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as decision from "./queryReadDecision.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const OVERRIDES = read("../components/PageTemplates/liveProductsOverrides.tsx");
const RENDER = read("./renderComposedPage.tsx");
const HOME = read("../app/sr/[site]/[v]/page.tsx");
const ROUTES = ["../app/sr/[site]/[v]/[slug]/page.tsx", "../app/sr/[site]/[v]/[slug]/[itemId]/page.tsx"].map((p) => [p, read(p)] as const);

test("T-2 ALLOW: both shop elements get holdShopControls only behind a truthy check", () => {
  assert.match(OVERRIDES, /export function liveProductsOverrides\(query: ProductQuery, \{ holdShopControls \}: \{ holdShopControls: boolean \}\)/);
  assert.match(OVERRIDES, /const hold = holdShopControls \? \{ holdShopControls: true \} : \{\};/);
  assert.match(OVERRIDES, /<ProductsPageComposed \{\.\.\.p\} \{\.\.\.hold\}/);
  assert.match(OVERRIDES, /<CoordinatedProductsComposed \{\.\.\.p\} \{\.\.\.hold\}/);
});

test("TPL-F794 ALLOW: the home page, with no per-request twin, still holds its shop's controls", () => {
  assert.match(HOME, /liveProductsOverrides\(parseProductQuery\(\{\}\), \{ holdShopControls: true \}\)/);
});

test("TPL-F794 REFUSE: the twinned pages never hold, at all three call sites, and nothing decides a hold any more", () => {
  let calls = 0;
  for (const [path, src] of ROUTES) {
    assert.doesNotMatch(src, /liveProductsOverrides\(\s*productQuery\s*\)/, `${path} calls the factory with one argument`);
    assert.doesNotMatch(src, /holdShopControls: true|\{ holdShopControls \}|shopControlsHeld/, `${path} still holds`);
    calls += [...src.matchAll(/liveProductsOverrides\(productQuery, \{ holdShopControls: false \}\)/g)].length;
  }
  assert.equal(calls, 3, "the three call sites of design 2.1");
  assert.equal("shopControlsHeld" in decision, false, "the hold decision is retired");
  assert.doesNotMatch(RENDER, /holdShopControls/, "renderComposedPage passes no hold to the search page");
});
