/**
 * F648 (release D, design-f648-shop-filters.md 2.1, 2.3, 6; T-1, T-2, T-5 scan):
 * a page whose stored copy cannot read the address query offers no control the
 * server will not apply (SV-23, `holdShopControls`).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as decision from "./queryReadDecision.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const OVERRIDES = read("../components/PageTemplates/liveProductsOverrides.tsx");
const RENDER = read("./renderComposedPage.tsx");
const ROUTES = ["../app/sr/[site]/[v]/[slug]/page.tsx", "../app/sr/[site]/[v]/[slug]/[itemId]/page.tsx"].map((p) => [p, read(p)] as const);

test("T-1 ALLOW: held exactly when the page reads the query and this render may not", () => {
  assert.equal(typeof decision.shopControlsHeld, "function", "shopControlsHeld is exported");
  assert.equal(decision.shopControlsHeld(true, false), true);
});

test("T-1 REFUSE: every other pair is not held", () => {
  assert.equal(typeof decision.shopControlsHeld, "function", "shopControlsHeld is exported");
  assert.equal(decision.shopControlsHeld(true, true), false);
  assert.equal(decision.shopControlsHeld(false, false), false);
  assert.equal(decision.shopControlsHeld(false, true), false);
});

test("T-2 ALLOW: both shop elements get holdShopControls only behind a truthy check", () => {
  assert.match(OVERRIDES, /export function liveProductsOverrides\(query: ProductQuery, \{ holdShopControls \}: \{ holdShopControls: boolean \}\)/);
  assert.match(OVERRIDES, /const hold = holdShopControls \? \{ holdShopControls: true \} : \{\};/);
  assert.match(OVERRIDES, /<ProductsPageComposed \{\.\.\.p\} \{\.\.\.hold\}/);
  assert.match(OVERRIDES, /<CoordinatedProductsComposed \{\.\.\.p\} \{\.\.\.hold\}/);
});

test("T-2 REFUSE: no one-argument call in src/app, and each call has shopControlsHeld( before it in its block", () => {
  let calls = 0;
  for (const [path, src] of ROUTES) {
    assert.doesNotMatch(src, /liveProductsOverrides\(\s*productQuery\s*\)/, `${path} calls the factory with one argument`);
    for (const m of src.matchAll(/liveProductsOverrides\(productQuery, \{ holdShopControls \}\)/g)) {
      calls += 1;
      const before = src.slice(Math.max(0, m.index! - 1200), m.index);
      assert.match(before, /const holdShopControls = shopControlsHeld\(pageReadsQuery\(\w+\), mayReadQuery\(\)\);/, `${path}: no hold decided before the call`);
    }
  }
  assert.equal(calls, 3, "the three call sites of design 2.1");
});

test("T-5 scan: the generic arm hands the hold to renderComposedPage beside lookupQuery, which spreads it only when true", () => {
  const generic = ROUTES[0][1];
  assert.match(generic, /lookupQuery: readLookupQuery\(sp, composedPage\),\s*holdShopControls,/);
  assert.match(RENDER, /\.\.\.\(holdShopControls \? \{ holdShopControls: true \} : \{\}\)/);
  assert.doesNotMatch(RENDER, /holdShopControls: holdShopControls/, "never passed as false");
});
