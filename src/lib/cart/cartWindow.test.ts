/**
 * TPL-F418 (release E, `design-R-F418.md` 6): the live cart's drawing is the engine's one cart window,
 * fed by Templates' mapper (./cartWindow.ts). These specs call the mapper and draw the engine's REAL
 * window (its dist module, the pinned engine) with what it returns.
 *
 *   ALLOW: each part of design section 1 (P2 to P16), given its state, is drawn; every cart string reads
 *          word for word what Templates drew at 7ff9afb6 (Templates' own constants, and the literals its
 *          drawing held, pinned here).
 *   REFUSE: a cart state the mapper drops (a stock line, a season line, a refusal, and every other part)
 *          is not drawn, each paired with its state; a required Square question left empty holds
 *          Checkout with the cursor in its box.
 *
 * The money libraries (cartQuote, cartStock, couponPreview, promoCodeRestore, checkoutRequest) keep their
 * own unchanged specs; the dialog's hold and catch are pinned on its source in CartDialog.test.ts,
 * cartAsks.questions.test.ts and cartCheckoutRefusal.test.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { stripComments } from "../source/stripComments.ts";
import { SALE_ENDED_COPY, parseCartQuote } from "../cartQuote.ts";
import { REMOVE_UNAVAILABLE_LABEL } from "../cartStock.ts";
import { SEASON_ONLY_HEADLINE, type SeasonOut } from "../seasonOut.ts";
import { ANSWER_NEEDED, ANSWER_PLACEHOLDER, JOIN_BOX_LINE, QUESTION_OPTIONAL, joinBoxLabel } from "./cartAsks.ts";
import {
  CART_DEFAULTS,
  CHOOSE_DELIVERY_DAY,
  CHOOSE_SHIPPING,
  DELIVERY_DAY_NOTE,
  FREE_SHIPPING,
  FULFILMENT_LABELS,
  NO_PICKUP_TIMES,
  NO_WAY_TO_GET_ORDER,
  readCartSettings,
} from "./cartSettings.ts";
import { cartWindowLines, cartWindowProps, cartWindowQuestions, cartWindowRefused, focusAnswerBoxIn, type AnswerBox } from "./cartWindow.ts";
import {
  CART_MUTED_LABEL,
  NO_HANDLERS,
  buttonTagBefore,
  cartState,
  drawCart,
  engineCartWords,
  engineSource,
  escapeRegExp,
  renderCartWindow,
} from "../../testSupport/cartWindowRender.ts";
import type { Cart } from "@/types/Cart";

const ENGINE_ITEM_ACTION = new URL("../../../node_modules/@hillbombcreations/site-renderer/dist/lib/itemAction.js", import.meta.url);
const dialog = stripComments(fs.readFileSync(new URL("../../components/Navigation/CartDialog.tsx", import.meta.url), "utf8"));

/** The engine's own season words, by its dist path (the barrel loads next/link). */
async function engineSeasonLabel(today: string): Promise<(season: SeasonOut) => string | undefined> {
  const { seasonOutLabel } = (await import(ENGINE_ITEM_ACTION.href)) as { seasonOutLabel: (s: unknown, today: string) => string | undefined }; // a dist leaf
  return (season) => seasonOutLabel(season, today);
}

/* Words, word for word */

/** Every literal Templates' drawing held at 7ff9afb6 (CartDialog.tsx, CartChoices.tsx), with the engine word that now draws it. */
const DRAWN_AT_BASE: ReadonlyArray<[string, string]> = [
  ["CART_KEEP_SHOPPING", "Keep shopping"],
  ["CART_NO_ITEMS_YET", "No items yet"],
  ["CART_EMPTY_SUBTEXT", "Add something you love and it'll show up here."],
  ["CART_CLOSE", "Close cart"],
  ["CART_ITEM_IMAGE_ALT", "Cart item"],
  ["CART_REMOVE_ITEM", "Remove item"],
  ["CART_DECREASE", "Decrease quantity"],
  ["CART_INCREASE", "Increase quantity"],
  ["CART_WAS", "Was "],
  ["CART_NOW", "Now "],
  ["CART_PROMO_CODE", "Promo code"],
  ["CART_ENTER_CODE", "Enter code"],
  ["CART_APPLY", "Apply"],
  ["CART_REMOVE_CODE", "Remove promo code"],
  ["CART_SUBTOTAL", "Subtotal"],
  ["CART_TOTAL", "Total"],
  ["CART_STARTING_CHECKOUT", "Starting checkout…"],
  ["CART_SECURE_CHECKOUT", "You'll be redirected to a secure checkout."],
  ["CART_FULFILMENT_GROUP", "How you get your order"],
  ["CART_YOUR_ZIP", "Your ZIP"],
  ["CART_CHECK_ZIP", "Check your ZIP"],
  ["CART_DELIVERY_DAY", "Delivery day"],
  ["CART_PICKUP_TIME", "Pickup time"],
  ["CART_PICKUP_DAY", "Pickup day"],
  ["CART_PICK_A_TIME", "Pick a time"],
];

