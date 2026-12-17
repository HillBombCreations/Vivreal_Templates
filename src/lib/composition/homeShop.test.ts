/**
 * F784 (release D, design-small-rows-D.md section 3; T-784-1 to T-784-3): a shop
 * on Home has working Add buttons and no search, sort or filters, and Home stays
 * cached. The module is imported dynamically and its presence asserted, so a tree
 * without it fails on an assertion.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import * as payments from "../payments.ts";

const HOME_SHOP = new URL("./homeShop.ts", import.meta.url);
const HOME_ROUTE = readFileSync(new URL("../../app/sr/[site]/[v]/page.tsx", import.meta.url), "utf8")
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/(^|[^:])\/\/[^\n]*/g, "$1");

async function homeShop() {
  assert.ok(existsSync(HOME_SHOP), "src/lib/composition/homeShop.ts exists");
  return (await import(HOME_SHOP.href)) as typeof import("./homeShop.ts");
}

// A home page whose group child is coordinated as products (R-F784-1's match).
const shopHome = {
  slug: "home",
  blocks: [
    { type: { kind: "section", dispatchId: "hero" }, config: {} },
    { type: { kind: "group" }, config: { children: [{ type: { kind: "group" }, config: { coordinated: "products", children: [{ type: { dispatchId: "products-grid" }, config: { bindings: [{ integrationProvider: "stripe" }] } }] } }] } },
  ],
};
const plainHome = { slug: "home", blocks: [{ type: { kind: "section", dispatchId: "hero" }, config: {} }] };

test("T-784-1 ALLOW: a home page with a shop composes with the live shop overrides, held", async () => {
  const { homeComposeInput } = await homeShop();
  const input = { page: {}, options: { isHome: true } };
  const overrides = { ProductsPage: "live", CoordinatedProducts: "live" };
  const out = homeComposeInput(input, shopHome, () => overrides);
  assert.deepEqual(out.options, { isHome: true, components: overrides });
  // The route builds them as F648's factory with the hold on and the empty query.
  assert.match(HOME_ROUTE, /const composeInput = homeComposeInput\(input, homePageConfig, \(\) => liveProductsOverrides\(parseProductQuery\(\{\}\), \{ holdShopControls: true \}\)\);/);
  assert.match(HOME_ROUTE, /composePage\(composeInput\)/);
});

test("T-784-1 REFUSE: a home page with no shop gets the same input back, options untouched", async () => {
  const { homeComposeInput } = await homeShop();
  const input = { page: {}, options: { isHome: true } };
  let built = 0;
  const out = homeComposeInput(input, plainHome, () => { built += 1; return {}; });
  assert.equal(out, input, "the same object");
  assert.deepEqual(out, { page: {}, options: { isHome: true } });
  assert.equal(built, 0, "no overrides are built");
});

test("T-784-2 REFUSE: the home route never reads searchParams, so it stays cached", () => {
  assert.doesNotMatch(HOME_ROUTE, /searchParams/);
  assert.match(HOME_ROUTE, /export const revalidate = 300;/);
});

test("T-784-3 ALLOW: a shop on Home mounts the cart; REFUSE: a plain Home adds nothing", () => {
  assert.equal(typeof payments.cartGatePages, "function", "cartGatePages is exported");
  assert.equal(payments.siteMountsCart("", payments.cartGatePages({ pageConfigs: [plainHome], homePageConfig: shopHome })), true);
  assert.equal(payments.siteMountsCart("", payments.cartGatePages({ pageConfigs: [plainHome], homePageConfig: plainHome })), false);
  assert.equal(payments.siteMountsCart("/help", payments.cartGatePages({ pageConfigs: [], homePageConfig: shopHome })), false, "never under a base path");
});
