import type { Cart, CartItem } from "@/types/Cart";
import type { Product } from "@/types/Products";
// Explicit index.ts path (allowed by tsconfig `allowImportingTsExtensions`) so
// this module loads under the repo's `node --test` harness, which does no
// extensionless / directory resolution — see `checkoutIdentifier.test.ts`.
import { resolveVariant, getSafeFieldValue, resolveVariantableString } from "../variantUtils/index.ts";
import type { Dispatch, SetStateAction } from "react";
import { parseCartQuote, type CartQuote } from "../../cartQuote.ts";
import { bagLineStock, capQuantity, isOptionStock, isSharedStock, sharedAllowance, withSharedLines } from "../../cartStock.ts";
import { CHECKOUT_NO_LONGER_AVAILABLE, CHECKOUT_ORDERS_PAUSED, CHECKOUT_OUT_OF_STOCK, CHECKOUT_SHOP_RULE, type ShortStockLine } from "../../checkoutRequest.ts";
import { readDeliveryQuote, type CheckoutExtras, type DeliveryQuote } from "../../cart/cartSettings.ts";
import { sitePath } from "../../sitePath.ts";
import { cartMoney, parseCartPrice } from "../../cartPrice.ts";
import { storefrontOf } from "../../storefront/storefrontConfig.ts";
import { readSeasonOut, SEASON_ONLY_HEADLINE, type SeasonOut } from "../../seasonOut.ts";
import { COUPON_UNCHECKED_COPY } from "../../couponPreview.ts";

interface AddToCartProps {
  product: Product;
  selectedVariant: string | null;
  quantity: number;
  cart: Cart;
  setCart: Dispatch<SetStateAction<Cart>>;
}

export function handleAddToCart({
  product,
  selectedVariant,
  quantity,
  cart,
  setCart,
}: AddToCartProps): boolean {
  const variant = resolveVariant(selectedVariant, product) ?? "default";
  const cartKey = `${product._id}_${variant}`;
  const baseName = getSafeFieldValue(product, "name", selectedVariant) ?? "";
  const name = variant !== "default" ? `${baseName} (${variant})` : baseName;
  const price = getSafeFieldValue(product, "price", selectedVariant) ?? "";
  const imageUrl = getSafeFieldValue(product, "imageUrl", selectedVariant) ?? "";
  // `checkoutIdentifier ?? default_price` — provider-agnostic checkout id
  // (Stripe price id / Square variationId); identical value on legacy Stripe
  // products, which only carry `default_price`.
  const priceID = resolveVariantableString(product.checkoutIdentifier ?? product.default_price, selectedVariant) ?? "";
  // Storefront Phase 0.2: an item with no checkout price (a template-seeded
  // collection item) cannot be bought, so it never becomes a bag line.
  if (!priceID.trim()) return false;
  // Resolve the unit for THIS line's variant so the cart stores a plain string
  // (e.g. "lb"), never the whole variant→unit map.
  const unit = resolveVariantableString(product.quantityUnit, selectedVariant);

  // QA-W2-1: the bag never holds more than the line's tracked stock, by
  // checkout's own rule (lib/cartStock.ts). Nothing left means nothing to add;
  // `addRefusal` tells the caller it was sold out, not unbuyable.
  // D-P9-5: on one price with a count per option, that rule reads the option.
  const stock = lineStock(product, priceID, variant);
  if (stock === 0 || stock === null) return false;

  const existing = cart[cartKey];
  // F385 (SW-B25 option A): one count shared by every option caps the SUM of
  // the product's lines, so this line gets what the others leave. With all of
  // it already in the bag on other options, this option is sold out to this
  // shopper (`addRefusal` says so) and the bag is left as it is: never a line
  // of 0, which checkout refuses (T-385 review B1).
  const shared = stock !== undefined && isSharedStock(product);
  // F411 N10: the product's lines saved before the shared count join it first.
  const pooled = shared ? withSharedLines(cart, product._id, stock) : cart;
  const cap = shared ? sharedAllowance(pooled, product._id, cartKey, stock) : stock;
  if (cap === 0) return false;
  const newQty = capQuantity(existing ? existing.quantity + quantity : quantity, cap);

  const item: CartItem = {
    _id: product._id,
    quantity: newQty,
    name,
    price,
    priceID,
    imageUrl,
    variant,
    ...(unit && { unit }),
    ...(stock !== undefined ? { stock } : {}),
    ...(shared ? { sharedStock: true as const } : {}),
    ...(isOptionStock(product) ? { optionStock: true as const } : {}),
  };

  setCart((prev) => ({ ...(shared ? withSharedLines(prev, product._id, stock) : prev), [cartKey]: item }));
  return true;
}

