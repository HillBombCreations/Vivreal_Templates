import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
// Explicit .ts extension: runs under `node --experimental-strip-types --test`.
import { validateCoupon } from "./index.ts";
import { upstreamErrorForVisitor } from "../../upstreamErrorText.ts";
import { revalidateStoredPromoCode, cartLinesKey } from "../../promoCodeRestore.ts";
import { stripComments } from "../../source/stripComments.ts";
import { drawCart } from "../../../testSupport/cartWindowRender.ts";
// A namespace import, so at a base without the shared copy each row fails on its own assertion
// rather than the file failing to load.
import * as couponPreview from "../../couponPreview.ts";

/**
 * TPL-1 (release E walk, D-W2-5): a code check that was rate limited, or whose hop failed, told the
 * shopper "That code isn't valid." `validateCoupon` mapped every non-OK answer to `error` or
 * `not_found`, and the cart drew both as the invalid line; the route's own sentence was never read.
 * A 429 or a 5xx (and a dropped connection) is now `unchecked`, drawn with the route's sentence.
 *
 * The browser's fetch is replaced with the route's answer, built the way the route builds it
 * (`upstreamErrorForVisitor` over the upstream body, the real function), and the copy is drawn in
 * the engine's own cart window (`drawCart`).
 */

const ROUTE_SENTENCE = "We could not check that code. Please try again.";
const INVALID = "That code isn't valid.";
const LINES = [{ price: "price_mug", quantity: 1 }];

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** The browser's `/api/validate-coupon` answers `status` with `body` (JSON when an object, else raw text). */
function routeAnswers(status: number, body: unknown) {
  globalThis.fetch = (async () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "Content-Type": typeof body === "string" ? "text/html" : "application/json" },
    })) as typeof fetch; // the mock implements only the call shape validateCoupon uses
}

/** What the shopper reads for a preview, through the shared copy (absent at the base: undefined). */
function drawnCopy(result: { reason?: string; message?: string }): string | undefined {
  const copy = (couponPreview as Record<string, unknown>).couponErrorCopy as
    | ((reason: string | undefined, message?: string) => string)
    | undefined; // the export this row adds
  return copy?.(result.reason, result.message);
}

/** The route's body for a rate-limited upstream, exactly as the route builds it. */
const RATE_LIMITED_BODY = {
  error: upstreamErrorForVisitor({ errorCode: "RATE_LIMITED", error: "Rate limit exceeded" }, ROUTE_SENTENCE),
};

test("TPL-1 control: the route's body for a rate-limited upstream is its own sentence", () => {
  assert.equal(RATE_LIMITED_BODY.error, ROUTE_SENTENCE);
});

test("TPL-1 ALLOW: a rate-limited check (429) is unchecked and shows the route's sentence, never the invalid line", async () => {
  routeAnswers(429, RATE_LIMITED_BODY);
  const result = await validateCoupon("save10", LINES);
  assert.equal(result.valid, false);
  assert.equal(result.reason, "unchecked", "a 429 never checked the code");
  assert.equal(drawnCopy(result), ROUTE_SENTENCE);
  const html = await drawCart({ showsPromo: true, codeError: drawnCopy(result) ?? null });
  assert.ok(html.includes(ROUTE_SENTENCE), "the cart window draws the route's sentence");
  assert.ok(!html.includes(INVALID), "and never the invalid line");
});

test("TPL-1 REFUSE: a failed hop (502 with an unreadable body) never shows \"isn't valid\"", async () => {
  routeAnswers(502, "<html>Bad Gateway</html>");
  const result = await validateCoupon("SAVE10", LINES);
  assert.equal(result.reason, "unchecked");
  assert.notEqual(drawnCopy(result), INVALID);
  assert.equal(drawnCopy(result), ROUTE_SENTENCE, "no sentence in the body: the route's own");
});

test("TPL-1 REFUSE: the route's 5xx sentence is drawn as passed", async () => {
  routeAnswers(500, { error: ROUTE_SENTENCE });
  const result = await validateCoupon("SAVE10", LINES);
  assert.equal(result.reason, "unchecked");
  assert.equal(result.message, ROUTE_SENTENCE);
  assert.equal(drawnCopy(result), ROUTE_SENTENCE);
});