test("ALLOW (words): every string Templates' cart drew reads word for word in the engine's window", async () => {
  const words = await engineCartWords();
  for (const [name, text] of DRAWN_AT_BASE) assert.equal(words[name], text, name);
  // Templates' own word constants, still read by its libraries, are the engine's words.
  const pairs: Array<[unknown, string]> = [
    [words.CART_TITLE, CART_DEFAULTS.title],
    [words.CART_EMPTY, CART_DEFAULTS.emptyText],
    [words.CART_CHECKOUT, CART_DEFAULTS.checkoutLabel],
    [words.CART_ANSWER_NEEDED, ANSWER_NEEDED],
    [words.CART_ANSWER_PLACEHOLDER, ANSWER_PLACEHOLDER],
    [words.CART_QUESTION_OPTIONAL, QUESTION_OPTIONAL],
    [words.CART_JOIN_LINE, JOIN_BOX_LINE],
    [words.CART_REMOVE_REFUSED, REMOVE_UNAVAILABLE_LABEL],
    [words.CART_SALE_ENDED, SALE_ENDED_COPY],
    [words.CART_NO_WAY_TO_GET_ORDER, NO_WAY_TO_GET_ORDER],
    [words.CART_CHOOSE_SHIPPING, CHOOSE_SHIPPING],
    [words.CART_FREE_SHIPPING, FREE_SHIPPING],
    [words.CART_DELIVERY_DAY_NOTE, DELIVERY_DAY_NOTE],
    [words.CART_CHOOSE_DELIVERY_DAY, CHOOSE_DELIVERY_DAY],
    [words.CART_NO_PICKUP_TIMES, NO_PICKUP_TIMES],
  ];
  for (const [engine, templates] of pairs) assert.equal(engine, templates);
  assert.deepEqual({ ...(words.CART_FULFILMENT_LABELS as object) }, { ...FULFILMENT_LABELS });
  // The words built from a value.
  const fn = (name: string) => words[name] as (...args: unknown[]) => string;
  for (const business of ["Sample Bakery", "Sample Bakery!", "  Sample Bakery.  "]) assert.equal(fn("cartJoinLabel")(business), joinBoxLabel(business));
  assert.equal(fn("cartCodeApplied")("SPRING10"), "SPRING10 applied");
  assert.equal(fn("cartDiscountLabel")("SPRING10"), "Discount (SPRING10)");
  assert.equal(fn("cartItemCount")(1), "1 item");
  assert.equal(fn("cartItemCount")(3), "3 items");
  assert.equal(fn("cartDeliverWithin")(10), "We deliver within 10 miles.");
  assert.equal(fn("cartPickupWhen")("Sat, Dec 13, 10:00 AM"), "Pickup Sat, Dec 13, 10:00 AM");
  // Engine 1.112.0: a line's three buttons name their line; a line with no name keeps the plain words pinned above.
  assert.equal(fn("cartRemoveLine")("Blue mug"), "Remove Blue mug");
  assert.equal(fn("cartOneFewer")("Blue mug"), "One fewer Blue mug");
  assert.equal(fn("cartOneMore")("Blue mug"), "One more Blue mug");
  assert.deepEqual([fn("cartRemoveLine")(""), fn("cartOneFewer")(" "), fn("cartOneMore")(undefined)], ["Remove item", "Decrease quantity", "Increase quantity"]);
});

test("REFUSE (words): a changed word is caught (control)", async () => {
  const words = await engineCartWords();
  assert.notEqual(words.CART_KEEP_SHOPPING, "Keep Shopping");
  assert.notEqual(words.CART_SECURE_CHECKOUT, "You'll be redirected to a secure Stripe checkout.");
});

/* P2, P3, P4: the header, the empty cart, each line */

