import { test, mock } from "node:test";
import { giveSite } from "../../testSupport/giveSite.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
import { stripComments } from "../../lib/source/stripComments.ts";
import { drawCart } from "../../testSupport/cartWindowRender.ts";

// Scoped to THIS file's process, as route.optionStock.test.ts: the loader stubs
// only `next/server` and resolves `@/x`, so the REAL checkout route runs and
// only the far upstream, VR_Client_API, is faked.
register(new URL("../../app/api/contact/testSupport/routeLoader.mjs", import.meta.url).href);

/**
 * D-76 (release D walk fix plan revision 9; walk B lane 8, L8-F546): QA
 * scratch-owner's cart (Free, so no promo box) pressed Checkout on a product
 * VR_Client_API will not sell at a zero price, the 409 came back, and the cart
 * showed nothing. The refusal went to `codeError`, whose line is drawn only
 * inside the promo box (`showsPromoBox`).
 *
 * The chain, hop by hop with only VR_Client_API faked: Client's 409
 * `not_for_sale` (the FP2-50 zero-price refusal, `listCommerce.js`
 * `notForSaleRefusal`, its envelope from `errorHandler.js`), the real
 * `/api/checkout` route's answer, the real `handleCheckout`'s throw, and the
 * cart's one line for it (`checkoutRefusalLine`). The dialog is a `.tsx`
 * client component this runner cannot load, so the catch is read from its
 * source with comments blanked (the CartDialog.test.ts pattern), and where each
 * refusal is drawn is read from the engine's window drawn with the mapper's
 * props (TPL-F418), on a shop with no promo box.
 */

const CLIENT_API = "https://client-api.test";
process.env.NEXT_PUBLIC_CLIENT_API = CLIENT_API;
// The invented id this spec used, built so no literal id is added.
giveSite(mock, { siteId: "6a".padEnd(21, "0") + "a01", credentials: { apiKey: "test-site-key" } });
delete process.env.NEXT_PUBLIC_SITE_URL;

type Reply = { status: number; body: Record<string, unknown> };
type RouteModule = { POST(request: unknown): Promise<Reply> };
type EdgeMapModule = { __resetEdgeSiteMapCacheForTests(): void };

/** Client's FP2-50 zero-price refusal, as its error handler sends it. */
const ZERO_PRICE_409 = { success: false, data: null, error: "This item is not for sale right now.", errorCode: "not_for_sale", ownerSafe: true };

/** One checkout through the real route; VR_Client_API answers `status` with `body`. */
async function routeReply(status: number, body: Record<string, unknown>): Promise<Reply> {
  const edgeMap = (await import("@/lib/edgeSiteMap")) as unknown as EdgeMapModule; // the same module instance the route reads
  edgeMap.__resetEdgeSiteMapCacheForTests();
  const { POST } = (await import("../../app/api/checkout/route.ts")) as unknown as RouteModule; // the real handler; its NextResponse is the loader's plain stand-in
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    if (url.startsWith(`${CLIENT_API}/tenant/siteDetails`)) {
      return Response.json({ success: true, data: { pages: [], siteDetails: { values: { lifecycleState: "live" } }, domainName: "shop.example.com", domainInformation: { live_url: "https://shop.example.com" } }, error: null });
    }
    if (url === `${CLIENT_API}/tenant/createCheckoutSession`) return Response.json(body, { status });
    throw new Error(`unexpected fetch: ${url}`);
  };
  try {
    return await POST({ headers: new Headers(), json: async () => ({ products: [{ price: "price_shirts", quantity: 1, name: "Shirts" }], requiresShipping: false, originUrl: "https://shop.example.com" }) });
  } finally {
    globalThis.fetch = realFetch;
  }
}