/**
 * Buy now's one-line cart (`cartAdapter.ts`), the line `handleAddToCart` would
 * store with no stock read: Buy now goes straight to checkout, which checks it.
 * D-P9-5 (S6): a product with one price and a count per option carries
 * `optionStock`, so checkout is sent the picked option.
 */
export function buyNowCart(product: Product, selectedVariant: string | null, quantity: number, priceID: string): Cart {
  const variant = resolveVariant(selectedVariant, product) ?? "default";
  return {
    [`${product._id}_${variant}`]: {
      _id: product._id,
      quantity,
      name: getSafeFieldValue(product, "name", selectedVariant) ?? "",
      price: getSafeFieldValue(product, "price", selectedVariant) ?? "",
      priceID,
      imageUrl: getSafeFieldValue(product, "imageUrl", selectedVariant) ?? "",
      variant,
      ...(isOptionStock(product) ? { optionStock: true as const } : {}),
    },
  };
}

interface CheckoutProps {
  cart: Cart;
  requiresShipping: boolean;
  originUrl: string;
  /**
   * Applied promo code (advisory). Carried through to VR_Client_API, which
   * RE-VALIDATES it server-side before applying via Stripe (plan §1.3). Never
   * trusted as-is — the client only controls the code string + quantities.
   */
  code?: string;
  /**
   * Owner ideas T13/T15: the note and fulfilment, built by
   * `checkoutExtras` (lib/cart/cartSettings.ts). Never a fee. Spread into the
   * body only when present, so a cart with no settings sends today's body.
   */
  extras?: CheckoutExtras;
}

/**
 * Thrown when one of the shop's own rules refused checkout (a minimum, the
 * delivery area, a pickup time). The cart shows the message and keeps every
 * choice, the code included: the rule says nothing about the code.
 */
export class CheckoutShopRuleError extends Error {
  /** The rule's code from our own route, so the cart can drop a pickup suggestion when Pickup is off. */
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "CheckoutShopRuleError";
    if (code) this.code = code;
  }
}

/**
 * QA-W2-1: thrown when checkout refused because a line is above its stock.
 * The bag catches it, brings each line down to its stock and says what changed.
 */
export class CheckoutStockError extends Error {
  /** The short lines checkout named; absent from an older Client. */
  readonly items?: ShortStockLine[];
  constructor(message: string, items?: ShortStockLine[]) {
    super(message);
    this.name = "CheckoutStockError";
    if (items) this.items = items;
  }
}

/**
 * Client F30: thrown when checkout named lines the shop no longer sells. The
 * bag shows the words, names the lines and takes them out in one tap.
 */
export class CheckoutUnavailableError extends Error {
  /** The checkout price ids Client named; absent from an older Client. */
  readonly priceIds?: string[];
  /** F749: of those, the lines out of season, by price id; absent when none is. */
  readonly seasons?: Record<string, SeasonOut>;
  constructor(message: string, priceIds?: string[], seasons?: Record<string, SeasonOut>) {
    super(message);
    this.name = "CheckoutUnavailableError";
    if (priceIds) this.priceIds = priceIds;
    if (seasons) this.seasons = seasons;
  }
}

/**
 * Release E, ORDER-PAUSE (SV-12): thrown when checkout refused because the business is not taking orders. The bag
 * shows the business's own message (or W-S5) above Checkout and keeps every line, choice and code.
 */
export class CheckoutOrdersPausedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CheckoutOrdersPausedError";
  }
}

/** Thrown when checkout-time re-validation of the promo code fails (plan §5.5). */
export class CheckoutCouponError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CheckoutCouponError";
  }
}

/**
 * The line's tracked stock by checkout's rule: `undefined` when untracked,
 * `null` when checkout holds no product for the line (it cannot be sold).
 */
function lineStock(product: Product, priceID: string, option: string): number | undefined | null {
  return bagLineStock(product, priceID, option);
}

/**
 * F769 and F771 (release D, VP-03 W-769-1..3, W-771-3..5, settled by S-2):
 * the "Added to your cart" card's words, one shopping word ("cart") on every
 * site (DS24-OQ). Both layouts of the card read these.
 */