test("ALLOW (P2, P3): the owner's title, the count, the brand mark; the empty cart's words", async () => {
  const html = await drawCart({ settings: readCartSettings({ title: "Your bag", emptyText: "Nothing here yet" }) });
  assert.ok(html.includes(">Your bag<") && html.includes(">1 item<") && html.includes('aria-label="Sample Bakery"'));
  const empty = await drawCart({ lines: [], settings: readCartSettings({ emptyText: "Nothing here yet" }) });
  assert.ok(empty.includes(">Nothing here yet<") && empty.includes(">No items yet<") && empty.includes(">Keep shopping<"));
  assert.match(buttonTagBefore(empty, ">Proceed to checkout<"), /\bdisabled=""/, "no live Checkout on an empty cart");
});

test("ALLOW and REFUSE (P4): the quoted price, the struck old price, the sale's name, the cap; a list price strikes nothing", async () => {
  const cart = {
    loaf: { _id: "p1", priceID: "price_loaf", name: "Sourdough loaf", price: "$9.00", quantity: 2, imageUrl: "", variant: "", stock: 2 },
  } as unknown as Cart; // only the fields the mapper reads
  const items = [{ id: "loaf", ...cart.loaf }];
  const quote = parseCartQuote({ lines: [{ priceId: "price_loaf", unitCents: 900, saleUnitCents: 700, saleName: "Winter sale", question: null }] });
  const onSale = cartWindowLines(items, quote, cart, null);
  assert.deepEqual(onSale[0], { id: "loaf", name: "Sourdough loaf", priceEach: 7, quantity: 2, priceWas: 9, saleName: "Winter sale", atCap: true, shippingNote: null });
  const html = await drawCart({ lines: onSale });
  // The struck price is the cart's muted ink (engine 1.106.0 takes the cart's inks from the site's surface tokens,
  // 4fafe24; 1.105.2 drew `text-black/40`); its words and their order are pinned with it.
  assert.match(
    html,
    new RegExp(`<span class="sr-only">Was </span><s class="${escapeRegExp(CART_MUTED_LABEL)}">\\$9\\.00</s> <span class="sr-only">Now </span>\\$7\\.00`),
  );
  assert.ok(html.includes(">Winter sale<"));
  assert.match(buttonTagBefore(html, 'aria-label="One more Sourdough loaf"'), /\baria-disabled="true"/, "Increase is off at the cap");
  const listed = cartWindowLines(items, null, { loaf: { ...cart.loaf, stock: 9 } } as unknown as Cart, "No shipping");
  assert.equal(listed[0].priceWas, null);
  assert.equal(listed[0].priceEach, 9, "the list price, through the tolerant parser");
  const plain = await drawCart({ lines: listed });
  assert.ok(!plain.includes("<s ") && !plain.includes("Winter sale"), "nothing struck, no sale name");
  assert.doesNotMatch(buttonTagBefore(plain, 'aria-label="One more Sourdough loaf"'), /\bdisabled=""|\baria-disabled=/, "below the cap, Increase is on");
  assert.ok(plain.includes(">No shipping<"), "the line's shipping words, as the dialog decided them");
  assert.ok(!(await drawCart({ lines: [{ ...listed[0], shippingNote: null }] })).includes("shipping<"), "null draws no shipping words");
});

/* P5: Square's questions and the hold */