test("TPL-1 REFUSE: a 400 refusal still shows \"That code isn't valid.\"", async () => {
  routeAnswers(400, { error: "Invalid cart line item format" });
  const result = await validateCoupon("SAVE10", LINES);
  assert.notEqual(result.reason, "unchecked");
  assert.equal(drawnCopy(result), INVALID);
});

test("TPL-1 REFUSE: the upstream's own not_found answer still shows \"That code isn't valid.\"", async () => {
  routeAnswers(200, { valid: false, reason: "not_found" });
  const result = await validateCoupon("SAVE10", LINES);
  assert.equal(result.reason, "not_found");
  assert.equal(drawnCopy(result), INVALID);
});

test("TPL-1: a dropped connection draws the route's sentence (the cart's catch asks for unchecked)", () => {
  const code = stripComments(fs.readFileSync(new URL("../../../components/Navigation/CartDialog.tsx", import.meta.url), "utf8"));
  assert.match(code, /\} catch \{\s*setAppliedCode\(null\);\s*setPromoCode\(null\);\s*setCodeNewSubtotal\(null\);\s*setCodeError\(couponErrorCopy\("unchecked"\)\);/);
  assert.match(code, /setCodeError\(couponErrorCopy\(result\.reason, result\.message\)\);/);
  assert.equal(drawnCopy({ reason: "unchecked" }), ROUTE_SENTENCE);
});

test("TPL-1 REFUSE: a stored code whose re-check was rate limited stays stored (unchecked), never dropped", async () => {
  routeAnswers(429, RATE_LIMITED_BODY);
  const restored = await revalidateStoredPromoCode({
    stored: { code: "SAVE10", linesKey: cartLinesKey(LINES) },
    lines: LINES,
    subtotal: 20,
    validate: validateCoupon,
  });
  assert.equal(restored.kind, "unchecked");
});

test("TPL-1 control: a stored code the upstream says is not found is dropped", async () => {
  routeAnswers(200, { valid: false, reason: "not_found" });
  const restored = await revalidateStoredPromoCode({
    stored: { code: "SAVE10", linesKey: cartLinesKey(LINES) },
    lines: LINES,
    subtotal: 20,
    validate: validateCoupon,
  });
  assert.equal(restored.kind, "dropped");
});

// Review 1 N4: "keeps the typed code" held by the engine but was not asserted. The engine's cart
// window keeps the typed code in its own box state and empties it only when a code is applied
// (`appliedCode` turns truthy); `onApplyCode` never touches the box. An unchecked answer applies no
// code, so the box keeps what the shopper typed.
test("TPL-1 (N4): an unchecked answer keeps the typed code: the box empties only on an applied code, and unchecked applies none", () => {
  const engine = stripComments(
    fs.readFileSync(new URL("../../../../node_modules/@hillbombcreations/site-renderer/dist/chrome/CartDialog.js", import.meta.url), "utf8"),
  );
  const clears = engine.match(/setCodeInput\(''\)/g) ?? [];
  assert.equal(clears.length, 1, "the engine empties the box in one place");
  assert.match(engine, /useEffect\(\(\) => \{\s*if \(appliedCode\)\s*setCodeInput\(''\);\s*\}, \[appliedCode\]\);/, "only when a code is applied");
  assert.match(engine, /await onApplyCode\(code\);/, "control: the box's press hands the code on");
  const cart = stripComments(fs.readFileSync(new URL("../../../components/Navigation/CartDialog.tsx", import.meta.url), "utf8"));
  // Every refusal branch, unchecked included, sets no applied code.
  assert.match(cart, /\} else \{\s*setAppliedCode\(null\);\s*setPromoCode\(null\);\s*setCodeNewSubtotal\(null\);\s*setCodeError\(couponErrorCopy\(result\.reason, result\.message\)\);/);
  assert.match(cart, /\} catch \{\s*setAppliedCode\(null\);/);
});