export const ADDED_CARD_HEADING = "Added to your cart";
export const ADDED_CARD_HINT = "You can change your cart before checkout.";
export function viewCartLabel(count: number): string {
  return `View cart (${count})`;
}
/**
 * A Checkout pressed in the card that did not start, whatever the reason: the
 * cart can put it right (an item sold out, orders paused) and says which it is.
 */
export const ADDED_CARD_CHECKOUT_FAILED =
  "We could not start checkout. Everything is still in your cart. Press View cart and check out from there.";

/**
 * F769: the card's quantity line. The price is the stored DISPLAY text ("$1,440.00",
 * or a map resolved by option before it gets here), read by the cart's own parser
 * and drawn in the cart's own money format, so it always equals the cart line for
 * the same item (`linePrice(item, null).unit`). A price with no number in it
 * ("Ask for price") draws the quantity alone: never "$0.00", which reads as free.
 */
export function addedCardLine(quantity: number, rawPrice: unknown, unit?: string): string {
  const head = `${quantity}${unit ? ` ${unit}` : ""}`;
  const amount = parseCartPrice(rawPrice);
  return amount === undefined ? head : `${head} × ${cartMoney(amount)}`;
}

/** How long the "Added to your cart" card stays with no shopper in it (F771 A2). */
export const ADDED_CARD_CLOSE_MS = 10_000;

/** One thing that happened to the card, at `at` ms. */
export type AddedCardEvent = { type: "open" | "focusin" | "focusout" | "pointerenter" | "pointerleave" | "hold" | "release"; at: number };

/**
 * F771 A2, the card's one close rule (design-f771-resale-product-page.md 5,
 * 13 (2.2.1)): it closes itself 10 s after it opens unless the shopper has moved
 * focus inside it (Tab or a press) or the pointer is over it, and then 10 s after
 * they leave it. The card itself holds it ("hold", "release") while a checkout
 * starts, and while a line says one did not: a tap leaves the card at once, and
 * the words must wait to be read. Returns the instant it closes, or `null` while
 * it is held. A screen reader's virtual cursor fires no focus, so it never holds
 * the card; the card's own focus move to its heading on open is not reported as
 * `focusin`.
 */
export function cardCloseAt(events: readonly AddedCardEvent[]): number | null {
  let focusInside = false;
  let pointerInside = false;
  let onHold = false;
  let releasedAt: number | null = null;
  for (const e of events) {
    const wasHeld = focusInside || pointerInside || onHold;
    if (e.type === "open") {
      focusInside = false;
      pointerInside = false;
      onHold = false;
      releasedAt = e.at;
      continue;
    }
    if (e.type === "focusin") focusInside = true;
    if (e.type === "focusout") focusInside = false;
    if (e.type === "pointerenter") pointerInside = true;
    if (e.type === "pointerleave") pointerInside = false;
    if (e.type === "hold") onHold = true;
    if (e.type === "release") onHold = false;
    if (wasHeld && !(focusInside || pointerInside || onHold)) releasedAt = e.at;
  }
  if (releasedAt === null || focusInside || pointerInside || onHold) return null;
  return releasedAt + ADDED_CARD_CLOSE_MS;
}

/**
 * F771 W-771-14b (DS24-OQ (2), one name per state): the add-refused notice says
 * the shop's own sold word, "Sorry, that one is {word}." "Check back soon" is
 * gone: it promised a restock no shop had made.
 */
export function soldOutMessage(soldWord = "Sold out"): string {
  const word = soldWord.trim().toLowerCase() || "sold out";
  return `Sorry, that one is ${word}.`;
}

/** Shown when Add to cart refuses on a standard shop (word "Sold out"). */
export const SOLD_OUT_ITEM_MESSAGE = soldOutMessage();

type ShopRuleOf = (shell: unknown) => { soldOutWord: string } | null;

/**
 * F771 W2t: the site's one sold word, read once per site for the add-refused
 * notice and the cart's lines: the first storefront page's binding's own
 * `soldLabel`, else its look's word (`ruleOf`, the engine's `lookShopRule`,
 * passed in because this module runs under plain Node and the engine barrel
 * cannot load there), else "Sold out". The same order as the engine's
 * `soldWord`, held to it by `siteSoldWord.test.ts` over the engine's own table.
 */