/** What the real `handleCheckout` throws when `/api/checkout` answers `reply`. */
async function bagThrow(reply: Reply): Promise<unknown> {
  const { handleCheckout } = await import("../../lib/utils/cartUtils/index.ts");
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json(reply.body, { status: reply.status })) as typeof fetch; // the route's own answer, replayed to the bag
  try {
    await handleCheckout({ cart: { shirts: { _id: "shirts", quantity: 1, name: "Shirts", price: "$0.00", priceID: "price_shirts", imageUrl: "", variant: "" } }, requiresShipping: false, originUrl: "https://shop.example.com" });
    return undefined;
  } catch (err) {
    return err;
  } finally {
    globalThis.fetch = realFetch;
  }
}

const dialog = stripComments(fs.readFileSync(new URL("./CartDialog.tsx", import.meta.url), "utf8"));

/** The catch of `onCheckout`, from `} catch (err) {` to its `} finally {`. */
function checkoutCatch(src: string): string {
  const start = src.indexOf("} catch (err) {", src.indexOf("const onCheckout = async () => {"));
  const end = src.indexOf("} finally {", start);
  assert.ok(start > -1 && end > start, "onCheckout's catch is found");
  return src.slice(start, end);
}

test("D-76 ALLOW: Client's zero-price 409, through the real route and the bag, is one line of words above Checkout", async () => {
  const { checkoutRefusalLine, CheckoutCouponError } = await import("../../lib/utils/cartUtils/index.ts");
  const reply = await routeReply(409, ZERO_PRICE_409);
  assert.equal(reply.status, 409);
  const err = await bagThrow(reply);
  assert.ok(err instanceof CheckoutCouponError, "the bag's fallback refusal, the one that used to land in the promo box");
  assert.equal(checkoutRefusalLine(err), "This item is not for sale right now. Remove it from your cart, then check out the rest.", "the route's own sentence");
  // The cart puts it in `checkoutError`, drawn as an alert directly above Checkout.
  assert.match(checkoutCatch(dialog), /setCheckoutError\(checkoutRefusalLine\(err\)\);/);
  assert.match(dialog, /\n\s*checkoutError,\n/, "the dialog hands it to the window");
  const html = await drawCart({ showsPromo: false, checkoutError: checkoutRefusalLine(err) });
  const line = /<div class="mt-3 text-xs font-medium" role="alert" data-cart-checkout-error="">This item is not for sale right now\. Remove it from your cart, then check out the rest\.<\/div><button type="button"[^>]*><span>Proceed to checkout<\/span><\/button>/;
  assert.match(html, line, "an alert, then the Checkout button and nothing between, on a shop with no promo box");
});

test("D-76 ALLOW: the line is never empty, and a line with no price reads its own words", async () => {
  const { checkoutRefusalLine, CheckoutLineError, CHECKOUT_NOT_STARTED_COPY, UNBUYABLE_LINE_MESSAGE } = await import("../../lib/utils/cartUtils/index.ts");
  assert.equal(checkoutRefusalLine(new CheckoutLineError(UNBUYABLE_LINE_MESSAGE)), UNBUYABLE_LINE_MESSAGE);
  assert.equal(checkoutRefusalLine(new Error("   ")), CHECKOUT_NOT_STARTED_COPY);
  assert.equal(checkoutRefusalLine("not an error"), CHECKOUT_NOT_STARTED_COPY);
  assert.equal(checkoutRefusalLine(undefined), CHECKOUT_NOT_STARTED_COPY);
});

