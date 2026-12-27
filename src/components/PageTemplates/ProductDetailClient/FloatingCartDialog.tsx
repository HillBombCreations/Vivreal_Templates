"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { CheckCircle2, X, Loader2 } from "lucide-react";
import { useCartContext } from "@/contexts/CartContext";
import { useSiteData } from "@/contexts/SiteDataContext";
import { getSafeFieldValue, resolveVariantableString } from "@/lib/utils/variantUtils";
import {
  ADDED_CARD_HEADING,
  ADDED_CARD_CHECKOUT_FAILED,
  ADDED_CARD_HINT,
  addedCardLine,
  cardCloseAt,
  CheckoutShopRuleError,
  fetchCartQuote,
  handleCheckout,
  viewCartLabel,
  type AddedCardEvent,
} from "@/lib/utils/cartUtils";
import { quoteAsksQuestion } from "@/lib/cart/cartAsks";
import type { FloatingCartDialogProps } from "@/types/Cart";
import { shipsOrders } from "@/lib/shipping";
import { deliveryConfigOf } from "@hillbombcreations/site-renderer";
import { labelInkOnFill } from "@hillbombcreations/site-renderer/contrast";
import { cartNeedsChoices, readCartSettings } from "@/lib/cart/cartSettings";

/** Computers get a card beside the page (non-modal); phones a modal sheet. */
const COMPUTER_QUERY = "(min-width: 768px)";

