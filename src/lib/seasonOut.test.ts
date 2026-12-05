/**
 * F749 (release D, design-f749-seasonal-products.md 4, 5.4, 9; SV-25): T-749-1
 * to T-749-4 and B7-T. Templates passes `seasonOut`, and the cart names a season
 * line in the approved words (VP-03 W-749-B1 with its FIX, W-749-B2, W-749-B3
 * as settled by S-1, "Remove from cart").
 *
 * The new module is imported dynamically and its presence asserted, so a tree
 * without it fails on an assertion. The day label is the INSTALLED engine's
 * `seasonOutLabel`, loaded by path.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { transformProduct } from "./api/products/transformProduct.ts";
import { offerInStock } from "./detail/productOffer.ts";
import { checkoutRefusal } from "./checkoutRequest.ts";
import * as cartUtils from "./utils/cartUtils/index.ts";
import { REMOVE_UNAVAILABLE_LABEL } from "./cartStock.ts";
import { templatesProductToRenderer } from "../components/PageTemplates/ProductDetailRenderer/templatesProductToRenderer.ts";
import * as itemAction from "../../node_modules/@hillbombcreations/site-renderer/dist/lib/itemAction.js";

/** The engine label (1.103.0), asserted present so an older engine fails on an assertion. */
function seasonOutLabel(so: unknown, today: string): string | undefined {
  const fn = (itemAction as { seasonOutLabel?: (s: unknown, t: string) => string | undefined }).seasonOutLabel;
  assert.equal(typeof fn, "function", "the engine exports seasonOutLabel (1.103.0)");
  return fn!(so, today);
}

const MODULE = new URL("./seasonOut.ts", import.meta.url);
async function season() {
  assert.ok(existsSync(MODULE), "src/lib/seasonOut.ts exists");
  return (await import(MODULE.href)) as typeof import("./seasonOut.ts");
}

const SO1 = { kind: "back", day: "2027-09-01" } as const; // business day 2026-12-05
const SO3 = { kind: "coming", day: "2026-12-20" } as const;
const SO4 = { kind: "over" } as const;
const TODAY = "2026-12-05";

test("T-749-1 ALLOW: transformProduct passes a well-formed seasonOut beside purchasable false; the product page gets it too", () => {
  const p = transformProduct({ _id: "g1", purchasable: false, seasonOut: SO1, objectValue: { name: "Peach galette", price: "$24" } });
  assert.deepEqual(p.seasonOut, SO1);
  assert.equal(p.purchasable, false);
  const detail = templatesProductToRenderer(p, "/logo.png");
  assert.deepEqual(detail.seasonOut, SO1, "the product page reads it");
  assert.equal(detail.purchasable, false);
});

test("T-749-1 REFUSE: a buyable item's keys are today's; a malformed seasonOut is dropped", () => {
  const buyable = transformProduct({ _id: "b1", purchasable: true, seasonOut: SO1, objectValue: { name: "Rye", price: "$8" } });
  assert.equal("seasonOut" in buyable, false, "never on a buyable item");
  assert.equal("purchasable" in buyable, false);
  assert.equal("seasonOut" in templatesProductToRenderer(buyable, "/logo.png"), false);
  const malformed = transformProduct({ _id: "m1", purchasable: false, seasonOut: { kind: "back", day: "Sep 1" }, objectValue: { name: "Tart" } });
  assert.equal("seasonOut" in malformed, false);
});

test("T-749-3: offerInStock is false for an out-of-season product (purchasable false), as today for any unbuyable one", () => {
  assert.equal(offerInStock({ inStock: true } as never, { purchasable: false }, null), false);
  assert.notEqual(offerInStock({ inStock: true } as never, {}, null), false, "in season: as today");
});

test("checkout: the 409's season lines travel with the refusal; a Hide line reads exactly as today", () => {
  const body = { errorCode: "ITEM_NO_LONGER_AVAILABLE", items: [{ priceId: "price_galette", seasonOut: SO1 }, { priceId: "price_rye" }, { priceId: "x", seasonOut: { kind: "nope" } }] };
  const r = checkoutRefusal(409, "x", body);
  assert.deepEqual(r.unavailable, ["price_galette", "price_rye", "x"]);
  assert.deepEqual(r.unavailableSeasons, { price_galette: SO1 }, "malformed seasons dropped");
  const hide = checkoutRefusal(409, "x", { errorCode: "ITEM_NO_LONGER_AVAILABLE", items: [{ priceId: "price_rye" }] });
  assert.equal("unavailableSeasons" in hide, false, "no season line: today's refusal, byte for byte");
});

