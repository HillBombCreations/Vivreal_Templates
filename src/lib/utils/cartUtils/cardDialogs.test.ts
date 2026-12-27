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
import { readFileSync, readdirSync } from "node:fs";
import * as cartUtils from "./index.ts";
import { drawnRatio } from "@hillbombcreations/site-renderer/contrast";
import { buttonTagBefore, classTokens, drawCart, engineSource } from "../../../testSupport/cartWindowRender.ts";
import { jsxTags, type JsxTag } from "../../../testSupport/jsxSweep.ts";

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

/* A checkout that did not start says so in the card (ACC-5), and the card waits to be read. */

test("[A11Y ACC-5 ALLOW] a held card never closes itself, whatever the shopper does, and gets its 10 s back when it is let go", () => {
  const held = [{ type: "open", at: 0 }, { type: "hold", at: 3_000 }] as const;
  assert.equal(cartUtils.cardCloseAt(held), null);
  assert.equal(cartUtils.cardCloseAt([...held, { type: "pointerenter", at: 4_000 }, { type: "pointerleave", at: 5_000 }, { type: "focusin", at: 6_000 }, { type: "focusout", at: 7_000 }]), null);
  assert.equal(cartUtils.cardCloseAt([...held, { type: "release", at: 60_000 }]), 70_000);
  assert.equal(cartUtils.cardCloseAt([...held, { type: "focusin", at: 4_000 }, { type: "release", at: 60_000 }]), null, "the shopper is still in it");
});

test("[A11Y ACC-5 REFUSE] letting go of a card nothing held does not start its clock again", () => {
  assert.equal(cartUtils.cardCloseAt([{ type: "open", at: 0 }, { type: "release", at: 9_000 }]), 10_000);
});

test("[A11Y ACC-5 ALLOW] a checkout that took longer than those 10 s and did not start leaves the card open", () => {
  // The walk of a slow failure: pressed at 2 s with the pointer, which left at once; the answer came at 25 s.
  const slow = [{ type: "open", at: 0 }, { type: "pointerenter", at: 1_000 }, { type: "hold", at: 2_000 }, { type: "pointerleave", at: 2_100 }] as const;
  assert.equal(cartUtils.cardCloseAt(slow), null);
  // The same events with nothing holding the card: it would have closed at 12.1 s, before the line was drawn.
  assert.equal(cartUtils.cardCloseAt(slow.filter((e) => e.type !== "hold")), 12_100);
});

/** What the card does as the cart opens from the page's header, and what makes it look again. */
const cartOpens = (src: string): string[] => /if \((open && openCartMenu[^)]*)\) onClose\(\);\s*\}, \[([^\]]*)\]\);/.exec(src)?.slice(1) ?? [];

test("[A11Y ACC-5 ALLOW] the card goes when the cart opens from the header, so its line never sits over the cart's buttons", () => {
  // Not while a checkout starts: its failure would then go unsaid. Nor when one fails under an open cart.
  assert.deepEqual(cartOpens(code(CARD)), ["open && openCartMenu && !loadingCheckout", "openCartMenu"]);
});

test("[A11Y ACC-5 REFUSE] the check fails a card that also goes as a checkout fails under the open cart", () => {
  assert.notDeepEqual(cartOpens("useEffect(() => {\n    if (open && openCartMenu && !loadingCheckout) onClose();\n  }, [openCartMenu, loadingCheckout]);"), ["open && openCartMenu && !loadingCheckout", "openCartMenu"]);
});

