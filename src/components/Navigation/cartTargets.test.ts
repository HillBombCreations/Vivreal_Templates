/**
 * F813 (release D, backlog F813; design-f749-seasonal-products.md 15 F-3): the
 * cart's Remove item and its Remove from cart button are 44 px (PH-5). The cart
 * panel's Close is F772's (cardDialogs.test.ts). TPL-F418: the cart is the
 * engine's window, drawn here from Templates' mapper (src/lib/cart/cartWindow.ts),
 * so the buttons are read as the engine draws them.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buttonTagBefore, classTokens, drawCart } from "../../testSupport/cartWindowRender.ts";

/** A cart with a line checkout refused, so both buttons are drawn. */
const refusedCart = () =>
  drawCart({ refused: { headline: "This item is not for sale right now.", lines: [{ name: "Sourdough loaf" }], onRemove: () => {} } });

async function buttons(): Promise<{ remove: string[]; removeRefused: string[] }> {
  const html = await refusedCart();
  return {
    remove: classTokens(buttonTagBefore(html, 'aria-label="Remove Sourdough loaf"')),
    removeRefused: classTokens(buttonTagBefore(html, ">Remove from cart<")),
  };
}

test("F813 ALLOW: the line's Remove is 44 by 44 and Remove from cart 44 tall", async () => {
  const { remove, removeRefused } = await buttons();
  assert.ok(remove.includes("h-11") && remove.includes("w-11"), remove.join(" "));
  assert.ok(removeRefused.includes("h-11"), removeRefused.join(" "));
});

test("F813 REFUSE: neither is 32 px (h-8) any more", async () => {
  const { remove, removeRefused } = await buttons();
  assert.ok(!remove.includes("h-8") && !remove.includes("w-8"));
  assert.ok(!removeRefused.includes("h-8"));
  // Control: the class reader sees a 32 px button when one is drawn.
  assert.deepEqual(classTokens('<button class="h-8 w-8">'), ["h-8", "w-8"]);
});
