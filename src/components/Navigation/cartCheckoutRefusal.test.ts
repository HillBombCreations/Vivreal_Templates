import { test, mock } from "node:test";
import { giveSite } from "../../testSupport/giveSite.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
import { stripComments } from "../../lib/source/stripComments.ts";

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
 * client component this runner cannot load, so where each refusal is drawn is
 * read from its source with comments blanked (the CartDialog.test.ts pattern).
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

/** `[start, end)` of the expression opened by the `(` at `open`, matched by count. */
function parenSpan(src: string, open: number): [number, number] {
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === "(") depth += 1;
    else if (src[i] === ")" && (depth -= 1) === 0) return [open, i + 1];
  }
  return [open, -1];
}

/** The promo box: what `showsPromoBox(...) ? ( ... )` draws, and only that. */
function promoBoxSpan(src: string): [number, number] {
  const head = "itemsArray.length > 0 && showsPromoBox(settings, siteData?.tier) ? (";
  const at = src.indexOf(head);
  assert.ok(at > -1, "the promo box condition is found");
  return parenSpan(src, at + head.length - 1);
}

/** Where `{<cond> ? (` draws its notice, or -1. */
const drawnAt = (src: string, cond: string) => src.indexOf(`{${cond} ? (`);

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
  const line = /\{checkoutError \? \(\s*<div className="mt-3 text-xs font-medium" role="alert" data-cart-checkout-error="">\s*\{checkoutError\}\s*<\/div>\s*\) : null\}\s*<button\s+type="button"\s+onClick=\{onCheckout\}/;
  assert.match(dialog, line, "an alert, then the Checkout button and nothing between");
});

test("D-76 ALLOW: the line is never empty, and a line with no price reads its own words", async () => {
  const { checkoutRefusalLine, CheckoutLineError, CHECKOUT_NOT_STARTED_COPY, UNBUYABLE_LINE_MESSAGE } = await import("../../lib/utils/cartUtils/index.ts");
  assert.equal(checkoutRefusalLine(new CheckoutLineError(UNBUYABLE_LINE_MESSAGE)), UNBUYABLE_LINE_MESSAGE);
  assert.equal(checkoutRefusalLine(new Error("   ")), CHECKOUT_NOT_STARTED_COPY);
  assert.equal(checkoutRefusalLine("not an error"), CHECKOUT_NOT_STARTED_COPY);
  assert.equal(checkoutRefusalLine(undefined), CHECKOUT_NOT_STARTED_COPY);
});

test("D-76 REFUSE: no checkout refusal is drawn only inside the promo box (each refusal kind)", () => {
  const caught = checkoutCatch(dialog);
  const [boxStart, boxEnd] = promoBoxSpan(dialog);
  assert.ok(boxEnd > boxStart, "the promo box closes");
  // Every kind `handleCheckout` throws, and the notice each one sets.
  const kinds: Array<[string, RegExp, string]> = [
    ["a shop rule", /if \(err instanceof CheckoutShopRuleError\) \{[\s\S]*?setRuleNotice\(/, "ruleNotice"],
    ["a line no longer sold", /if \(err instanceof CheckoutUnavailableError\) \{[\s\S]*?setUnavailable\(/, "unavailable && refused"],
    ["a stock shortfall", /if \(err instanceof CheckoutStockError\) \{[\s\S]*?setStockNotice\(/, "stockNotice"],
    ["anything else (the bag's fallback)", /setCheckoutError\(checkoutRefusalLine\(err\)\);/, "checkoutError"],
  ];
  for (const [kind, sets, cond] of kinds) {
    assert.match(caught, sets, `${kind}: the catch sets its notice`);
    const at = drawnAt(dialog, cond);
    assert.ok(at > -1, `${kind}: the notice is drawn`);
    assert.ok(at < boxStart || at >= boxEnd, `${kind}: drawn outside the promo box, which a shop without codes never shows`);
  }
  assert.doesNotMatch(caught, /setCodeError\(/, "the code's line is the code's own: no checkout refusal goes there");
  // Control: the code's own line IS inside the box, so the check above can fail.
  const codeAt = drawnAt(dialog, "codeError");
  assert.ok(codeAt > boxStart && codeAt < boxEnd, "control: codeError is drawn only inside the promo box");
});

test("D-76: a new press and a bag change each clear the line", () => {
  assert.match(dialog, /setUnavailable\(null\);\s*setCheckoutError\(null\);\s*try \{/, "cleared when Checkout is pressed again");
  assert.match(dialog, /setUnavailable\(null\);\s*setCheckoutError\(null\);\s*if \(promoCode && promoCode\.linesKey !== linesKey\)/, "cleared when the bag changes");
});
