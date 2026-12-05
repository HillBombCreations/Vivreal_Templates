"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useCartContext } from "@/contexts/CartContext";
import { useSiteData } from "@/contexts/SiteDataContext";
import { X, Plus, Minus, Trash2, ShoppingBag, Check, Loader2, Tag } from "lucide-react";
import * as Dialog from "@radix-ui/react-dialog";
import { BrandMark, deliveryConfigOf, lookShopRule, nowInZone, pickupWindows, scheduleTimezone, seasonOutLabel } from "@hillbombcreations/site-renderer";
import CartChoices from "./CartChoices";
import {
  checkoutChoice,
  checkoutExtras,
  choiceBlock,
  cartHasNoWay,
  cleanZip,
  currentKind,
  currentShipRate,
  NO_WAY_TO_GET_ORDER,
  deliveryRadiusLine,
  deliveryTotalLine,
  deliveryZonesBound,
  fulfilmentChoices,
  lineShippingNote,
  minimumLine,
  readCartSettings,
  showsPromoBox,
  shippingFromLine,
  shippingSection,
  type DeliveryQuote,
  type FulfilmentKind,
} from "@/lib/cart/cartSettings";
import type { CartDialogProps } from "@/types/Cart";
import { shopRuleWords } from "@/lib/checkoutRequest";
import {
  handleCheckout,
  CheckoutShopRuleError,
  CheckoutStockError,
  CheckoutUnavailableError,
  checkoutRefusalLine,
  fetchDeliveryQuote,
  validateCoupon,
  siteSoldWord,
  refusedBlock,
  type CouponPreview,
  type CartLineItemInput,
} from "@/lib/utils/cartUtils";
import { bagTotals, linePrice, quoteRaisedAPrice, SALE_ENDED_COPY, type CartQuote } from "@/lib/cartQuote";
import { useCartQuote } from "@/hooks/use-cart-quote";
import {
  ANSWER_MAX,
  ANSWER_NEEDED,
  ANSWER_PLACEHOLDER,
  JOIN_BOX_LINE,
  QUESTION_OPTIONAL,
  cartQuestions,
  checkoutAnswers,
  joinBoxLabel,
  showsJoinBox,
  unansweredRequired,
} from "@/lib/cart/cartAsks";
import { applyShortStock, atLineCap, clampCartToStock, linesCounted, nextLineQuantity, REMOVE_UNAVAILABLE_LABEL, stockAdjustedMessage, withoutUnavailableLines } from "@/lib/cartStock";
import { seasonLineWords, withoutRefusedLineWithReasons, type SeasonOut } from "@/lib/seasonOut";
import { shipsOrders } from "@/lib/shipping";
import { couponPreviewDiscount, COUPON_NO_EFFECT_COPY } from "@/lib/couponPreview";
import { cartMoney } from "@/lib/cartPrice";
import { cartLinesKey, revalidateStoredPromoCode, PROMO_CODE_DROPPED_COPY } from "@/lib/promoCodeRestore";

// F769: the cart's one money format, shared with the "Added to your cart" card.
const currency = cartMoney;

/**
 * Map a VR_Client_API validation `reason` to the §5.5 customer-facing copy.
 * Unknown reasons fall through to the generic "isn't valid" line.
 */
function couponErrorCopy(reason: string | undefined): string {
  switch (reason) {
    case "expired":
      return "This code has expired.";
    case "min_subtotal":
      return "Your cart doesn't meet this code's minimum.";
    case "scope_miss":
      return "This code doesn't apply to items in your cart.";
    case "limit_reached":
      return "This code has reached its limit.";
    case "inactive":
    case "not_found":
    default:
      return "That code isn't valid.";
  }
}