/** The steps the card takes as it closes, in order. */
const closing = (src: string): string[] =>
  (/onCloseAutoFocus=\{\(e\) => \{([\s\S]*?)\n {10}\}\}/.exec(src)?.[1] ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
/** The opener has the focus before the cart opens, so the cart returns it there; an open cart keeps it. */
const handsOver = (steps: string[]): boolean => {
  const [kept, back, opens] = ["if (openCartMenu) return;", "openerRef.current?.focus();", "if (toCart) setOpenCartMenu(true);"].map((s) => steps.indexOf(s));
  return kept >= 0 && kept < back && back < opens;
};

test("[A11Y ACC-5 ALLOW] View cart: the card gives the focus back first, and then the cart opens and takes it", () => {
  const src = code(CARD);
  assert.ok(handsOver(closing(src)), closing(src).join(" / "));
  assert.match(src, /const handleOpenCart = \(\) => \{\s*if \(disableButtons\) return;\s*toCartRef\.current = true;\s*onClose\(\);\s*\};/, "one way to the cart");
});

test("[A11Y ACC-5 REFUSE] the check fails a card that takes the focus from the cart it opened", () => {
  assert.ok(!handsOver(["e.preventDefault();", "openerRef.current?.focus();"]));
  assert.ok(!handsOver(["if (openCartMenu) return;", "if (toCart) setOpenCartMenu(true);", "openerRef.current?.focus();"]));
});

test("[A11Y ACC-5 ALLOW] the card's line is the approved one, and it names the button that is there", () => {
  assert.equal(cartUtils.ADDED_CARD_CHECKOUT_FAILED, "We could not start checkout. Everything is still in your cart. Press View cart and check out from there.");
  assert.ok(cartUtils.viewCartLabel(2).startsWith("View cart"));
});

test("[A11Y ACC-5 ALLOW] the card is held while a checkout starts and while the line shows, and by nothing else", () => {
  const src = code(CARD);
  assert.match(src, /const held = loadingCheckout \|\| checkoutFailed;/);
  assert.match(src, /record\(held \? "hold" : "release"\);/);
  assert.match(src, /const checkoutFailed = failedCart === cart;/, "another cart takes the line away");
  assert.doesNotMatch(src, /\bsetCart\b/, "a failed checkout leaves the cart as it was");
});

/** Whether the card marks the cart as it is when the checkout fails: the one it was pressed with may be gone by then. */
const marksNewestCart = (src: string): boolean =>
  /const cartRef = useRef\(cart\);\s*useEffect\(\(\) => \{\s*cartRef\.current = cart;\s*\}, \[cart\]\);/.test(src) &&
  /\bsetFailedCart\(cartRef\.current\);/.test(src) &&
  !/\bsetFailedCart\(cart\)/.test(src);

test("TPL-CART-CHANGED-MID-CHECKOUT ALLOW: a cart changed while the checkout starts still gets the line", () => {
  assert.ok(marksNewestCart(code(CARD)));
});

test("TPL-CART-CHANGED-MID-CHECKOUT REFUSE: the check fails the cart of the press, and a cart never followed", () => {
  const followed = "const cartRef = useRef(cart); useEffect(() => { cartRef.current = cart; }, [cart]);";
  assert.ok(marksNewestCart(`${followed} setFailedCart(cartRef.current);`), "control");
  assert.ok(!marksNewestCart(`${followed} setFailedCart(cart);`));
  assert.ok(!marksNewestCart("const cartRef = useRef(cart); setFailedCart(cartRef.current);"));
});

/** Whether both of the card's holds end however its checkout ends, the pay page on its way included. */
const letsGo = (src: string): boolean => {
  const end = /await handleCheckout\([\s\S]*?\} finally \{([^}]*)\}/.exec(src)?.[1] ?? "";
  return end.includes("setLoadingCheckout(false);") && end.includes("setDisableButtons(false);");
};

test("TPL-BACK-AFTER-CHECKOUT ALLOW: a checkout that started leaves no hold, for the pay page may be stopped on its way", () => {
  assert.ok(letsGo(code(CARD)));
});

test("TPL-BACK-AFTER-CHECKOUT REFUSE: the check fails a card that lets go only when the checkout fails, or lets go of half", () => {
  const card = (end: string) => `try { await handleCheckout({ cart }); onClose(); } ${end}`;
  assert.ok(letsGo(card("catch (e) { say(e); } finally { setLoadingCheckout(false); setDisableButtons(false); }")), "control");
  assert.ok(!letsGo(card("catch (e) { setLoadingCheckout(false); setDisableButtons(false); }")));
  assert.ok(!letsGo(card("finally { setLoadingCheckout(false); }")));
});