export function siteSoldWord(pages: unknown, ruleOf: ShopRuleOf): string {
  const list = Array.isArray(pages) ? pages : [];
  for (const page of list) {
    const found = storefrontOf(page as { blocks?: unknown });
    if (!found.found) continue;
    const config = found.sectionConfig ?? {};
    const own = config.soldLabel;
    if (typeof own === "string" && own.trim()) return own.trim();
    return ruleOf(config.shell)?.soldOutWord ?? "Sold out";
  }
  return "Sold out";
}

/**
 * Why `handleAddToCart` answered `false`, in the shopper's words: the chosen
 * size is sold out, or the item cannot be bought online at all.
 */
export function addRefusal(
  product: Product,
  selectedVariant: string | null,
  cart: Cart = {},
  soldWord = "Sold out",
): { title: string; description: string } {
  const priceID = resolveVariantableString(product.checkoutIdentifier ?? product.default_price, selectedVariant) ?? "";
  const variant = resolveVariant(selectedVariant, product) ?? "default";
  const stock = priceID.trim() ? lineStock(product, priceID, variant) : null;
  // F385: every unit of a shared count already sits in the bag on the
  // product's other options, so this one is sold out too.
  const cartKey = `${product._id}_${variant}`;
  const sharedGone =
    typeof stock === "number" &&
    isSharedStock(product) &&
    sharedAllowance(withSharedLines(cart, product._id, stock), product._id, cartKey, stock) === 0;
  if (stock === 0 || sharedGone) {
    return { title: soldWord.trim() || "Sold out", description: soldOutMessage(soldWord) };
  }
  return { title: "Not available online", description: UNBUYABLE_ITEM_MESSAGE };
}

/** Storefront Phase 0.2: shown when a bag holds a line with no checkout price. */
export const UNBUYABLE_LINE_MESSAGE =
  "Something in your cart can't be bought online yet. Remove it, then check out.";

/**
 * Shown when Add to cart refuses because the item carries no checkout price.
 *
 * `handleAddToCart` has always returned false for these, and the product page
 * threw that answer away, so the button moved and nothing happened.
 */
export const UNBUYABLE_ITEM_MESSAGE =
  "This one can't be bought online yet. Get in touch and we'll sort it out.";

/**
 * Shown when Buy now cannot start checkout and the server sent no words of its
 * own. Every version of this says what to DO next: a message that only says no
 * leaves the shopper on the same dead button.
 */
export const BUY_NOW_FAILED_MESSAGE =
  "We could not start checkout. Refresh the page, then try again.";

/** The cart's words when checkout refused and said nothing the shopper can read. */
export const CHECKOUT_NOT_STARTED_COPY = "Checkout could not be started. Please try again.";

/**
 * CART-FAILED-TO-FETCH (release E, approved words vp-fi-1): a checkout whose
 * request never got an answer. The browser's own words ("Failed to fetch")
 * used to reach the shopper. True in every case: a payment needs the shopper
 * to finish the payment page, which a checkout that got no answer never opens,
 * so nothing was charged, and pressing again starts a fresh checkout.
 */
export const CHECKOUT_NETWORK_FAILED_COPY =
  "We could not start checkout. Check your internet connection, then try again. You have not been charged.";

/**
 * How each browser words a `fetch` that got no answer (Chrome and Edge, Safari,
 * Firefox, Node): always a `TypeError`. Any other `TypeError` is a fault of
 * ours, not the shopper's connection, and keeps its fallback.
 */
const NETWORK_FAILURE_WORDS = /^(Failed to fetch|Load failed|NetworkError when attempting to fetch resource|fetch failed)/i;

function isNetworkFailure(err: unknown): boolean {
  return err instanceof TypeError && NETWORK_FAILURE_WORDS.test(err.message.trim());
}

/**
 * The words a failed checkout shows the shopper: the network line when the
 * request got no answer, else the refusal's own words (our route's
 * `checkoutRefusal`, or a line's `CheckoutLineError`), else `fallback`. Never
 * empty. Shared by the cart's Checkout and the product page's Buy now.
 */
export function checkoutFailureWords(err: unknown, fallback: string): string {
  if (isNetworkFailure(err)) return CHECKOUT_NETWORK_FAILED_COPY;
  return err instanceof Error && err.message.trim() ? err.message : fallback;
}

/**
 * D-76 (release D): the line the cart draws above Checkout for a refusal no
 * other notice owns (not a shop rule, a line no longer sold or a stock
 * shortfall): `checkoutFailureWords` with `CHECKOUT_NOT_STARTED_COPY` as the
 * fallback. Never empty, so no refused checkout ends with nothing on screen.
 */