export default function CartDialog({ open, onClose }: CartDialogProps) {
  const { cart, setCart, setOpenCartMenu, cartHydrated, promoCode, setPromoCode } = useCartContext();
  const siteData = useSiteData();

  const siteLogo = siteData?.logo?.currentFile?.source || "/logo.png";
  const businessInfo = siteData?.businessInfo || null;

  const [loadingCheckout, setLoadingCheckout] = useState(false);

  // Promo-code state — the cart owns the applied-code lifecycle (this component
  // stays mounted across open/close, so it persists for the session). Discount
  // here is a DISPLAY value; Stripe re-validates + applies the authoritative
  // amount at checkout (plan §1.3/§5.5).
  const [codeInput, setCodeInput] = useState("");
  const [applyingCode, setApplyingCode] = useState(false);
  const [appliedCode, setAppliedCode] = useState<string | null>(null);
  // The applied code's `newSubtotal` (cents, list based) from validateCoupon.
  // The discount is DERIVED from it against the quoted subtotal on every
  // render, never stored, so a quote that lands after the code was applied can
  // never stack the code on a sale (F4, review-3 BLOCK 5; see lib/cartQuote.ts).
  const [codeNewSubtotal, setCodeNewSubtotal] = useState<number | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  // D-76: a checkout refusal no other notice owns, drawn directly above
  // Checkout whatever the promo box shows. `codeError` lives inside that box,
  // which a shop with no promo codes never draws, so a refusal put there was
  // silent. `codeError` keeps the code's own refusals.
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  // F4: a price the bag showed went up (a sale ended). Checkout waits for a
  // second press so the shopper sees the new total first.
  const [saleEnded, setSaleEnded] = useState(false);
  // QA-W2-1: what changed when checkout refused a line for stock. Its own state,
  // so the cart-change effect that clears a code's error cannot wipe it.
  const [stockNotice, setStockNotice] = useState<string | null>(null);
  // Client F30: lines checkout no longer sells, by checkout price id, with the words to show.
  const [unavailable, setUnavailable] = useState<{ message: string; priceIds: string[]; seasons?: Record<string, SeasonOut> } | null>(null);
  // F642 (release C, SQP-T1): a Square shop's product questions, answered in
  // the cart (lib/cart/cartAsks.ts). Answers by product; the box a required
  // question was left empty in, once Checkout was pressed; and the box to
  // put the cursor in after a re-quote.
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [answerNeeded, setAnswerNeeded] = useState<string | null>(null);
  const answerBoxes = useRef<Record<string, HTMLInputElement | null>>({});
  // The box to put the cursor in once a re-quote has drawn it.
  const pendingAnswerFocus = useRef<string | null>(null);
  // F557, F643 (release C, SQP-T2): the newsletter box, always unticked until
  // the shopper ticks it.
  const [joinTicked, setJoinTicked] = useState(false);

  // Owner ideas T13/T15 (3.9, 3.10): the owner's cart settings, read
  // defensively (absent settings are today's cart, word for word), and the
  // shopper's choices. Every rule is re-checked by VR_Client_API at checkout.
  const settings = useMemo(() => readCartSettings(siteData?.cart), [siteData?.cart]);
  const joinBox = showsJoinBox(settings, siteData?.paymentsProvider, businessInfo?.name, siteData?.subscribersCollectionId);
  const deliveryConfig = useMemo(() => deliveryConfigOf(siteData?.pageConfigs), [siteData?.pageConfigs]);
  const deliveryOn = deliveryConfig?.enabled === true;
  // F54 L-10 D9: no 25 mile default, and no radius line when zones decide the area.
  const radiusMiles = useMemo(
    () => (deliveryOn ? deliveryRadiusLine(deliveryConfig?.config, deliveryZonesBound(siteData?.pageConfigs)) : null),
    [deliveryOn, deliveryConfig, siteData?.pageConfigs],
  );
  // Review B3: no choice at all until the owner saves cart settings; then
  // "Ship it to me" first (and the default) when the shop ships.
  const choices = fulfilmentChoices(settings, { deliveryOn, ships: shipsOrders(businessInfo) });
  const [pickedKind, setKind] = useState<FulfilmentKind | null>(null);
  const kind = currentKind(choices, pickedKind);
  const [zip, setZip] = useState("");
  const [delivery, setDelivery] = useState<DeliveryQuote | null>(null);
  const [checkingZip, setCheckingZip] = useState(false);
  const [pickupAt, setPickupAt] = useState<string | null>(null);
  // F58: the delivery day picked from the quote's days; a new ZIP or bag asks again.
  const [deliveryDay, setDeliveryDay] = useState<string | null>(null);
  // F59: the shipping rate picked; until then the lowest, which is what checkout charges with no pick.
  const [pickedRate, setPickedRate] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [ruleNotice, setRuleNotice] = useState<string | null>(null);
  const pickupOffered = useMemo(
    () =>
      settings.pickup.on &&
      pickupWindows({
        hours: businessInfo?.hours,
        timeZone: siteData?.timezone,
        now: new Date(),
        noticeMinutes: settings.pickup.noticeMinutes,
        daysAhead: settings.pickup.daysAhead,
      }).some((d) => d.times.length > 0),
    // `open`: the window moves with the clock, so it is re-read when the cart opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings.pickup, businessInfo?.hours, siteData?.timezone, open],
  );

  const itemsArray = useMemo(() => {
    const entries = cart ? Object.entries(cart) : [];
    return entries.map(([id, item]) => ({ id, ...item }));
  }, [cart]);

  const totalQty = useMemo(() => {
    return itemsArray.reduce((acc, item) => acc + (item.quantity || 0), 0);
  }, [itemsArray]);

  // Stripe-price-id line items for coupon validation (matches the checkout
  // payload shape — the server keys scope/amount off the price id).
  const cartLineItems = useMemo<CartLineItemInput[]>(
    () =>
      itemsArray
        .filter((item) => item.priceID)
        .map((item) => ({ price: item.priceID, quantity: item.quantity || 1 })),
    [itemsArray]
  );

  // TB-6: a string, so the effects below fire on a real change to the lines
  // and not on a new array with the same contents.
  const linesKey = useMemo(() => cartLinesKey(cartLineItems), [cartLineItems]);
  const linesKeyRef = useRef(linesKey);
  useEffect(() => {
    linesKeyRef.current = linesKey;
  }, [linesKey]);

  // F4 (SF2): live prices from the server quote, asked when the bag opens and
  // when its lines change. Until it answers, and whenever it fails, each line
  // shows its list price (H34: read through the tolerant `cartUnitPrice`, never
  // a bare Number()), which is never below what checkout charges.
  const { quote, requote } = useCartQuote(cartLineItems, linesKey, open);
  const questions = useMemo(
    () => cartQuestions(itemsArray, quote, siteData?.paymentsProvider),
    [itemsArray, quote, siteData?.paymentsProvider],
  );
  // Puts the cursor in a question's box, scrolled into view. False when the
  // box is not drawn (yet).
  const focusAnswerBox = (productId: string): boolean => {
    const box = answerBoxes.current[productId];
    if (!box) return false;
    box.focus();
    box.scrollIntoView({ block: "center" });
    return true;
  };
  // A box a re-quote has just added is in the page only after the render that
  // drew it, so its cursor is placed here.
  useEffect(() => {
    const productId = pendingAnswerFocus.current;
    if (productId && focusAnswerBox(productId)) pendingAnswerFocus.current = null;
  }, [questions]);
  // F526 (release C): a line checkout refused as no longer sold stays in the
  // bag, marked, but the total leaves it out at once (`linesCounted`).
  const { subtotal, discount, total } = useMemo(
    () => bagTotals(linesCounted(itemsArray, unavailable?.priceIds ?? []), quote, appliedCode ? codeNewSubtotal : null),
    [itemsArray, unavailable, quote, appliedCode, codeNewSubtotal]
  );
  const hasDiscount = appliedCode != null && discount > 0;
  // The minimum is checked on the total after the code, as the server checks it.
  const belowMinimum = minimumLine(total, settings.minimumOrder);
  const deliveryLine = kind === "delivery" ? deliveryTotalLine(delivery) : null;
  // F59: "Shipping from $6, free over $50" while shipping is the way (or no way is asked), then the rates once Ship is chosen.
  const shippingLine = shipsOrders(businessInfo) && kind !== "pickup" && kind !== "delivery" ? shippingFromLine(settings.shipping) : null;
  const shipping = shippingSection(settings, kind, total);
  const shipRateId = shipping.show === "rates" ? currentShipRate(shipping.rates, pickedRate) : null;
  // F54 L-10 D7: nothing per line once Pickup or Delivery is chosen.
  const shippingNote = lineShippingNote(shipsOrders(businessInfo), kind);
  // No refusal suggests Pickup when this cart, or the shop's answer, does not offer it.
  const cartOffersPickup = choices.includes("pickup") && delivery?.pickupOffered !== false;
  // Review note 1 on #226: saved settings that leave no way to get the order never check out.
  const noWayToGetOrder = cartHasNoWay(settings, choices);
  // What still blocks checkout, shown, never guessed past: the server decides.
  const blocked = choiceBlock({ settings, kind, pickupOffered, pickupAt, deliveryInArea: delivery?.inArea === true });
  const choiceMissing = blocked !== null;
  // Client F30: the bag's own names for the lines checkout no longer sells (none from an older Client).
  // F749 (5.4.3): each refused line with its season, the headline and the one button.
  const refused = unavailable ? refusedBlock(cart || {}, unavailable) : null;
  const totalLeavesOut = refused ? withoutRefusedLineWithReasons(refused.lines.map((l) => ({ name: l.name, season: Boolean(l.season) }))) : null;
  // Today on the shop's clock (the engine's shopTodayKey, which the barrel does not export).
  const shopToday = nowInZone(scheduleTimezone(siteData?.timezone)).dateISO;

  const onCheckZip = async () => {
    const clean = cleanZip(zip);
    if (!clean || checkingZip) return;
    setCheckingZip(true);
    setDeliveryDay(null);
    setDelivery(await fetchDeliveryQuote(cartLineItems, clean));
    setCheckingZip(false);
  };

  // F4: tell the shopper when a price they were shown went up. Compared quote
  // to quote only; a failed quote is not a sale ending.
  const shownQuoteRef = useRef<CartQuote | null>(null);
  useEffect(() => {
    if (quoteRaisedAPrice(shownQuoteRef.current, quote)) setSaleEnded(true);
    if (quote) shownQuoteRef.current = quote;
  }, [quote]);

  // RW3-4 under F4: once the quote lands, a code that no longer lowers the
  // total (the sale already saves more) is not "applied" and does not ride
  // into checkout.
  useEffect(() => {
    if (appliedCode && discount <= 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the quote lands after render; dropping the code then is RW3-4 (F102: react-hooks 7)
      setAppliedCode(null);
      setPromoCode(null);
      setCodeNewSubtotal(null);
      setCodeError(COUPON_NO_EFFECT_COPY);
    }
  }, [appliedCode, discount, setPromoCode]);

  // A coupon's discount depends on the exact cart. Any cart change invalidates a
  // previously-applied code — clear it rather than show a stale discount (R2).
  // The stored code goes with it (TB-6). Hydration is not a change here: the
  // stored code was saved with these same lines, so its key matches.
  useEffect(() => {
    if (appliedCode) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- a bag change resets what the old bag decided, R2 and TB-6 (F102: react-hooks 7)
      setAppliedCode(null);
      setCodeNewSubtotal(null);
      setCodeError(null);
    }
    setSaleEnded(false);
    setDelivery(null);
    setDeliveryDay(null);
    // Client F30: once the bag changes, a no-longer-available notice may no longer be true.
    setUnavailable(null);
    // D-76: nor may a checkout refusal.
    setCheckoutError(null);
    if (promoCode && promoCode.linesKey !== linesKey) setPromoCode(null);
    // Intentionally keyed on the cart lines only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linesKey]);

  // TB-6: once per page load, after the stored cart is read, re-check a code
  // that was applied before the reload. See lib/promoCodeRestore.ts.
  const restoreStarted = useRef(false);
  useEffect(() => {
    if (!cartHydrated || restoreStarted.current) return;
    restoreStarted.current = true;
    if (!promoCode) return;
    const startedKey = linesKey;
    void revalidateStoredPromoCode({
      stored: promoCode,
      lines: cartLineItems,
      subtotal,
      validate: validateCoupon,
    }).then((restored) => {
      // The bag changed while this was in flight; the effect above has already
      // dropped the code, so a late answer must not bring it back.
      if (linesKeyRef.current !== startedKey) return;
      if (restored.kind === "kept") {
        setAppliedCode(restored.code);
        setCodeNewSubtotal(restored.newSubtotal);
      } else if (restored.kind === "dropped") {
        setPromoCode(null);
        setCodeError(PROMO_CODE_DROPPED_COPY);
      } else if (restored.kind === "discard") {
        setPromoCode(null);
      }
    });
    // Runs once, when hydration completes; the values it reads are those of that render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartHydrated]);

  const setQty = (productId: string, nextQty: number) => {
    const next = { ...(cart || {}) };
    // QA-W2-1 and F385: an increase stops at the line's cap (its own stock, or
    // what a shared count leaves); a decrease is taken as asked; 0 removes the
    // line, never a line of 0 (T-385 review B1). See `nextLineQuantity`.
    const qty = next[productId] ? nextLineQuantity(next, productId, nextQty) : nextQty;
    if (qty <= 0) {
      delete next[productId];
    } else if (next[productId]) {
      next[productId] = { ...next[productId], quantity: qty };
    }
    setCart(next);
  };

  const onApplyCode = async () => {
    const code = codeInput.trim().toUpperCase();
    if (!code || applyingCode || cartLineItems.length === 0) return;
    setApplyingCode(true);
    setCodeError(null);
    try {
      const result: CouponPreview = await validateCoupon(code, cartLineItems);
      // Units, clamping and why a valid code can take nothing off: see
      // lib/couponPreview.ts.
      const previewDiscount = result.valid ? couponPreviewDiscount(result.newSubtotal, subtotal) : 0;
      if (result.valid && previewDiscount > 0) {
        setAppliedCode(code);
        setPromoCode({ code, linesKey });
        // `previewDiscount > 0` proves newSubtotal is a finite number.
        setCodeNewSubtotal(result.newSubtotal as number);
        setCodeInput("");
        setCodeError(null);
      } else if (result.valid) {
        // Valid, but the total did not drop: never say "applied" (RW3-4).
        setAppliedCode(null);
        setPromoCode(null);
        setCodeNewSubtotal(null);
        setCodeError(COUPON_NO_EFFECT_COPY);
      } else {
        setAppliedCode(null);
        setPromoCode(null);
        setCodeNewSubtotal(null);
        setCodeError(couponErrorCopy(result.reason));
      }
    } catch {
      setAppliedCode(null);
      setPromoCode(null);
      setCodeNewSubtotal(null);
      setCodeError(couponErrorCopy(undefined));
    } finally {
      setApplyingCode(false);
    }
  };

  const onRemoveCode = () => {
    setAppliedCode(null);
    setPromoCode(null);
    setCodeNewSubtotal(null);
    setCodeError(null);
    setCodeInput("");
  };

  const onCheckout = async () => {
    if (noWayToGetOrder) return;
    setLoadingCheckout(true);
    setStockNotice(null);
    setRuleNotice(null);
    setUnavailable(null);
    setCheckoutError(null);
    try {
      // F4: price the bag again right before paying. If a price the shopper was
      // shown went up (a sale ended), show the new total and wait for a second
      // press rather than send them to a charge the bag did not show.
      const shown = quote;
      const fresh = await requote();
      if (!fresh.current) return;
      // F642 (SQP-T1, WSQ-13): a required question left empty holds Checkout.
      // Nothing is sent; the cursor goes to the box and the words say why.
      const asked = cartQuestions(itemsArray, fresh.quote, siteData?.paymentsProvider);
      const missing = unansweredRequired(asked, answers);
      if (missing) {
        setAnswerNeeded(missing.productId);
        if (!focusAnswerBox(missing.productId)) pendingAnswerFocus.current = missing.productId;
        return;
      }
      setAnswerNeeded(null);
      const sentAnswers = checkoutAnswers(asked, answers);
      if (quoteRaisedAPrice(shown, fresh.quote)) {
        setSaleEnded(true);
        return;
      }
      setSaleEnded(false);
      await handleCheckout({
        cart,
        requiresShipping: shipsOrders(businessInfo),
        originUrl: window.location.origin,
        ...(appliedCode ? { code: appliedCode } : {}),
        // Only what the shopper chose; nothing for a cart with no settings and
        // one way to get the order, so that body is exactly today's.
        extras: {
          ...checkoutExtras(checkoutChoice({ settings, choices, kind, note, pickupAt, zip, deliveryOn: deliveryDay, shipRateId })),
          // F642 (SV-SQ11): only answered questions, and nothing at all on a Stripe shop.
          ...(sentAnswers.length > 0 ? { answers: sentAnswers } : {}),
          // F557, F643 (SV-SQ13): only when the box shows and the shopper ticked it.
          ...(joinBox && joinTicked ? { joinList: true as const } : {}),
        },
      });
      setOpenCartMenu(false);
    } catch (err) {
      // QA-W2-1: checkout refused a line above its stock. Bring every line down
      // to its stock and say exactly what changed; the code stays, because the
      // stock refusal says nothing about it.
      // One of the shop's own rules refused (a minimum, the delivery area, a
      // pickup time): say so and keep every choice, the code included.
      // F642 (SQP-T1, WSQ-14): the cart did not know of the question yet (the
      // owner turned it on, or made it required, after the cart opened). Say
      // so above Checkout, ask the quote again so its box shows, and put the
      // cursor there.
      if (err instanceof CheckoutShopRuleError && err.code === "QUESTION_REQUIRED") {
        setRuleNotice(err.message);
        const again = await requote();
        const first = unansweredRequired(cartQuestions(itemsArray, again.quote, siteData?.paymentsProvider), answers);
        if (first && !focusAnswerBox(first.productId)) pendingAnswerFocus.current = first.productId;
        return;
      }
      if (err instanceof CheckoutShopRuleError) {
        setRuleNotice(shopRuleWords(err.code, err.message, cartOffersPickup, zip));
        // F58: the day moved off the list; ask the shop's days again so another can be picked.
        if (err.code === "DELIVERY_DAY_UNAVAILABLE") void onCheckZip();
        // F59: the picked rate is gone; fall back to the lowest the cart shows.
        if (err.code === "SHIPPING_RATE_UNAVAILABLE") setPickedRate(null);
        return;
      }
      if (err instanceof CheckoutUnavailableError) {
        // Keep every choice and the code; the shopper takes the named lines out in one tap.
        setUnavailable({ message: err.message, priceIds: err.priceIds ?? [], ...(err.seasons ? { seasons: err.seasons } : {}) });
        return;
      }
      if (err instanceof CheckoutStockError) {
        // The lines and counts checkout named win; the stock stored at add time
        // is only the fallback for an older Client that names none.
        const { cart: adjusted, changed } = err.items
          ? applyShortStock(cart || {}, err.items)
          : clampCartToStock(cart || {});
        if (changed.length > 0) setCart(adjusted);
        setStockNotice(stockAdjustedMessage(changed, siteSoldWord(siteData?.pageConfigs, lookShopRule)));
        return;
      }
      // Re-validation failed at checkout (e.g. code limit hit between apply and
      // checkout). Clear the code + surface the error — never proceed silently
      // and never silently charge full (plan §5.5 / R2).
      if (appliedCode) {
        setAppliedCode(null);
        setPromoCode(null);
        setCodeNewSubtotal(null);
      }
      // D-76: above Checkout, not in the promo box, which a shop without codes
      // never draws (a 409 there used to show nothing at all).
      setCheckoutError(checkoutRefusalLine(err));
    } finally {
      setLoadingCheckout(false);
    }
  };

  if (!open) return null;

  // F772 (A2n): a Radix Dialog shell around today's body: Escape, the scrim and
  // Close close it (never while checkout is starting), Tab stays inside, and
  // focus returns to the cart button that opened it.
  return (
    <Dialog.Root open onOpenChange={(next) => { if (!next && !loadingCheckout) onClose?.(); }}>
      <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/35 backdrop-blur-[2px]" />

      <Dialog.Content
        aria-describedby={undefined}
        className="fixed z-[61] inset-x-0 bottom-0 h-[85svh] rounded-t-3xl bg-[var(--surface,#fff)] text-[var(--text-primary,#0b1220)] shadow-2xl outline-none md:inset-y-0 md:right-0 md:left-auto md:h-full md:w-[420px] md:rounded-none flex flex-col"
      >
        {/* Header */}
        <div className="sticky top-0 z-10 border-b border-black/10 bg-[var(--surface,#fff)] px-4 pt-4 pb-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              {/* BrandMark: aspect-aware — a wide wordmark logo falls back to
                  the site's FAVICON tile (else a letter-mark) instead of a
                  center-cropped letter slice. */}
              <BrandMark src={siteLogo} name={siteData?.name} fallbackSrc={siteData?.favicon} shape="avatar" size={40} radius={14} />
              <div className="leading-tight">
                <Dialog.Title asChild>
                  <div className="text-base font-semibold">{settings.title}</div>
                </Dialog.Title>
                <div className="text-xs text-black/55">
                  {totalQty
                    ? `${totalQty} item${totalQty === 1 ? "" : "s"}`
                    : "No items yet"}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => !loadingCheckout && onClose?.()}
              className="h-11 w-11 cursor-pointer rounded-xl border border-black/10 bg-white/70 hover:bg-white"
              aria-label="Close cart"
            >
              <X className="mx-auto h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Items */}
        <div className="flex-1 overflow-y-auto px-4 py-3">
          {itemsArray.length === 0 ? (
            <div className="mt-10 text-center">
              <div className="mx-auto mb-3 h-12 w-12 rounded-2xl bg-black/5 flex items-center justify-center">
                <ShoppingBag className="h-5 w-5 opacity-70" />
              </div>
              <div className="text-sm font-semibold">{settings.emptyText}</div>
              <div className="mt-1 text-xs text-black/55">
                Add something you love and it&apos;ll show up here.
              </div>
              <button
                type="button"
                onClick={() => onClose?.()}
                className="mt-4 h-10 px-4 cursor-pointer rounded-xl border border-black/10 bg-white hover:bg-black/5 text-sm font-medium"
              >
                Keep shopping
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {itemsArray.map((item) => {
                const price = linePrice(item, quote);
                const line = price.unit * (item.quantity || 0);
                return (
                  <div
                    key={item.id}
                    className="rounded-2xl border border-black/10 bg-white/70 p-3 shadow-sm"
                  >
                    <div className="flex gap-3">
                      <div className="h-16 w-16 rounded-xl bg-black/5 overflow-hidden flex-shrink-0">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={item?.imageUrl || siteLogo}
                          alt={item?.name || "Cart item"}
                          // Logo fallback must NEVER be cropped (wordmark logos
                          // die in object-cover) — contain it on white instead.
                          className={item?.imageUrl ? "h-full w-full object-cover" : "h-full w-full object-contain bg-white p-1.5"}
                        />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            {/* Release C (the renderer builder's find): a long name wraps to
                                two lines, never cut to one, and the full name stays in the
                                text, so a screen reader reads it whole. Walk D-31. */}
                            <div data-cart-line-name="" className="line-clamp-2 break-words text-sm font-semibold">
                              {item?.name}
                            </div>
                            <div className="mt-1 text-xs text-black/60">
                              {price.was !== null ? (
                                <>
                                  <span className="sr-only">Was </span>
                                  <s className="text-black/40">{currency(price.was)}</s>{" "}
                                  <span className="sr-only">Now </span>
                                </>
                              ) : null}
                              {currency(price.unit)}{" "}
                              <span className="text-black/35">&bull;</span>{" "}
                              <span className="text-black/70">
                                {currency(line)}
                              </span>
                            </div>
                            {price.saleName ? (
                              <div
                                className="mt-0.5 truncate text-xs font-semibold"
                                style={{ color: "var(--primary,#365b99)" }}
                                title={price.saleName}
                              >
                                {price.saleName}
                              </div>
                            ) : null}
                          </div>

                          {/* F813: 44 by 44 (PH-5), was 32. */}
                          <button
                            type="button"
                            className="h-11 w-11 shrink-0 cursor-pointer rounded-xl border border-black/10 bg-white hover:bg-black/5"
                            onClick={() => setQty(item.id, 0)}
                            aria-label="Remove item"
                          >
                            <Trash2 className="mx-auto h-4 w-4" />
                          </button>
                        </div>

                        <div className="mt-2 flex items-center justify-between">
                          <div className="inline-flex items-center gap-1 rounded-full border border-black/10 bg-white px-2 py-1">
                            <button
                              type="button"
                              className="h-7 w-7 cursor-pointer rounded-full hover:bg-black/5 disabled:opacity-40"
                              disabled={loadingCheckout}
                              onClick={() =>
                                setQty(item.id, (item.quantity || 0) - 1)
                              }
                              aria-label="Decrease quantity"
                            >
                              <Minus className="mx-auto h-4 w-4" />
                            </button>
                            <div className="min-w-8 text-center text-sm font-semibold">
                              {item.quantity || 0}
                            </div>
                            <button
                              type="button"
                              className="h-7 w-7 cursor-pointer rounded-full hover:bg-black/5 disabled:opacity-40"
                              disabled={
                                loadingCheckout ||
                                atLineCap(cart || {}, item.id)
                              }
                              onClick={() =>
                                setQty(item.id, (item.quantity || 0) + 1)
                              }
                              aria-label="Increase quantity"
                            >
                              <Plus className="mx-auto h-4 w-4" />
                            </button>
                          </div>

                          {shippingNote ? <div className="text-xs text-black/55">{shippingNote}</div> : null}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
              {/* F642 (release C, SQP-T1; mockup M-SQ-1): a Square shop's product
                  questions, one box each under the items. The label is the owner's
                  question as written; an optional one says so; a required one has no
                  mark and holds Checkout until it is answered. */}
              {questions.map((q) => {
                const boxId = `vr-cart-answer-${q.productId}`;
                const needed = answerNeeded === q.productId;
                return (
                  <div key={q.productId} data-cart-question="">
                    <label htmlFor={boxId} className="mb-1.5 flex items-baseline justify-between gap-2 text-xs font-semibold text-black/70">
                      <span className="min-w-0 break-words">{q.question}</span>
                      {q.required ? null : <span className="shrink-0 font-normal text-black/50">{QUESTION_OPTIONAL}</span>}
                    </label>
                    <input
                      id={boxId}
                      ref={(el) => {
                        answerBoxes.current[q.productId] = el;
                      }}
                      type="text"
                      value={answers[q.productId] ?? ""}
                      maxLength={ANSWER_MAX}
                      placeholder={ANSWER_PLACEHOLDER}
                      disabled={loadingCheckout}
                      aria-invalid={needed}
                      aria-describedby={needed ? `${boxId}-needed` : undefined}
                      onChange={(e) => {
                        const value = e.target.value;
                        setAnswers((prev) => ({ ...prev, [q.productId]: value }));
                        if (needed && value.trim()) setAnswerNeeded(null);
                      }}
                      className="h-10 w-full rounded-xl border border-black/10 bg-white px-3 text-base md:text-sm outline-none focus:border-black/25 disabled:opacity-60"
                    />
                    {needed ? (
                      <div id={`${boxId}-needed`} role="alert" className="mt-1 text-xs font-medium">
                        {ANSWER_NEEDED}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="sticky bottom-0 border-t border-black/10 bg-[var(--surface,#fff)] px-4 py-4">
          {/* Promo code (plan §5.5). Display only — Stripe re-validates + applies
              the authoritative discount at checkout. */}
          {itemsArray.length > 0 ? (
            <CartChoices
              settings={settings}
              choices={choices}
              kind={kind}
              onKind={(next) => {
                setKind(next);
                setRuleNotice(null);
              }}
              shipping={shipping}
              shipRateId={shipRateId}
              onShipRateId={setPickedRate}
              radiusMiles={radiusMiles}
              zip={zip}
              onZip={(next) => {
                setZip(next);
                setDelivery(null);
                setDeliveryDay(null);
              }}
              onCheckZip={() => void onCheckZip()}
              checkingZip={checkingZip}
              delivery={delivery}
              deliveryOn={deliveryDay}
              onDeliveryOn={setDeliveryDay}
              hours={businessInfo?.hours}
              timeZone={siteData?.timezone}
              pickupAt={pickupAt}
              noPickupTimes={blocked === "no-pickup-times"}
              onPickupAt={setPickupAt}
              note={note}
              onNote={setNote}
              disabled={loadingCheckout}
            />
          ) : null}

          {itemsArray.length > 0 && showsPromoBox(settings, siteData?.tier) ? (
            <div className="mb-3">
              {appliedCode ? (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-black/10 bg-black/[0.02] px-3 py-2">
                  <div className="flex items-center gap-2 min-w-0 text-sm font-semibold">
                    <Check className="h-4 w-4 shrink-0" style={{ color: "var(--primary,#365b99)" }} aria-hidden="true" />
                    <span className="truncate">{appliedCode} applied</span>
                  </div>
                  <button
                    type="button"
                    onClick={onRemoveCode}
                    disabled={loadingCheckout}
                    className="h-7 w-7 shrink-0 cursor-pointer rounded-lg border border-black/10 bg-white hover:bg-black/5 disabled:opacity-50"
                    aria-label="Remove promo code"
                  >
                    <X className="mx-auto h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <>
                  <label className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-black/55">
                    <Tag className="h-3.5 w-3.5" aria-hidden="true" />
                    Promo code
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={codeInput}
                      onChange={(e) => setCodeInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void onApplyCode();
                        }
                      }}
                      disabled={applyingCode || loadingCheckout}
                      placeholder="Enter code"
                      autoCapitalize="characters"
                      autoCorrect="off"
                      spellCheck={false}
                      aria-invalid={!!codeError}
                      className="h-10 flex-1 rounded-xl border border-black/10 bg-white px-3 text-base md:text-sm uppercase tracking-wide outline-none focus:border-black/25 disabled:opacity-60"
                    />
                    <button
                      type="button"
                      onClick={() => void onApplyCode()}
                      disabled={applyingCode || loadingCheckout || !codeInput.trim()}
                      className="h-10 px-4 cursor-pointer rounded-xl border border-black/10 bg-white text-sm font-semibold hover:bg-black/5 disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2 min-w-[84px]"
                    >
                      {applyingCode ? (
                        <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                      ) : (
                        "Apply"
                      )}
                    </button>
                  </div>
                  {codeError ? (
                    <div className="mt-1.5 text-xs font-medium" style={{ color: "#b91c1c" }} role="alert">
                      {codeError}
                    </div>
                  ) : null}
                </>
              )}
            </div>
          ) : null}

          {stockNotice ? (
            <div className="mb-2 text-xs font-medium" role="alert">
              {stockNotice}
            </div>
          ) : null}

          {ruleNotice ? (
            <div className="mb-2 text-xs font-medium" role="alert">
              {ruleNotice}
            </div>
          ) : null}

          {unavailable && refused ? (
            <div className="mb-2 text-xs font-medium" role="alert">
              <div>{refused.headline}</div>
              {/* F749: a season line on a line of its own, wrapping, never cut. */}
              {refused.lines.filter((l) => l.season).map((l) => (
                <div key={`season-${l.name}`} className="mt-1 text-black/70">
                  {seasonLineWords(l.name, l.season!, seasonOutLabel(l.season, shopToday))}
                </div>
              ))}
              {refused.lines.some((l) => !l.season) ? (
                <div className="mt-1 min-w-0 truncate text-black/70">{refused.lines.filter((l) => !l.season).map((l) => l.name).join(", ")}</div>
              ) : null}
              {/* One Remove under all the named lines, whenever any line is refused. */}
              {refused.showRemove ? (
                <div className="mt-1 flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setCart(withoutUnavailableLines(cart || {}, unavailable.priceIds).cart);
                      setUnavailable(null);
                    }}
                    // F813: 44 px tall (PH-5), was 32.
                    className="h-11 shrink-0 cursor-pointer rounded-lg border border-black/10 bg-white px-3 text-xs font-semibold hover:bg-black/5"
                  >
                    {REMOVE_UNAVAILABLE_LABEL}
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {saleEnded ? (
            <div className="mb-2 text-xs font-medium" role="status">
              {SALE_ENDED_COPY}
            </div>
          ) : null}

          <div className="flex items-center justify-between text-sm">
            <div className="text-black/60">Subtotal</div>
            <div className="font-semibold">{currency(subtotal)}</div>
          </div>
          {totalLeavesOut ? <div className="mt-0.5 text-xs text-black/60">{totalLeavesOut}</div> : null}

          {hasDiscount ? (
            <>
              <div className="mt-1 flex items-center justify-between text-sm">
                <div className="text-black/60">Discount{appliedCode ? ` (${appliedCode})` : ""}</div>
                <div className="font-semibold" style={{ color: "var(--primary,#365b99)" }}>
                  −{currency(discount)}
                </div>
              </div>
              <div className="mt-1 flex items-center justify-between text-sm">
                <div className="text-black/70 font-semibold">Total</div>
                <div className="font-bold">{currency(total)}</div>
              </div>
            </>
          ) : null}

          {deliveryLine ? (
            <div className="mt-1 flex items-center justify-between text-sm">
              <div className="text-black/60">{deliveryLine}</div>
            </div>
          ) : null}

          {shippingLine && itemsArray.length > 0 ? (
            <div className="mt-1 flex items-center justify-between text-sm">
              <div className="text-black/60">{shippingLine}</div>
            </div>
          ) : null}

          {belowMinimum && itemsArray.length > 0 ? (
            <div className="mt-2 text-xs font-medium" role="status">
              {belowMinimum}
            </div>
          ) : null}

          {noWayToGetOrder ? (
            <div className="mt-3 text-sm font-medium" role="status">
              {NO_WAY_TO_GET_ORDER}
            </div>
          ) : (
            <>
              {/* F557, F643 (release C, SQP-T2; mockup M-SQ-1): the newsletter
                  box above Checkout, on a Stripe or a Square shop with the
                  owner's switch on and a mailing list (release D). It always
                  starts unticked. */}
              {joinBox && itemsArray.length > 0 && businessInfo?.name ? (
                <label className="mt-3 flex cursor-pointer items-start gap-2.5 text-sm" data-cart-join-list="">
                  <input
                    type="checkbox"
                    checked={joinTicked}
                    onChange={(e) => setJoinTicked(e.target.checked)}
                    disabled={loadingCheckout}
                    className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-[var(--primary,#365b99)]"
                  />
                  <span>
                    <span className="block font-medium">{joinBoxLabel(businessInfo.name)}</span>
                    <span className="block text-xs text-black/60">{JOIN_BOX_LINE}</span>
                  </span>
                </label>
              ) : null}
              {checkoutError ? (
                <div className="mt-3 text-xs font-medium" role="alert" data-cart-checkout-error="">
                  {checkoutError}
                </div>
              ) : null}
              <button
                type="button"
                onClick={onCheckout}
                disabled={!itemsArray.length || loadingCheckout || Boolean(belowMinimum) || choiceMissing}
                className="mt-3 h-11 w-full rounded-2xl cursor-pointer font-semibold disabled:opacity-60 disabled:cursor-not-allowed text-[var(--text-inverse,#fff)] bg-[var(--primary,#365b99)] hover:opacity-95 active:scale-[0.99] transition flex items-center justify-center gap-2"
              >
                {loadingCheckout ? (
                  <>
                    <span className="h-4 w-4 rounded-full border-2 border-white/40 border-t-white animate-spin" />
                    <span>Starting checkout&hellip;</span>
                  </>
                ) : (
                  <span>{settings.checkoutLabel}</span>
                )}
              </button>

              <div className="mt-2 text-[11px] text-black/50 text-center">
                {/* H36: never name the payment company here. The group's active
                    provider is resolved server-side at checkout and can be Square,
                    so a hardcoded name told a Square shopper the wrong company was
                    about to take their card. This is the same neutral sentence the
                    renderer's own cart chrome uses. */}
                You&apos;ll be redirected to a secure checkout.
              </div>
            </>
          )}
        </div>
      </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
