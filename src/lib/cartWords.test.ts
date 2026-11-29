/**
 * F771 (release D, design-f771-resale-product-page.md sections 3, 10; T-1 and
 * T-6): one shopping word, "cart", in every sentence the cart shows a shopper,
 * and one sold word per shop (DS24-OQ (2); VP-03 W-771-8..16 with the auditor's
 * FIX words for W-771-11 and W-771-15).
 *
 * Namespace imports, each new export asserted first, so a tree without them
 * fails on an assertion.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as cartStock from "./cartStock.ts";
import * as checkoutRequest from "./checkoutRequest.ts";
import * as cartUtils from "./utils/cartUtils/index.ts";
// The engine's own look table and sold word, by path: the module has no imports,
// and the package barrel pulls next/link, which plain Node cannot load.
import * as lookShopRules from "../../node_modules/@hillbombcreations/site-renderer/dist/PageTemplates/Products/looks/lookShopRules.js";

const { lookShopRule } = lookShopRules;

const SOURCES = ["./cartStock.ts", "./checkoutRequest.ts", "./utils/cartUtils/index.ts"];

/** Every string literal in a module, comments dropped. */
function stringLiterals(rel: string): string[] {
  const src = readFileSync(new URL(rel, import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  return [...src.matchAll(/"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)].map((m) => m[1] ?? m[2] ?? "");
}

test("T-1 ALLOW: the cart's sentences say cart, in the approved words", () => {
  assert.equal(cartStock.REMOVE_UNAVAILABLE_LABEL, "Remove from cart");
  assert.equal(cartStock.STOCK_REFUSAL_FALLBACK_COPY, "Something in your cart has less left than you picked. Lower the amount, then try again.");
  assert.equal(cartStock.stockAdjustedMessage([{ name: "Lamp", available: 2 }] as never), "Only 2 Lamp left. We've updated your cart.");
  assert.equal(cartUtils.UNBUYABLE_LINE_MESSAGE, "Something in your cart can't be bought online yet. Remove it, then check out.");
  assert.equal(
    checkoutRequest.checkoutRefusal(404, "x").error,
    "Something in your cart is no longer available. Refresh the page, then try again.",
  );
  assert.equal(
    checkoutRequest.checkoutRefusal(409, "out of stock", { errorCode: "INSUFFICIENT_STOCK" }).error,
    "Something in your cart has less left than you picked. Lower the amount, then try again.",
  );
  const inactive = "This item is not for sale right now. Remove it from your cart, then check out the rest.";
  assert.equal(checkoutRequest.checkoutRefusal(409, inactive, { errorCode: "not_for_sale", ownerSafe: true, error: inactive }).error, inactive);
});

test("T-1 REFUSE: no sentence in the three cart modules holds \"bag\"; Client's old bag body is off the closed list", () => {
  for (const rel of SOURCES) {
    const hits = stringLiterals(rel).filter((s) => /\bbag\b/i.test(s));
    assert.deepEqual(hits, [], `${rel} still says bag`);
  }
  // The scan sees a planted word.
  assert.ok(/\bbag\b/i.test("Remove from bag"));
  const old = "This item is not for sale right now. Take it out of your bag, then check out the rest.";
  const refusal = checkoutRequest.checkoutRefusal(409, old, { errorCode: "not_for_sale", ownerSafe: true, error: old });
  assert.equal(refusal.error, "This item is not for sale right now. Remove it from your cart, then check out the rest.");
});

const vitrine = [
  { slug: "about", blocks: [{ type: { kind: "section", dispatchId: "about" }, config: {} }] },
  { slug: "shop", blocks: [{ type: { kind: "page-template", dispatchId: "products" }, config: { bindings: [{ sectionConfig: { shell: "vitrine-storefront" } }] } }] },
];
const standard = [{ slug: "shop", blocks: [{ type: { kind: "page-template", dispatchId: "products" }, config: { bindings: [{ sectionConfig: {} }] } }] }];
// Cast: a minimal sold-out product; addRefusal reads only these fields.
const soldProduct = { _id: "p1", name: "Brass lamp", default_price: "price_1", stock: 0 } as never;

test("T-6 ALLOW: a Vitrine site says Sold everywhere a shopper reads it", () => {
  assert.equal(typeof cartUtils.siteSoldWord, "function", "siteSoldWord is exported");
  const word = cartUtils.siteSoldWord(vitrine, lookShopRule);
  assert.equal(word, "Sold");
  assert.deepEqual(cartUtils.addRefusal(soldProduct, null, {}, word), { title: "Sold", description: "Sorry, that one is sold." });
  assert.equal(cartStock.stockAdjustedMessage([{ name: "Brass lamp", available: 0 }] as never, word), "Brass lamp is sold. We've updated your cart.");
});

test("T-6 REFUSE: a standard site says Sold out, and no Check back soon anywhere", () => {
  assert.equal(typeof cartUtils.siteSoldWord, "function", "siteSoldWord is exported");
  const word = cartUtils.siteSoldWord(standard, lookShopRule);
  assert.equal(word, "Sold out");
  assert.equal(cartUtils.siteSoldWord([], lookShopRule), "Sold out");
  assert.deepEqual(cartUtils.addRefusal(soldProduct, null, {}, word), { title: "Sold out", description: "Sorry, that one is sold out." });
  assert.equal(cartStock.stockAdjustedMessage([{ name: "Brass lamp", available: 0 }] as never, word), "Brass lamp is sold out. We've updated your cart.");
  for (const rel of SOURCES) {
    assert.deepEqual(stringLiterals(rel).filter((s) => /check back/i.test(s)), [], `${rel} promises a restock`);
  }
});

test("T-6 parity: siteSoldWord follows the engine's soldWord over its own table and an owner's label", () => {
  assert.equal(typeof cartUtils.siteSoldWord, "function", "siteSoldWord is exported");
  const engineSoldWord = (lookShopRules as { soldWord?: (c: unknown) => string }).soldWord;
  assert.equal(typeof engineSoldWord, "function", "the engine exports soldWord (1.103.0)");
  const shells = ["vitrine-storefront", "windward-house-storefront", "vesper-storefront", "plainsong-storefront", "nope", undefined];
  const configs: Record<string, unknown>[] = [...shells.map((shell) => ({ shell })), { shell: "vitrine-storefront", soldLabel: "Gone" }, { soldLabel: "  " }];
  for (const sectionConfig of configs) {
    const pages = [{ blocks: [{ type: { dispatchId: "products" }, config: { bindings: [{ sectionConfig }] } }] }];
    assert.equal(cartUtils.siteSoldWord(pages, lookShopRule), engineSoldWord!(sectionConfig), JSON.stringify(sectionConfig));
  }
});
