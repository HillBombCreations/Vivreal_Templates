/**
 * F769 (release D, design-small-rows-D.md section 8; T-769-1 to T-769-3): the
 * "Added to your cart" card reads a text price the way the cart does, and says
 * "cart", never "bag" (DS24-OQ; VP-03 W-769-1..3 as settled by S-2).
 *
 * Imported by namespace and each export asserted first, so a tree without the
 * helpers fails on an assertion, not on a load error.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as cartUtils from "./index.ts";
import { linePrice } from "../../cartQuote.ts";
import { CART_PRICE_CASES } from "../../cartPrice.cases.ts";

const CARD_FILE = new URL("../../../components/PageTemplates/ProductDetailClient/FloatingCartDialog.tsx", import.meta.url);

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1").replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "");
}

test("T-769-1 ALLOW: a text price draws the cart's amount, \"1 × $1,440.00\"", () => {
  assert.equal(typeof cartUtils.addedCardLine, "function", "addedCardLine is exported");
  assert.equal(cartUtils.addedCardLine(1, "$1,440.00"), "1 × $1,440.00");
  assert.equal(cartUtils.addedCardLine(2, "$24.99", "lb"), "2 lb × $24.99");
  assert.equal(cartUtils.addedCardLine(1, 18), "1 × $18.00");
});

test("T-769-1 REFUSE: a price with no number draws no amount and never $0.00", () => {
  assert.equal(typeof cartUtils.addedCardLine, "function", "addedCardLine is exported");
  for (const raw of ["Ask for price", "", undefined, null, "Call for pricing"]) {
    const line = cartUtils.addedCardLine(1, raw);
    assert.equal(line, "1", `no amount for ${JSON.stringify(raw)}`);
    assert.doesNotMatch(line, /\$0\.00|\$/);
  }
});

test("T-769-2: on every row of the cart's price table the card's amount is the cart line's unit price", () => {
  assert.equal(typeof cartUtils.addedCardLine, "function", "addedCardLine is exported");
  let compared = 0;
  for (const raw of CART_PRICE_CASES) {
    const cartUnit = linePrice({ price: raw, quantity: 1 }, null).unit;
    const line = cartUtils.addedCardLine(1, raw);
    const m = /^1 × (.+)$/.exec(line);
    if (m) {
      const fmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cartUnit || 0);
      assert.equal(m[1], fmt, `card and cart disagree on ${JSON.stringify(raw)}`);
      compared += 1;
    } else {
      // No number: the cart counts 0, the card shows no amount at all.
      assert.equal(cartUnit, 0, `card showed no amount where the cart reads one: ${JSON.stringify(raw)}`);
    }
  }
  assert.ok(compared >= 15, `only ${compared} rows carried an amount`);
});

test("T-769-3 ALLOW: the card's three lines read as approved", () => {
  assert.equal(cartUtils.ADDED_CARD_HEADING, "Added to your cart");
  assert.equal(typeof cartUtils.viewCartLabel, "function", "viewCartLabel is exported");
  assert.equal(cartUtils.viewCartLabel(1), "View cart (1)");
  assert.equal(cartUtils.ADDED_CARD_HINT, "You can change your cart before checkout.");
  const src = readFileSync(CARD_FILE, "utf8");
  assert.equal((src.match(/\{ADDED_CARD_HEADING\}/g) ?? []).length, 2, "both layouts draw the heading");
  assert.match(src, /viewCartLabel\(/);
  assert.match(src, /\{ADDED_CARD_HINT\}/);
  assert.match(src, /addedCardLine\(/, "the card reads its price through addedCardLine");
});

test("T-769-3 REFUSE: the card holds no \"bag\" and no bare Number() price", () => {
  const code = stripComments(readFileSync(CARD_FILE, "utf8"));
  assert.doesNotMatch(code, /\bbag\b/i, "the card says cart, never bag");
  assert.doesNotMatch(code, /toFixed\(2\)/, "no hand-rolled $ amount");
  // The scan itself can see a planted word.
  assert.match(stripComments('<div>Added to bag</div>'), /\bbag\b/i);
});
