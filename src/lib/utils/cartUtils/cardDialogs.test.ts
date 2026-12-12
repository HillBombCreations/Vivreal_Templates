/**
 * F771 A2 and F772 A2n (release D, design-f771-resale-product-page.md 5, 13;
 * T-2 and T-3): the "Added to your cart" card and the cart panel are Radix
 * Dialogs (Escape closes them, focus moves in and back), each Close is 44 px,
 * and the card closes itself by one rule, `cardCloseAt`.
 *
 * The two components are `use client` React modules the plain-Node runner
 * cannot load, so their comment-stripped source is read, as CartDialog.test.ts
 * does; the close rule is a pure export, read by calling it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as cartUtils from "./index.ts";
import { buttonTagBefore, classTokens, drawCart, engineSource } from "../../../testSupport/cartWindowRender.ts";

const CARD = new URL("../../../components/PageTemplates/ProductDetailClient/FloatingCartDialog.tsx", import.meta.url);
const PANEL = new URL("../../../components/Navigation/CartDialog.tsx", import.meta.url);

function code(url: URL): string {
  return readFileSync(url, "utf8")
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

/** A hand-built overlay: a plain element of its own pinned over the whole screen. */
const HAND_BUILT_OVERLAY = /<(div|section|button)\b[^>]*className="[^"]*\bfixed inset-0\b/;

test("T-2 ALLOW: no input, the card closes 10 s after it opens", () => {
  assert.equal(typeof cartUtils.cardCloseAt, "function", "cardCloseAt is exported");
  assert.equal(cartUtils.ADDED_CARD_CLOSE_MS, 10_000);
  assert.equal(cartUtils.cardCloseAt([{ type: "open", at: 1_000 }]), 11_000);
});

test("T-2 REFUSE: focus moved inside at 4 s holds it; it closes 10 s after focus leaves; a pointer over it holds it", () => {
  assert.equal(typeof cartUtils.cardCloseAt, "function", "cardCloseAt is exported");
  const opened = { type: "open", at: 0 } as const;
  const focusIn = { type: "focusin", at: 4_000 } as const;
  assert.equal(cartUtils.cardCloseAt([opened, focusIn]), null, "held while focus is inside");
  assert.equal(cartUtils.cardCloseAt([opened, focusIn, { type: "focusout", at: 15_000 }]), 25_000);
  assert.equal(cartUtils.cardCloseAt([opened, { type: "pointerenter", at: 2_000 }]), null, "held while pointed at");
  // Pointer leaves while focus is still inside: still held.
  assert.equal(cartUtils.cardCloseAt([opened, focusIn, { type: "pointerenter", at: 5_000 }, { type: "pointerleave", at: 6_000 }]), null);
  // A second opening starts the clock again.
  assert.equal(cartUtils.cardCloseAt([opened, focusIn, { type: "open", at: 30_000 }]), 40_000);
});

test("T-2 ALLOW: the card is a Radix Dialog with a title, focus moved in and back, a 44 px close", () => {
  const src = code(CARD);
  assert.match(src, /from "@radix-ui\/react-dialog"/);
  assert.match(src, /<Dialog\.Title\b/);
  assert.match(src, /onOpenAutoFocus=/, "focus moves to the heading on open");
  assert.match(src, /onCloseAutoFocus=[\s\S]*openerRef\.current\?\.focus\(\)/, "every close returns focus to Add to cart");
  assert.match(src, /<Dialog\.Close asChild>\s*<button[^>]*className="h-11 w-11\b/, "Close is 44 by 44");
  assert.match(src, /cardCloseAt\(/, "the close rule is the pure export");
  assert.match(src, /line-clamp-2/, "the name wraps to two lines");
});

test("T-2 REFUSE: the card draws no overlay of its own and closes on no wall-clock timer of its own", () => {
  const src = code(CARD);
  assert.doesNotMatch(src, HAND_BUILT_OVERLAY, "no hand-built fixed inset-0 overlay");
  assert.doesNotMatch(src, /setTimeout\(\(\) => onClose\(\), 10000\)/, "no fixed 10 s timer beside the rule");
  // The check sees a planted hand-built overlay.
  assert.match('<div className="fixed inset-0 z-[80] pointer-events-none">', HAND_BUILT_OVERLAY);
});

test("T-3 ALLOW: the cart panel is the engine's window, whose shell behaves as the Radix Dialog did, with a 44 px close", async () => {
  // TPL-F418 (REN-F418 (b)): the engine's window owns the shell: focus in and back, Tab kept inside,
  // Escape and the scrim close it, never while checkout is starting, named by its title.
  const src = code(PANEL);
  assert.match(src, /<EngineCartDialog\b/);
  const html = await drawCart();
  const panel = /<section role="dialog" aria-modal="true" aria-labelledby="([^"]+)"/.exec(html);
  assert.ok(panel, "a modal dialog");
  assert.match(html, new RegExp(`<div id="${panel[1]}"[^>]*>Your cart<`), "named by its title");
  const close = classTokens(buttonTagBefore(html, 'aria-label="Close cart"'));
  assert.ok(close.includes("h-11") && close.includes("w-11"), "Close cart is 44 by 44");
  const shell = engineSource("chrome/dialogShell.js");
  for (const part of ["Escape", "Tab", "focus("]) assert.ok(shell.includes(part), `the engine's shell handles ${part}`);
});

test("T-3 REFUSE: no hand-built section role=dialog and no overlay of its own", () => {
  const src = code(PANEL);
  assert.doesNotMatch(src, /<section\s+role="dialog"/);
  assert.doesNotMatch(src, HAND_BUILT_OVERLAY);
});