export function checkoutRefusalLine(err: unknown): string {
  return checkoutFailureWords(err, CHECKOUT_NOT_STARTED_COPY);
}

/** Thrown before any request when a bag line has no checkout price. */
export class CheckoutLineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CheckoutLineError";
  }
}

export async function handleCheckout({
  cart,
  requiresShipping,
  originUrl,
  code,
  extras,
}: CheckoutProps): Promise<void> {
  // Storefront Phase 0.2: /api/checkout refuses an empty price with a 400. A
  // bag saved before this fix can still hold such a line, so refuse here, before
  // any request, with words the cart dialog shows as they are.
  if (Object.values(cart).some((item) => !item.priceID?.trim())) {
    throw new CheckoutLineError(UNBUYABLE_LINE_MESSAGE);
  }

  // D-P9-5 (S2): a line of one price with a count per option names its option,
  // which checkout checks, holds and records by; every other line's body is unchanged.
  const products = Object.values(cart).map((item) => ({
    price: item.priceID,
    quantity: item.quantity,
    name: item.name,
    ...(item.optionStock ? { option: item.variant } : {}),
  }));

  if (products.length === 0) return;

  const trimmedCode = typeof code === "string" ? code.trim().toUpperCase() : "";

  const res = await fetch(sitePath("/api/checkout"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      products,
      requiresShipping,
      originUrl,
      // Only include the code when present; omitted entirely otherwise so
      // no-code checkouts send a byte-identical payload to before this feature.
      ...(trimmedCode ? { code: trimmedCode } : {}),
      ...(extras ?? {}),
    }),
  });

  const data = await res.json().catch(() => ({}));

  if (res.ok && typeof data.url === "string" && data.url.startsWith("https://")) {
    window.location.replace(data.url);
    return;
  }

  // Re-validation failed (e.g. the code's limit was hit between apply and
  // checkout, or the sale ended). Surface a clear error so the caller can clear
  // the code and never proceeds silently (plan §5.5 / R2).
  const message = (typeof data.error === "string" && data.error) || CHECKOUT_NOT_STARTED_COPY;
  if (data.reason === CHECKOUT_SHOP_RULE) {
    throw new CheckoutShopRuleError(message, typeof data.code === "string" ? data.code : undefined);
  }
  if (data.reason === CHECKOUT_NO_LONGER_AVAILABLE) {
    // Our own route already validated `unavailable` (lib/checkoutRequest.ts).
    const ids = Array.isArray(data.unavailable) ? data.unavailable.filter((id: unknown): id is string => typeof id === "string") : [];
    // F749: the season lines, re-read so nothing malformed reaches the cart's words.
    const seasons: Record<string, SeasonOut> = {};
    if (data.unavailableSeasons && typeof data.unavailableSeasons === "object") {
      for (const [id, value] of Object.entries(data.unavailableSeasons as Record<string, unknown>)) {
        const season = readSeasonOut(value);
        if (season && ids.includes(id)) seasons[id] = season;
      }
    }
    throw new CheckoutUnavailableError(message, ids.length > 0 ? ids : undefined, Object.keys(seasons).length > 0 ? seasons : undefined);
  }
  if (data.reason === CHECKOUT_ORDERS_PAUSED) {
    throw new CheckoutOrdersPausedError(message);
  }
  if (data.reason === CHECKOUT_OUT_OF_STOCK) {
    // Our own route already validated `items` (lib/checkoutRequest.ts).
    throw new CheckoutStockError(message, Array.isArray(data.items) ? (data.items as ShortStockLine[]) : undefined);
  }
  throw new CheckoutCouponError(message);
}

export interface CouponPreview {
  valid: boolean;
  discountType?: "percent" | "fixed" | null;
  discountValue?: number | null;
  appliesToLineIds?: string[];
  newSubtotal?: number | null;
  reason?: string;
  /** With reason `unchecked` (TPL-1): the route's sentence for the shopper. */
  message?: string;
}

export interface CartLineItemInput {
  /** Stripe price id. */
  price: string;
  quantity: number;
}

/**
 * Validate a promo code against the current cart via the `/api/validate-coupon`
 * edge route (→ VR_Client_API). Returns the server PREVIEW. The cart owns
 * applied-code state + persistence; this helper is a thin transport.
 */