const cardTags = (): JsxTag[] => jsxTags(readFileSync(CARD, "utf8"));
const saysSo = (tags: JsxTag[]): JsxTag | undefined => tags.find((t) => t.attrs.role === '"alert"');

test("[A11Y ACC-5 ALLOW] the card draws that line under its buttons, spoken as it appears, tied to Checkout, in an ink that reads", () => {
  const tags = cardTags();
  const line = saysSo(tags);
  assert.ok(line, "a line with role=alert");
  const checkout = tags.findIndex((t) => t.attrs.onClick === "{onCheckout}");
  assert.ok(checkout >= 0 && tags.indexOf(line) > checkout, "after both buttons");
  assert.equal(tags[checkout].attrs["aria-describedby"], `{checkoutFailed ? ${line.attrs.id.slice(1, -1)} : undefined}`);
  const ink = /\btext-\[(#[0-9a-f]{6})\]/.exec(line.attrs.className ?? "")?.[1];
  assert.ok(ink, "its own ink: a dark shop's is light");
  // On a computer the card is white at 90%, and a black page under it leaves #e6e6e6.
  for (const ground of ["#ffffff", "#e6e6e6"]) assert.ok((drawnRatio(ink, ground, 1) ?? 0) >= 4.5, `${ink} on ${ground}`);
});

test("[A11Y ACC-5 REFUSE] the search for the line sees a card without one", () => {
  assert.equal(saysSo(jsxTags('<div><button type="button" onClick={onCheckout}>Checkout</button><p className="text-xs">Hint</p></div>')), undefined);
});

/** The files that start a checkout and what each does with a failure: `true` when it puts words on screen. */
const DOORS = ["../../../components/Navigation/CartDialog.tsx", "../../../components/PageTemplates/ProductDetailClient/FloatingCartDialog.tsx", "../../cartAdapter.ts"];
const speaks = (src: string): boolean => {
  const at = src.indexOf("await handleCheckout(");
  const handled = src.slice(src.indexOf("catch (", at));
  return at >= 0 && /setCheckoutError\(checkoutRefusalLine\(|setFailedCart\(cartRef\.current\)|description: checkoutFailureWords\(/.test(handled);
};

test("[A11Y ACC-5 ALLOW] every place a checkout starts puts its failure on screen, and there are three", () => {
  const src = new URL("../../../", import.meta.url);
  const starts = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .filter((f) => /\bawait handleCheckout\(|\/api\/checkout"\)/.test(readFileSync(new URL(f.replaceAll("\\", "/"), src), "utf8")));
  // `cartUtils` holds the one request itself.
  assert.deepEqual(starts.map((f) => f.replaceAll("\\", "/")).sort(), [
    "components/Navigation/CartDialog.tsx",
    "components/PageTemplates/ProductDetailClient/FloatingCartDialog.tsx",
    "lib/cartAdapter.ts",
    "lib/utils/cartUtils/index.ts",
  ]);
  for (const door of DOORS) assert.ok(speaks(code(new URL(door, import.meta.url))), door);
});

test("[A11Y ACC-5 REFUSE] a failure that only reaches the console is not on screen", () => {
  assert.equal(speaks('try { await handleCheckout({ cart }); } catch (error) { console.error("Checkout error:", error); }'), false);
});

test("[A11Y ACC-5 ALLOW] Checkout on a cart emptied behind the card opens the cart, which says it is empty", () => {
  // `handleCheckout` sends nothing for an empty cart and returns, which used to close the card with no word.
  assert.match(code(CARD), /if \(Object\.keys\(cart\)\.length === 0\) \{\s*handleOpenCart\(\);\s*return;/);
});