function subscribeComputer(onChange: () => void): () => void {
  const mq = window.matchMedia(COMPUTER_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}
const readComputer = () => window.matchMedia(COMPUTER_QUERY).matches;
// The server never draws the card open, so its answer only fills the first paint.
const readComputerOnServer = () => false;

/**
 * The "Added to your cart" card (F769, F771 A2, F772). A Radix Dialog: on a
 * phone a modal sheet (scrim, Tab kept inside), on a computer a non-modal card
 * top right. Focus moves to its heading when it opens; Escape, Close, the scrim,
 * View cart and Checkout close it, and every close puts focus back on the button
 * that added the item. It closes itself by `cardCloseAt`'s one rule.
 */
export default function FloatingCartDialog({
  open,
  onClose,
  product,
  quantity,
  cartCount,
  variant,
}: FloatingCartDialogProps) {
  const siteData = useSiteData();
  const { cart, openCartMenu, setOpenCartMenu } = useCartContext();

  const primary = siteData?.primary ?? "var(--primary,#365b99)";
  const siteLogo = siteData?.logo?.currentFile?.source || "/logo.png";
  const businessInfo = siteData?.businessInfo;

  const [loadingCheckout, setLoadingCheckout] = useState(false);
  const [disableButtons, setDisableButtons] = useState(false);
  // The cart whose Checkout did not start: the card says so until the cart changes or Checkout is pressed again.
  const [failedCart, setFailedCart] = useState<typeof cart | null>(null);
  const checkoutFailed = failedCart === cart;
  // The cart as it is now, for a checkout that fails after the shopper has changed it.
  const cartRef = useRef(cart);
  useEffect(() => {
    cartRef.current = cart;
  }, [cart]);
  const failedLineId = useId();
  const held = loadingCheckout || checkoutFailed;
  const modal = !useSyncExternalStore(subscribeComputer, readComputer, readComputerOnServer);

  const headingRef = useRef<HTMLHeadingElement | null>(null);
  // The button the shopper pressed to add the item; every close returns here.
  const openerRef = useRef<HTMLElement | null>(null);
  // This close is on the way to the cart.
  const toCartRef = useRef(false);
  const eventsRef = useRef<AddedCardEvent[]>([]);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const safeName = useMemo(() => {
    const base = getSafeFieldValue(product, "name", variant) || "";
    return variant && variant !== "default" ? `${base} (${variant})` : base;
  }, [product, variant]);

  // F769: the stored price is display text ("$1,440.00"); addedCardLine reads it
  // with the cart's own parser and money format, never a bare Number().
  const rawPrice = useMemo(() => getSafeFieldValue(product, "price", variant), [product, variant]);

  const safeImg = useMemo(() => {
    if (!product) return siteLogo;
    return getSafeFieldValue(product, "imageUrl", variant) || siteLogo;
  }, [product, variant, siteLogo]);

  const safeUnit = useMemo(
    () => resolveVariantableString(product?.quantityUnit, variant) ?? "",
    [product, variant],
  );

  const clearTimer = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  };

  // Re-reads the close rule after every event and arms one timer for it.
  const record = useCallback(
    (type: AddedCardEvent["type"]) => {
      eventsRef.current = [...eventsRef.current, { type, at: Date.now() }];
      clearTimer();
      const at = cardCloseAt(eventsRef.current);
      if (at === null) return;
      timerRef.current = setTimeout(() => onClose(), Math.max(0, at - Date.now()));
    },
    [onClose],
  );

  useEffect(() => {
    if (!open) {
      clearTimer();
      return;
    }
    if (typeof document !== "undefined") {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body) openerRef.current = active;
    }
    eventsRef.current = [];
    record("open");
    return clearTimer;
    // Opening is the only event this effect records; `record` changes with onClose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // The card never closes itself while checkout starts or while it says one did not; afterwards the rule resumes.
  useEffect(() => {
    if (!open) return;
    record(held ? "hold" : "release");
    return clearTimer;
  }, [open, held, record]);

  // The cart opened from the page's header takes over from the card, which would sit over its buttons. Not while a
  // checkout starts: its failure would go unsaid.
  useEffect(() => {
    if (open && openCartMenu && !loadingCheckout) onClose();
    // Only the cart opening does this: a checkout that fails under an open cart still says so.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openCartMenu]);

  const handleOpenCart = () => {
    if (disableButtons) return;
    toCartRef.current = true;
    onClose();
  };

  const onCheckout = async () => {
    if (disableButtons) return;
    // Emptied behind this card, the cart has nothing to check out: it opens, and says it is empty.
    if (Object.keys(cart).length === 0) {
      handleOpenCart();
      return;
    }
    // Owner ideas T13/T15: with a note, a pickup time, a minimum or a choice
    // of pickup and delivery, the shopper decides in the cart, so this quick
    // card opens it instead of skipping straight past those choices.
    // Release C (SQP-T3, FP1.4): the same for the newsletter box (either
    // provider) and, on a Square shop, a product question in the cart, which
    // only the cart can ask; the cart's quote says whether one has a question.
    const settings = readCartSettings(siteData?.cart);
    const ways = { deliveryOn: deliveryConfigOf(siteData?.pageConfigs)?.enabled === true, ships: shipsOrders(siteData?.businessInfo) };
    if (cartNeedsChoices(settings, ways)) {
      handleOpenCart();
      return;
    }
    setFailedCart(null);
    setLoadingCheckout(true);
    setDisableButtons(true);
    if (siteData?.paymentsProvider === "square") {
      const lines = Object.values(cart || {})
        .filter((item) => item.priceID)
        .map((item) => ({ price: item.priceID, quantity: item.quantity || 1 }));
      if (cartNeedsChoices(settings, ways, { square: true, lineAsks: quoteAsksQuestion(await fetchCartQuote(lines)) })) {
        setLoadingCheckout(false);
        setDisableButtons(false);
        handleOpenCart();
        return;
      }
    }
    try {
      await handleCheckout({
        cart,
        requiresShipping: shipsOrders(businessInfo),
        originUrl: window.location.origin,
      });
      setOpenCartMenu(false);
      onClose();
    } catch (error) {
      // Release C (SQP-T3): a question the cart's quote did not know of yet.
      // The cart opens with its box, never a dead end.
      if (error instanceof CheckoutShopRuleError && error.code === "QUESTION_REQUIRED") {
        handleOpenCart();
        return;
      }
      setFailedCart(cartRef.current);
    } finally {
      // Also when it started: the pay page can be stopped on its way, and the next card opens on this same page.
      setLoadingCheckout(false);
      setDisableButtons(false);
    }
  };

  const onOpenChange = (next: boolean) => {
    if (!next && !loadingCheckout) onClose();
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange} modal={modal}>
      <Dialog.Portal>
        {modal ? <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/40 md:hidden" /> : null}
        <Dialog.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            headingRef.current?.focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            const toCart = toCartRef.current;
            toCartRef.current = false;
            if (openCartMenu) return;
            openerRef.current?.focus();
            // Last, so the cart takes the focus from there and gives it back there when it closes.
            if (toCart) setOpenCartMenu(true);
          }}
          // A computer's card sits beside the page: clicking the page never dismisses it.
          onInteractOutside={(e) => {
            if (!modal) e.preventDefault();
          }}
          onFocus={(e) => {
            if (e.target !== headingRef.current) record("focusin");
          }}
          onBlur={(e) => {
            const next = e.relatedTarget as Node | null;
            if (!next || !e.currentTarget.contains(next)) record("focusout");
          }}
          onPointerEnter={() => record("pointerenter")}
          onPointerLeave={() => record("pointerleave")}
          // The card's ground is white on every shop, so its words are its own too: a dark shop's are light.
          className="fixed z-[81] inset-x-0 bottom-0 rounded-t-3xl bg-white p-4 text-[#111111] shadow-2xl outline-none md:inset-x-auto md:bottom-auto md:top-4 md:right-4 md:w-[360px] md:rounded-2xl md:border md:border-black/10 md:bg-white/90 md:backdrop-blur md:shadow-lg"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2">
              <CheckCircle2 className="h-5 w-5 shrink-0 text-green-700" aria-hidden />
              <Dialog.Title asChild>
                <h2 ref={headingRef} tabIndex={-1} className="text-sm font-semibold outline-none">
                  {ADDED_CARD_HEADING}
                </h2>
              </Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-disabled={loadingCheckout || undefined}
                className="h-11 w-11 shrink-0 cursor-pointer rounded-full grid place-items-center hover:bg-black/5 transition aria-disabled:opacity-60"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>

          {product && (
            <div className="mt-3 flex items-center gap-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={safeImg}
                alt={safeName || "Product"}
                // Logo fallback must never be cropped (wordmark logos die in
                // object-cover): contain it on white instead.
                className={safeImg === siteLogo ? "h-14 w-14 shrink-0 rounded-xl object-contain bg-white p-1.5 border border-black/10" : "h-14 w-14 shrink-0 rounded-xl object-cover bg-black/5"}
              />
              <div className="min-w-0">
                {/* TITLE-1: the name wraps to two lines, as the cart panel's does. */}
                <div className="text-sm font-semibold line-clamp-2">{safeName}</div>
                <div className="mt-0.5 text-xs text-black/60">{addedCardLine(quantity, rawPrice, safeUnit)}</div>
              </div>
            </div>
          )}

          <div className="mt-4 grid grid-cols-2 gap-3 md:gap-2">
            <button
              type="button"
              onClick={handleOpenCart}
              aria-disabled={disableButtons || undefined}
              className="h-11 rounded-xl cursor-pointer border border-black/50 bg-white text-sm font-semibold shadow-sm transition aria-disabled:opacity-60"
            >
              {viewCartLabel(cartCount)}
            </button>
            <button
              type="button"
              onClick={onCheckout}
              aria-disabled={disableButtons || undefined}
              aria-describedby={checkoutFailed ? failedLineId : undefined}
              className="h-11 rounded-xl text-sm font-semibold shadow-sm transition aria-disabled:opacity-60 inline-flex items-center justify-center gap-2"
              style={{ background: primary, color: labelInkOnFill(siteData?.primary ?? "#365b99") }}
            >
              {loadingCheckout ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Checkout&hellip;
                </>
              ) : (
                "Checkout"
              )}
            </button>
          </div>

          {checkoutFailed ? (
            <p id={failedLineId} role="alert" className="mt-3 text-sm font-medium text-[#b42318]">
              {ADDED_CARD_CHECKOUT_FAILED}
            </p>
          ) : null}

          <div className="mt-2 text-xs text-black/60 md:hidden">{ADDED_CARD_HINT}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
