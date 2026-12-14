"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useCartContext } from "@/contexts/CartContext";
import { useSiteData } from "@/contexts/SiteDataContext";
import { CartDialog as EngineCartDialog, deliveryConfigOf, lookShopRule, nowInZone, pickupWindows, scheduleTimezone, seasonOutLabel, useSiteRenderer } from "@hillbombcreations/site-renderer";
import {
  checkoutChoice,
  checkoutExtras,
  choiceBlock,
  cartHasNoWay,
  cleanZip,
  currentKind,
  currentShipRate,
  deliveryRadiusLine,
  deliveryTotalLine,
  deliveryZonesBound,
  fulfilmentChoices,
  lineShippingNote,
  minimumLine,
  pickupDaysOffered,
  readCartSettings,
  showsPromoBox,
  shippingFromLine,
  shippingSection,
  shopTimeZoneNote,
  type DeliveryQuote,
  type FulfilmentKind,
} from "@/lib/cart/cartSettings";
import {
  cartWindowChoices,
  cartWindowLines,
  cartWindowProps,
  cartWindowQuestions,
  cartWindowRefused,
  focusAnswerBoxIn,
} from "@/lib/cart/cartWindow";
import type { CartDialogProps } from "@/types/Cart";
import { ordersPausedLine, shopRuleWords } from "@/lib/checkoutRequest";
import {
  handleCheckout,
  CheckoutOrdersPausedError,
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
import { bagTotals, quoteRaisedAPrice, type CartQuote } from "@/lib/cartQuote";
import { useCartQuote } from "@/hooks/use-cart-quote";
import { cartQuestions, checkoutAnswers, showsJoinBox, unansweredRequired } from "@/lib/cart/cartAsks";
import { applyShortStock, clampCartToStock, linesCounted, nextLineQuantity, stockAdjustedMessage, withoutUnavailableLines } from "@/lib/cartStock";
import { withoutRefusedLineWithReasons, type SeasonOut } from "@/lib/seasonOut";
import { shipsOrders } from "@/lib/shipping";
import { couponErrorCopy, couponPreviewDiscount, COUPON_NO_EFFECT_COPY } from "@/lib/couponPreview";
import { cartLinesKey, revalidateStoredPromoCode, PROMO_CODE_DROPPED_COPY } from "@/lib/promoCodeRestore";

export default function CartDialog({ open, onClose }: CartDialogProps) {
  const { cart, setCart, setOpenCartMenu, cartHydrated, promoCode, setPromoCode } = useCartContext();
  const siteData = useSiteData();
  // ORDER-PAUSE: the engine provider's pause (it follows the engine's clock); see `ordersPaused` below.
  const rendererPause = useSiteRenderer().commerce?.ordersPause;

  const siteLogo = siteData?.logo?.currentFile?.source || "/logo.png";
  const businessInfo = siteData?.businessInfo || null;

  const [loadingCheckout, setLoadingCheckout] = useState(false);

  // Promo-code state — the cart owns the applied-code lifecycle (this component
  // stays mounted across open/close, so it persists for the session). Discount
  // here is a DISPLAY value; Stripe re-validates + applies the authoritative
  // amount at checkout (plan §1.3/§5.5). The typed code is the engine window's
  // own box (TPL-F418); it hands the code to `onApplyCode`.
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
  // Filled by the engine window's focus handle (`onQuestionBox`) as each box mounts.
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
  // Pickup times from the renderer's one rule (the server checks the same
  // one), re-read when the cart opens, and only the days with a time left
  // (F429 part 2). No time at all means no picker.
  const pickupDays = useMemo(
    () =>
      settings.pickup.on
        ? pickupDaysOffered(
            pickupWindows({
              hours: businessInfo?.hours,
              timeZone: siteData?.timezone,
              now: new Date(),
              noticeMinutes: settings.pickup.noticeMinutes,
              daysAhead: settings.pickup.daysAhead,
            }),
          )
        : [],
    // `open`: as above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings.pickup, businessInfo?.hours, siteData?.timezone, open],
  );
  // The cart draws its choices only with items, which load from the browser
  // after hydration, so reading the browser's zone here never differs from a server render.
  const zoneNote = useMemo(
    () => shopTimeZoneNote(siteData?.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone),
    [siteData?.timezone],
  );

  const itemsArray = useMemo(() => {
    const entries = cart ? Object.entries(cart) : [];
    return entries.map(([id, item]) => ({ id, ...item }));
  }, [cart]);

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
  const focusAnswerBox = (productId: string): boolean => focusAnswerBoxIn(answerBoxes.current, productId);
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

  // The engine window hands over the typed code, trimmed and upper cased.
  const onApplyCode = async (code: string) => {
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
        setCodeError(couponErrorCopy(result.reason, result.message));
      }
    } catch {
      // TPL-1: a dropped connection says nothing about the code.
      setAppliedCode(null);
      setPromoCode(null);
      setCodeNewSubtotal(null);
      setCodeError(couponErrorCopy("unchecked"));
    } finally {
      setApplyingCode(false);
    }
  };

  const onRemoveCode = () => {
    setAppliedCode(null);
    setPromoCode(null);
    setCodeNewSubtotal(null);
    setCodeError(null);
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
      // ORDER-PAUSE (SV-12): the business paused orders after this page was
      // served. Its own message when the site data has one, else W-S5; every
      // line, choice and the code stay.
      if (err instanceof CheckoutOrdersPausedError) {
        setCheckoutError(ordersPausedLine(siteData?.ordersPause?.message));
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

  // F642 (SQP-T1): an answer typed into a question's box; the "needed" mark goes once it holds words.
  const onAnswer = (productId: string, value: string) => {
    setAnswers((prev) => ({ ...prev, [productId]: value }));
    if (answerNeeded === productId && value.trim()) setAnswerNeeded(null);
  };

  // P5's focus handle: the engine window hands each answer box over as it mounts (null as it goes).
  const onQuestionBox = (productId: string, element: HTMLInputElement | null) => {
    answerBoxes.current[productId] = element;
  };

  if (!open) return null;

  // Release E, ORDER-PAUSE (engine review 1 N3): the provider's pause, not the
  // site data's, so the paused cart ends by itself at the back on moment. The
  // engine then draws the owner's message in place of Checkout.
  const ordersPaused = rendererPause ? { message: rendererPause.message, backOn: rendererPause.backOn, timezone: siteData?.timezone } : null;

  // TPL-F418: the engine's one cart window draws every part from these props,
  // with the shell's keyboard behaviour (F772): Escape, the scrim and Close
  // close it (never while checkout is starting), Tab stays inside, and focus
  // returns to the cart button that opened it. What each part says is decided
  // above, by the same hooks and libraries as before.
  return (
    <EngineCartDialog
      {...cartWindowProps(
        {
          open,
          loading: loadingCheckout,
          settings,
          logoUrl: siteLogo,
          siteName: siteData?.name,
          favicon: siteData?.favicon,
          lines: cartWindowLines(itemsArray, quote, cart || {}, shippingNote),
          questions: cartWindowQuestions(questions),
          answers,
          answerNeeded,
          showsPromo: showsPromoBox(settings, siteData?.tier),
          appliedCode,
          discount,
          codeError,
          applyingCode,
          choices: cartWindowChoices({
            settings,
            choices,
            kind,
            onKind: (next) => {
              setKind(next);
              setRuleNotice(null);
            },
            shipping,
            shipRateId,
            onShipRateId: setPickedRate,
            radiusMiles,
            zip,
            onZip: (next) => {
              setZip(next);
              setDelivery(null);
              setDeliveryDay(null);
            },
            onCheckZip: () => void onCheckZip(),
            checkingZip,
            delivery,
            deliveryOn: deliveryDay,
            onDeliveryOn: setDeliveryDay,
            pickupDays,
            pickupAt,
            onPickupAt: setPickupAt,
            timeZone: siteData?.timezone,
            zoneNote,
            noPickupTimes: blocked === "no-pickup-times",
            note,
            onNote: setNote,
            disabled: loadingCheckout,
          }),
          ruleNotice,
          deliveryLine,
          noWayToGetOrder,
          stockNotice,
          // Client F30, F749: drawn only while checkout's refusal stands.
          refused: unavailable
            ? cartWindowRefused(refused, (season) => seasonOutLabel(season, shopToday), () => {
                setCart(withoutUnavailableLines(cart || {}, unavailable.priceIds).cart);
                setUnavailable(null);
              })
            : null,
          saleEnded,
          subtotal,
          total,
          // CART-TAX-FLAG: only a real `true` from the site data turns the engine's tax line on.
          salesTax: siteData?.salesTax === true,
          totalLeavesOut,
          shippingLine,
          belowMinimum,
          // F557, F643 (SQP-T2): on a Stripe or a Square shop with the owner's
          // switch on and a mailing list; it always starts unticked.
          joinBusinessName: joinBox && businessInfo?.name ? businessInfo.name : null,
          joinTicked,
          checkoutError,
          choiceMissing,
        },
        {
          onClose: () => onClose?.(),
          onSetQty: setQty,
          onApplyCode,
          onRemoveCode,
          onAnswer,
          onJoin: setJoinTicked,
        },
      )}
      onCheckout={() => void onCheckout()}
      onQuestionBox={onQuestionBox}
      ordersPaused={ordersPaused}
    />
  );
}