test("REFUSE (P5): a required Square question left empty holds Checkout with the cursor in its box", async () => {
  const questions = cartWindowQuestions([
    { productId: "cookies", line: "SQVAR_COOKIES", question: "Which cookies go in your box?", required: true },
    { productId: "cake", line: "SQVAR_CAKE", question: "What name goes on the cake?", required: false },
  ]);
  // The window marks the held box and says why.
  const held = await drawCart({ questions, answerNeeded: "cookies" });
  assert.match(held, /<input id="vr-cart-answer-cookies"[^>]*aria-invalid="true"[^>]*aria-describedby="vr-cart-answer-cookies-needed"/);
  assert.match(held, new RegExp(`<div id="vr-cart-answer-cookies-needed" role="alert"[^>]*>${ANSWER_NEEDED}</div>`));
  assert.match(held, /<input id="vr-cart-answer-cake"[^>]*aria-invalid="false"/, "only the held box");
  const free = await drawCart({ questions, answerNeeded: null });
  assert.ok(!free.includes(ANSWER_NEEDED) && !free.includes('aria-invalid="true"'), "control: nothing held, nothing marked");
  // The cursor: each box the window hands over is kept by product, and the held one gets the focus.
  const calls: string[] = [];
  const box = (name: string): AnswerBox => ({
    focus: () => calls.push(`focus ${name}`),
    scrollIntoView: (o) => calls.push(`scroll ${name} ${o.block}`),
  });
  const boxes: Record<string, AnswerBox | null> = { cookies: box("cookies"), cake: box("cake") };
  assert.equal(focusAnswerBoxIn(boxes, "cookies"), true);
  assert.deepEqual(calls, ["focus cookies", "scroll cookies center"], "the cursor in the held box, scrolled into view, and no other");
  assert.equal(focusAnswerBoxIn({ ...boxes, cookies: null }, "cookies"), false, "a box not drawn yet stays pending for the re-quote");
  assert.equal(focusAnswerBoxIn({}, "cookies"), false);
  // The wiring each side: the engine hands every box over as it mounts, the dialog keeps it, Checkout holds.
  assert.match(engineSource("chrome/CartDialog.js"), /ref: \(el\) => onQuestionBox\?\.\(q\.productId, el\)/, "the engine's handle");
  assert.match(dialog, /onQuestionBox=\{onQuestionBox\}/);
  assert.match(dialog, /const onQuestionBox = \(productId: string, element: HTMLInputElement \| null\) => \{\s*answerBoxes\.current\[productId\] = element;\s*\};/);
  assert.match(dialog, /const focusAnswerBox = \(productId: string\): boolean => focusAnswerBoxIn\(answerBoxes\.current, productId\);/);
  const holdAt = dialog.indexOf("const missing = unansweredRequired(asked, answers);");
  assert.match(dialog.slice(holdAt, dialog.indexOf("await handleCheckout(", holdAt)), /if \(missing\) \{\s*setAnswerNeeded\(missing\.productId\);\s*if \(!focusAnswerBox\(missing\.productId\)\) pendingAnswerFocus\.current = missing\.productId;\s*return;\s*\}/);
});

test("ALLOW (P5): an answered box shows its answer; the needed mark goes once it holds words", async () => {
  const questions = cartWindowQuestions([{ productId: "cookies", line: "SQVAR_COOKIES", question: "Which cookies go in your box?", required: true }]);
  assert.match(await drawCart({ questions, answers: { cookies: "Oatmeal" } }), /<input id="vr-cart-answer-cookies"[^>]*value="Oatmeal"/);
  assert.match(dialog, /if \(answerNeeded === productId && value\.trim\(\)\) setAnswerNeeded\(null\);/);
});

/* P7, P11: the promo code and the totals */

test("ALLOW and REFUSE (P7, P11): an applied code that takes something off shows its chip, discount and Total; one that takes nothing shows no discount", async () => {
  const applied = await drawCart({ showsPromo: true, appliedCode: "SPRING10", discount: 1.5, subtotal: 9, total: 7.5 });
  assert.ok(applied.includes(">SPRING10 applied<") && applied.includes(">Discount (SPRING10)<") && applied.includes("−$1.50") && applied.includes(">$7.50<"));
  assert.ok(applied.includes('aria-label="Remove promo code"'));
  const nothingOff = await drawCart({ showsPromo: true, appliedCode: "SPRING10", discount: 0, subtotal: 9, total: 9 });
  assert.ok(!nothingOff.includes("Discount") && !nothingOff.includes(">Total<"), "RW3-4: no discount line, no Total");
  const noCode = await drawCart({ showsPromo: true, appliedCode: null, discount: 1.5, subtotal: 9, total: 7.5 });
  assert.ok(!noCode.includes("Discount") && !noCode.includes(">Total<"), "no code applied: no discount line, whatever the figure");
  const refusedCode = await drawCart({ showsPromo: true, codeError: "That code isn't valid." });
  assert.ok(refusedCode.includes(">That code isn't valid.<") && refusedCode.includes('aria-invalid="true"'));
  assert.ok((await drawCart({ showsPromo: true, applyingCode: true })).includes("animate-spin"), "a code being checked");
});

/* CART-TAX-FLAG (engine 1.105.2): the tax line, from Client's site data to the engine's window */

const siteDataSource = stripComments(fs.readFileSync(new URL("../api/siteData/index.tsx", import.meta.url), "utf8"));