test("D-76 REFUSE: no checkout refusal is drawn only inside the promo box (each refusal kind)", async () => {
  const caught = checkoutCatch(dialog);
  // Every kind `handleCheckout` throws, the notice each one sets, and that notice drawn on a shop with
  // no promo box (a shop without codes never shows one).
  const kinds: Array<[string, RegExp, Parameters<typeof drawCart>[0], string]> = [
    ["a shop rule", /if \(err instanceof CheckoutShopRuleError\) \{[\s\S]*?setRuleNotice\(/, { ruleNotice: "Rule words." }, "Rule words."],
    ["a line no longer sold", /if \(err instanceof CheckoutUnavailableError\) \{[\s\S]*?setUnavailable\(/, { refused: { headline: "Refused words.", lines: [{ name: "Shirts" }] } }, "Refused words."],
    ["a stock shortfall", /if \(err instanceof CheckoutStockError\) \{[\s\S]*?setStockNotice\(/, { stockNotice: "Stock words." }, "Stock words."],
    ["anything else (the bag's fallback)", /setCheckoutError\(checkoutRefusalLine\(err\)\);/, { checkoutError: "Fallback words." }, "Fallback words."],
  ];
  for (const [kind, sets, state, words] of kinds) {
    assert.match(caught, sets, `${kind}: the catch sets its notice`);
    const html = await drawCart({ showsPromo: false, ...state });
    assert.ok(!html.includes("Promo code"), `${kind}: control, no promo box`);
    assert.ok(html.includes(words), `${kind}: drawn on a shop with no promo box`);
  }
  assert.doesNotMatch(caught, /setCodeError\(/, "the code's line is the code's own: no checkout refusal goes there");
  // Control: the code's own line IS inside the box, so the check above can fail.
  assert.ok(!(await drawCart({ showsPromo: false, codeError: "Code words." })).includes("Code words."), "control: no box, no code line");
  assert.ok((await drawCart({ showsPromo: true, codeError: "Code words." })).includes("Code words."), "control: the code line is the box's");
});

test("D-76: a new press and a bag change each clear the line", () => {
  assert.match(dialog, /setUnavailable\(null\);\s*setCheckoutError\(null\);\s*try \{/, "cleared when Checkout is pressed again");
  assert.match(dialog, /setUnavailable\(null\);\s*setCheckoutError\(null\);\s*if \(promoCode && promoCode\.linesKey !== linesKey\)/, "cleared when the bag changes");
});

/*
 * Release E, ORDER-PAUSE (plan 4.4, SV-12): the business paused orders after this page was served, so the page still
 * drew Checkout. Client's 409 (VR_Client_API op/order-pause dc369a15 `ordersPauseRefusal`, its envelope from
 * `errorHandler.js` with `orders_paused` allowlisted) goes through the real route and the real bag; the cart shows the
 * business's own message when its site data has one, else W-S5.
 */
const ORDERS_PAUSED_409 = { success: false, data: null, error: "This shop is not taking orders right now.", errorCode: "not_for_sale", reason: "orders_paused", ownerSafe: true };

test("ORDER-PAUSE ALLOW: Client's orders paused 409, through the real route and the bag, is the business's message above Checkout, else W-S5", async () => {
  const { CheckoutOrdersPausedError } = await import("../../lib/utils/cartUtils/index.ts");
  const { ordersPausedLine, ORDERS_PAUSED_REFUSAL, CHECKOUT_ORDERS_PAUSED } = await import("../../lib/checkoutRequest.ts");
  const reply = await routeReply(409, ORDERS_PAUSED_409);
  assert.equal(reply.status, 409);
  assert.deepEqual(reply.body, { error: ORDERS_PAUSED_REFUSAL, reason: CHECKOUT_ORDERS_PAUSED }, "our own W-S5 and the reason, nothing else of Client's body");
  assert.equal(ORDERS_PAUSED_REFUSAL, "This shop is not taking orders right now.", "W-S5 as passed by VP-OP");
  const err = await bagThrow(reply);
  assert.ok(err instanceof CheckoutOrdersPausedError, "the bag's own error for it");
  assert.equal(ordersPausedLine("Back after the holidays!"), "Back after the holidays!", "the site data's message");
  assert.equal(ordersPausedLine(undefined), ORDERS_PAUSED_REFUSAL, "none: W-S5");
  assert.equal(ordersPausedLine("   "), ORDERS_PAUSED_REFUSAL, "blank: W-S5");
  const caught = checkoutCatch(dialog);
  assert.match(caught, /if \(err instanceof CheckoutOrdersPausedError\) \{\s*setCheckoutError\(ordersPausedLine\(siteData\?\.ordersPause\?\.message\)\);\s*return;/);
  assert.ok(caught.indexOf("CheckoutOrdersPausedError") < caught.indexOf("if (appliedCode)"), "before the fallback, so the code is kept");
  const html = await drawCart({ showsPromo: false, checkoutError: ordersPausedLine("Back after the holidays!") });
  assert.match(html, /role="alert" data-cart-checkout-error="">Back after the holidays!<\/div>/);
});

test("ORDER-PAUSE REFUSE: every other not for sale refusal keeps today's sentence and never reads as paused", async () => {
  const { CheckoutOrdersPausedError, CheckoutCouponError, checkoutRefusalLine } = await import("../../lib/utils/cartUtils/index.ts");
  const notReady = await routeReply(409, { success: false, data: null, error: "x", errorCode: "not_for_sale", reason: "not_ready", ownerSafe: true });
  assert.deepEqual(notReady.body, { error: "This shop is not taking orders yet." });
  const zero = await bagThrow(await routeReply(409, ZERO_PRICE_409));
  assert.ok(zero instanceof CheckoutCouponError && !(zero instanceof CheckoutOrdersPausedError));
  assert.equal(checkoutRefusalLine(zero), "This item is not for sale right now. Remove it from your cart, then check out the rest.");
  // The reason on any other code, or on a status that is not 409, is not the pause.
  const otherCode = await routeReply(409, { ...ORDERS_PAUSED_409, errorCode: "SOMETHING_ELSE" });
  assert.equal("reason" in otherCode.body, false);
  const notConflict = await routeReply(500, ORDERS_PAUSED_409);
  assert.deepEqual(notConflict.body, { error: "We could not start checkout just now. Please try again in a moment." });
});

test("ORDER-PAUSE (N3): the cart passes the engine provider's pause, not the site data's, and the engine puts the message where Checkout was", async () => {
  assert.match(dialog, /const rendererPause = useSiteRenderer\(\)\.commerce\?\.ordersPause;/);
  assert.match(dialog, /const ordersPaused = rendererPause \? \{ message: rendererPause\.message, backOn: rendererPause\.backOn, timezone: siteData\?\.timezone \} : null;/);
  assert.match(dialog, /ordersPaused=\{ordersPaused\}/);
  const providers = stripComments(fs.readFileSync(new URL("../Providers/index.tsx", import.meta.url), "utf8"));
  const inside = providers.slice(providers.indexOf("<NextProvider"), providers.indexOf("</NextProvider>"));
  assert.match(inside, /\{hasProducts \? <CartDialogWrapper \/> : null\}/, "the cart is inside the engine provider");
  assert.equal(providers.split("<CartDialogWrapper").length - 1, 1, "mounted once");
  const { renderCartWindow, cartState, NO_HANDLERS } = await import("../../testSupport/cartWindowRender.ts");
  const { cartWindowProps } = await import("../../lib/cart/cartWindow.ts");
  const base = cartWindowProps(cartState({ showsPromo: false }), NO_HANDLERS);
  const paused = await renderCartWindow({ ...base, ordersPaused: { message: "Back after the holidays!", backOn: "2027-01-05", timezone: "America/Chicago" } } as typeof base);
  assert.match(paused, /data-vivreal-role="orders-paused-checkout"[^>]*><div>Back after the holidays!<\/div><div class="mt-1">Orders open again on Tuesday, January 5, 2027\.<\/div>/);
  assert.ok(!paused.includes("Proceed to checkout"), "no Checkout while paused");
  assert.ok(paused.includes("Sourdough loaf"), "the lines stay");
  // Fleet safety: no pause draws exactly today's cart.
  assert.equal(await renderCartWindow({ ...base, ordersPaused: null } as typeof base), await renderCartWindow(base));
});

/**
 * CART-FAILED-TO-FETCH (release E, approved words vp-fi-1): a checkout request
 * that got no answer rejects with the browser's own TypeError, and its words
 * ("Failed to fetch") reached the shopper on both doors: the cart's line and
 * Buy now's toast.
 */
const APPROVED_NETWORK_LINE = "We could not start checkout. Check your internet connection, then try again. You have not been charged.";

test("CART-FAILED-TO-FETCH ALLOW: a checkout that got no answer reads the approved words, in every browser's wording", async () => {
  const { checkoutRefusalLine, checkoutFailureWords, CHECKOUT_NETWORK_FAILED_COPY, BUY_NOW_FAILED_MESSAGE, handleCheckout } = await import("../../lib/utils/cartUtils/index.ts");
  assert.equal(CHECKOUT_NETWORK_FAILED_COPY, APPROVED_NETWORK_LINE, "the approved sentence, word for word");
  for (const words of ["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource.", "fetch failed"]) {
    assert.equal(checkoutRefusalLine(new TypeError(words)), APPROVED_NETWORK_LINE, `the cart: ${words}`);
    assert.equal(checkoutFailureWords(new TypeError(words), BUY_NOW_FAILED_MESSAGE), APPROVED_NETWORK_LINE, `Buy now: ${words}`);
  }
  // The real hop: handleCheckout's own fetch rejects as a browser's does.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError("Failed to fetch");
  };
  try {
    // A one-line bag: handleCheckout reads only priceID, quantity and name from it.
    const cart = { a: { priceID: "price_a", quantity: 1, name: "A" } } as never;
    const err = await handleCheckout({ cart, requiresShipping: false, originUrl: "https://shop.example.com" }).then(
      () => null,
      (e: unknown) => e,
    );
    assert.ok(err instanceof TypeError, "control: the browser's rejection reaches the caller as it is");
    assert.equal(checkoutRefusalLine(err), APPROVED_NETWORK_LINE);
  } finally {
    globalThis.fetch = realFetch;
  }
  // Buy now's toast takes the same words.
  const adapter = stripComments(fs.readFileSync(new URL("../../lib/cartAdapter.ts", import.meta.url), "utf8"));
  assert.match(adapter, /description: checkoutFailureWords\(err, BUY_NOW_FAILED_MESSAGE\),/);
});

test("CART-FAILED-TO-FETCH REFUSE: a refusal with its own words keeps them, and a fault of ours is never called the shopper's connection", async () => {
  const { checkoutRefusalLine, checkoutFailureWords, CheckoutShopRuleError, CheckoutLineError, CHECKOUT_NOT_STARTED_COPY, BUY_NOW_FAILED_MESSAGE, UNBUYABLE_LINE_MESSAGE } = await import("../../lib/utils/cartUtils/index.ts");
  const rule = new CheckoutShopRuleError("We are not taking orders for delivery to that ZIP code.", "DELIVERY_ZIP_UNAVAILABLE");
  assert.equal(checkoutRefusalLine(rule), "We are not taking orders for delivery to that ZIP code.");
  assert.equal(checkoutRefusalLine(new CheckoutLineError(UNBUYABLE_LINE_MESSAGE)), UNBUYABLE_LINE_MESSAGE);
  assert.equal(checkoutRefusalLine(new Error("Failed to fetch")), "Failed to fetch", "only the browser's TypeError is a network failure");
  assert.equal(checkoutRefusalLine(new TypeError("Cannot read properties of undefined (reading 'url')")), "Cannot read properties of undefined (reading 'url')", "a fault of ours keeps today's words");
  assert.equal(checkoutFailureWords(new TypeError("   "), BUY_NOW_FAILED_MESSAGE), BUY_NOW_FAILED_MESSAGE);
  assert.equal(checkoutRefusalLine(undefined), CHECKOUT_NOT_STARTED_COPY);
});