const cart = {
  a: { name: "Peach galette", priceID: "price_galette", quantity: 1 },
  b: { name: "Lemon bars", priceID: "price_bars", quantity: 1 },
  c: { name: "Rye loaf", priceID: "price_rye", quantity: 1 },
} as never;

test("T-749-2 ALLOW: a Show line is named on its own line with when it is back; the total line names each with its reason", async () => {
  const { seasonLineWords, withoutRefusedLineWithReasons } = await season();
  assert.equal(seasonLineWords("Peach galette", SO1, seasonOutLabel(SO1, TODAY)), "Peach galette is out of season. Back on Sep 1, 2027.");
  assert.equal(seasonLineWords("Peach galette", SO3, seasonOutLabel(SO3, TODAY)), "Peach galette is out of season. Coming Dec 20.");
  assert.equal(seasonLineWords("Peach galette", SO4, seasonOutLabel(SO4, TODAY)), "The season for Peach galette is over.", "the auditor's FIX line");
  assert.equal(withoutRefusedLineWithReasons([{ name: "Peach galette", season: true }]), "Without Peach galette, which is out of season.");
  assert.equal(withoutRefusedLineWithReasons([{ name: "Peach galette", season: true }, { name: "Lemon bars", season: true }]), "Without Peach galette and Lemon bars, which are out of season.");
  assert.equal(
    withoutRefusedLineWithReasons([{ name: "Peach galette", season: true }, { name: "Rye loaf", season: false }]),
    "Without Peach galette, which is out of season, and Rye loaf, which is no longer available.",
  );
});

test("T-749-2 REFUSE: with no season line the total line is exactly today's", async () => {
  const { withoutRefusedLineWithReasons } = await season();
  const { withoutRefusedLine } = await import("./cartStock.ts");
  for (const names of [["Rye loaf"], ["Rye loaf", "Lemon bars"], ["A", "B", "C"]]) {
    assert.equal(withoutRefusedLineWithReasons(names.map((name) => ({ name, season: false }))), withoutRefusedLine(names));
  }
  assert.equal(withoutRefusedLineWithReasons([]), null);
});

test("T-749-4 ALLOW (B7r): a season-only refusal heads with W-749-B3 and one Remove from cart under both lines", async () => {
  await season();
  assert.equal(typeof cartUtils.refusedBlock, "function", "refusedBlock is exported");
  const block = cartUtils.refusedBlock(cart, { message: "Something in your order is no longer available. Remove it, then check out again.", priceIds: ["price_galette", "price_bars"], seasons: { price_galette: SO1, price_bars: SO3 } });
  assert.equal(block.headline, "Something in your cart is out of season. Remove it, then check out again.");
  assert.deepEqual(block.lines.map((l) => l.name), ["Peach galette", "Lemon bars"]);
  assert.equal(block.showRemove, true);
  assert.equal(REMOVE_UNAVAILABLE_LABEL, "Remove from cart", "S-1: one button name");
});

test("T-749-4 REFUSE: with a Hide line refused the headline stays today's; the button never goes while a line is refused", () => {
  assert.equal(typeof cartUtils.refusedBlock, "function", "refusedBlock is exported");
  const today = "Something in your order is no longer available. Remove it, then check out again.";
  const mixed = cartUtils.refusedBlock(cart, { message: today, priceIds: ["price_galette", "price_rye"], seasons: { price_galette: SO1 } });
  assert.equal(mixed.headline, today);
  const allSeason = cartUtils.refusedBlock(cart, { message: today, priceIds: ["price_galette"], seasons: { price_galette: SO1 } });
  assert.notEqual(allSeason.headline, today, "never today's headline when every refused line is a season line");
  assert.equal(cartUtils.refusedBlock(cart, { message: today, priceIds: ["price_galette"], seasons: { price_galette: SO1 } }).showRemove, true);
});

test("B7-T REFUSE: no season sentence says Starts, is on sale from, or no longer available", async () => {
  const { seasonLineWords, SEASON_ONLY_HEADLINE } = await season();
  const lines = [SO1, SO3, SO4].map((so) => seasonLineWords("Peach galette", so, seasonOutLabel(so, TODAY)));
  for (const line of [...lines, SEASON_ONLY_HEADLINE]) {
    assert.doesNotMatch(line, /\bStarts\b|is on sale from|no longer available|\bbag\b/i, line);
  }
});