/** The committed `salesTax:` expression in `source`, run with `name` bound to a value (the code itself, not a copy). */
function committedSalesTax(source: string, name: string, where: string): (value: unknown) => unknown {
  const line = /\bsalesTax: ([^,\n]+),/.exec(source);
  assert.ok(line, `${where} passes a salesTax value`);
  return (value) => vm.runInNewContext(line[1], { [name]: value });
}

/** getSiteData's read of Client's top-level key. */
const siteDataSalesTax = () => committedSalesTax(siteDataSource, "raw", "getSiteData");
/** The dialog's prop, from the site data it holds. */
const dialogSalesTax = () => committedSalesTax(dialog, "siteData", "the cart dialog");

/** The engine's line, as it draws it (1.106.0's `CartDialog.js`: its ink from the site's surface tokens, engine 4fafe24). */
const TAX_LINE = '<div class="mt-1 text-sm text-[color-mix(in_srgb,var(--text-primary,#0b1220)_80%,var(--surface,#fff))]" data-cart-tax-line="">Any tax is added at checkout</div>';

test("ALLOW (CART-TAX-FLAG): site data with salesTax true gives the cart salesTax true, and the engine's line shows once under the subtotal", async () => {
  const fromSite = dialogSalesTax();
  const salesTax = fromSite({ salesTax: siteDataSalesTax()({ salesTax: true }) });
  assert.equal(salesTax, true);
  const props = cartWindowProps(cartState({ salesTax: salesTax === true }), NO_HANDLERS);
  assert.equal(props.salesTax, true, "the mapper hands it to the engine");
  assert.equal((await engineCartWords()).CART_TAX_AT_CHECKOUT, "Any tax is added at checkout", "the engine owns the words");
  const html = await renderCartWindow(props);
  assert.equal(html.split(TAX_LINE).length - 1, 1, "the line, once");
  assert.ok(html.indexOf(">Subtotal<") < html.indexOf(TAX_LINE), "under the subtotal");
});

test('REFUSE (CART-TAX-FLAG): absent, false or the string "true" give the cart salesTax false, and no line is drawn', async () => {
  const fromSite = dialogSalesTax();
  const fromRaw = siteDataSalesTax();
  const cases: ReadonlyArray<[string, Record<string, unknown>]> = [
    ["absent", {}],
    ["false", { salesTax: false }],
    ['the string "true"', { salesTax: "true" }],
    ["1", { salesTax: 1 }],
    ["null", { salesTax: null }],
  ];
  for (const [name, value] of cases) {
    assert.equal(fromRaw(value), false, `getSiteData, ${name}`);
    assert.equal(fromSite(value), false, `the cart dialog, ${name}`);
  }
  assert.equal(fromSite(null), false, "no site data");
  assert.equal(fromSite(undefined), false, "no site data");
  // A stray `siteDetails.values.salesTax` never wins: the top-level read is set after the values spread.
  const spreadAt = siteDataSource.indexOf("...originSource,");
  assert.ok(spreadAt >= 0 && spreadAt < siteDataSource.indexOf("salesTax: raw."), "the top-level read comes after the values spread");
  const off = await drawCart({ salesTax: false });
  assert.ok(!off.includes("data-cart-tax-line") && !off.includes("Any tax"), "an untaxed shop: no line");
  assert.ok(!(await drawCart({ salesTax: true, lines: [] })).includes("data-cart-tax-line"), "an empty cart: no line (the engine's rule)");
  // Templates draws no tax words of its own: the engine owns them.
  const mapper = stripComments(fs.readFileSync(new URL("./cartWindow.ts", import.meta.url), "utf8"));
  for (const [file, text] of [["CartDialog.tsx", dialog], ["cartWindow.ts", mapper]]) {
    assert.ok(!/tax is added|any tax/i.test(text), `${file} draws no tax words`);
  }
});

/* P6, P8 to P16: every other part, each with its state and without it */