export async function validateCoupon(
  code: string,
  cartLineItems: CartLineItemInput[]
): Promise<CouponPreview> {
  const trimmed = code.trim().toUpperCase();
  if (!trimmed || cartLineItems.length === 0) {
    return { valid: false, reason: "not_found" };
  }

  const res = await fetch(sitePath("/api/validate-coupon"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: trimmed, cartLineItems }),
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    // TPL-1 (D-W2-5): a rate limit or a failed hop never checked the code, so
    // it is `unchecked`, drawn with the route's own sentence, never "isn't
    // valid" (and a restored code stays stored, see promoCodeRestore.ts).
    if (res.status === 429 || res.status >= 500) {
      const message = typeof data?.error === "string" && data.error.trim() ? data.error : COUPON_UNCHECKED_COPY;
      return { valid: false, reason: "unchecked", message };
    }
    // Any other refusal (a 400 for a malformed request): the generic invalid
    // copy rather than a crash.
    return { valid: false, reason: data?.error ? "error" : "not_found" };
  }

  return data as CouponPreview;
}

/**
 * How long the bag waits for a quote. Past this it behaves exactly as for a
 * failed quote: list prices, never a sale, and Checkout is never held up.
 */
export const CART_QUOTE_TIMEOUT_MS = 3_000;

/**
 * F4: the bag's live prices from the `/api/cart-quote` edge route (then
 * VR_Client_API `POST /tenant/cartQuote`, release plan contract C6). Answers the
 * parsed quote, or `null` when the quote failed for any reason (network, a
 * non-200, an unreadable body, or no answer within `timeoutMs`). `null` is not
 * an error to the bag: it shows list prices, which are never below what
 * checkout charges, so nothing is thrown.
 *
 * The timeout races the request rather than trusting the abort alone, so even
 * a transport that ignores the signal cannot hold the Checkout press.
 */
export async function fetchCartQuote(
  cartLineItems: CartLineItemInput[],
  timeoutMs: number = CART_QUOTE_TIMEOUT_MS,
): Promise<CartQuote | null> {
  if (cartLineItems.length === 0) return null;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, timeoutMs);
  });
  const request = (async (): Promise<CartQuote | null> => {
    try {
      const res = await fetch(sitePath("/api/cart-quote"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cartLineItems }),
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) return null;
      return parseCartQuote(await res.json());
    } catch {
      return null;
    }
  })();
  try {
    return await Promise.race([request, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Owner ideas T15 (3.10): what delivery to `zip` would cost this bag, in the
 * server's words (VR_Client_API `cartQuote` with a delivery fulfilment, the
 * same code checkout charges with). Display only: checkout recomputes it.
 * `null` on any failure; the cart then shows no delivery line and checkout
 * still decides.
 */
export async function fetchDeliveryQuote(
  cartLineItems: CartLineItemInput[],
  zip: string,
  timeoutMs: number = CART_QUOTE_TIMEOUT_MS,
): Promise<DeliveryQuote | null> {
  if (cartLineItems.length === 0) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(sitePath("/api/cart-quote"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cartLineItems, fulfilment: { kind: "delivery", zip } }),
      cache: "no-store",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return readDeliveryQuote(await res.json());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * F749 (design 5.4.3, B7r): what the cart's refused block says. Every refused
 * line (by price id, in cart order) with its name and its season, when out of
 * season; the headline (W-749-B3 when EVERY refused line is a season line, else
 * the message checkout sent); and whether the one Remove button shows (whenever
 * any line is refused, not only when an unseasoned name is listed).
 */
export function refusedBlock(
  cart: Cart,
  unavailable: { message: string; priceIds: readonly string[]; seasons?: Record<string, SeasonOut> },
): { headline: string; lines: Array<{ name: string; season?: SeasonOut }>; showRemove: boolean } {
  const ids = new Set(unavailable.priceIds);
  const lines: Array<{ name: string; season?: SeasonOut }> = [];
  for (const line of Object.values(cart)) {
    if (!ids.has(line.priceID)) continue;
    const season = unavailable.seasons?.[line.priceID];
    lines.push(season ? { name: line.name, season } : { name: line.name });
  }
  const allSeason = lines.length > 0 && lines.every((l) => l.season);
  return { headline: allSeason ? SEASON_ONLY_HEADLINE : unavailable.message, lines, showRemove: unavailable.priceIds.length > 0 };
}