test("ALLOW and REFUSE (P6, P8 to P16): each part is drawn with its state and never without it", async () => {
  const today = "2026-12-08";
  const seasonLabel = await engineSeasonLabel(today);
  const refused = cartWindowRefused(
    {
      headline: SEASON_ONLY_HEADLINE,
      lines: [{ name: "Pumpkin pie", season: { kind: "back", day: "2027-09-01" } }, { name: "Shirts" }],
      showRemove: true,
    },
    seasonLabel,
    () => {},
  );
  assert.ok(refused?.onRemove, "the one Remove when any line is refused");
  const parts: Array<[string, Parameters<typeof drawCart>[0], string]> = [
    ["P6 a shop rule's refusal", { ruleNotice: "That pickup time is no longer available. Pick another." }, "That pickup time is no longer available. Pick another."],
    ["P6 the delivery line", { deliveryLine: "Delivery $5" }, ">Delivery $5<"],
    ["P8 the stock line", { stockNotice: "We only have 2 Sourdough loaf left, so your cart now has 2." }, "We only have 2 Sourdough loaf left"],
    ["P9 the refusal's headline", { refused }, SEASON_ONLY_HEADLINE],
    ["P9 the season line", { refused }, "Pumpkin pie is out of season. Back on Sep 1, 2027."],
    ["P9 the other names", { refused }, ">Shirts<"],
    ["P9 the one Remove", { refused }, `>${REMOVE_UNAVAILABLE_LABEL}<`],
    ["P10 the sale ended", { saleEnded: true }, SALE_ENDED_COPY],
    ["P11 what the total leaves out", { totalLeavesOut: "The total leaves out Shirts." }, "The total leaves out Shirts."],
    ["P12 the shipping line", { shippingLine: "Shipping from $6, free over $50" }, "Shipping from $6, free over $50"],
    ["P13 the minimum", { belowMinimum: "Minimum order $20. Add $11 more." }, "Minimum order $20. Add $11 more."],
    ["P14 the join box", { joinBusinessName: "Sample Bakery" }, joinBoxLabel("Sample Bakery")],
    ["P15 the checkout refusal", { checkoutError: "This item is not for sale right now." }, "This item is not for sale right now."],
  ];
  const base = await drawCart();
  for (const [part, state, words] of parts) {
    assert.ok((await drawCart(state)).includes(words), `${part}: drawn with its state`);
    assert.ok(!base.includes(words), `${part}: never drawn without it`);
  }
  // P14 starts unticked and shows the shopper's tick; P16 Checkout is off for a missing choice.
  assert.doesNotMatch(await drawCart({ joinBusinessName: "Sample Bakery" }), /type="checkbox"[^>]*checked=""/);
  assert.match(await drawCart({ joinBusinessName: "Sample Bakery", joinTicked: true }), /type="checkbox"[^>]*checked=""/);
  assert.match(buttonTagBefore(await drawCart({ choiceMissing: true }), ">Proceed to checkout<"), /\bdisabled=""/);
  assert.doesNotMatch(buttonTagBefore(base, ">Proceed to checkout<"), /\bdisabled=""/, "control: Checkout is on in the base cart");
  assert.ok((await drawCart({ loading: true })).includes("Starting checkout…"), "P16 while checkout starts");
  // The no-way sentence replaces the join box and Checkout.
  const noWay = await drawCart({ noWayToGetOrder: true, joinBusinessName: "Sample Bakery" });
  assert.ok(noWay.includes(NO_WAY_TO_GET_ORDER) && !noWay.includes(joinBoxLabel("Sample Bakery")) && !noWay.includes(">Proceed to checkout<"));
});

test("REFUSE (P9): with no Remove allowed, none is drawn; an over season says so", async () => {
  const seasonLabel = await engineSeasonLabel("2026-12-08");
  const refused = cartWindowRefused({ headline: "Gone.", lines: [{ name: "Cider", season: { kind: "over" } }], showRemove: false }, seasonLabel, () => {});
  assert.equal(refused?.onRemove, undefined);
  const html = await drawCart({ refused });
  assert.ok(html.includes("The season for Cider is over.") && !html.includes(`>${REMOVE_UNAVAILABLE_LABEL}<`));
  assert.equal(cartWindowRefused(null, seasonLabel, () => {}), null, "nothing refused, nothing drawn");
});

test("REFUSE: the dialog keeps no drawing of its own and hands every part to the engine's window", () => {
  assert.match(dialog, /<EngineCartDialog\b/);
  assert.doesNotMatch(dialog, /<(div|section|button|input|label)\b/, "no element of its own");
  assert.doesNotMatch(dialog, /@radix-ui\/react-dialog|from "\.\/CartChoices"/, "no second shell, no second set of choices");
  assert.ok(!fs.existsSync(new URL("../../components/Navigation/CartChoices.tsx", import.meta.url)), "the choices moved whole into the engine");
});
