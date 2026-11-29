"use client";

import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, X, Loader2 } from "lucide-react";
import { useCartContext } from "@/contexts/CartContext";
import { useSiteData } from "@/contexts/SiteDataContext";
import { getSafeFieldValue, resolveVariantableString } from "@/lib/utils/variantUtils";
import { ADDED_CARD_HEADING, ADDED_CARD_HINT, addedCardLine, CheckoutShopRuleError, fetchCartQuote, handleCheckout, viewCartLabel } from "@/lib/utils/cartUtils";
import { quoteAsksQuestion } from "@/lib/cart/cartAsks";
import type { FloatingCartDialogProps } from "@/types/Cart";
import { shipsOrders } from "@/lib/shipping";
import { deliveryConfigOf } from "@hillbombcreations/site-renderer";
import { cartNeedsChoices, readCartSettings } from "@/lib/cart/cartSettings";

export default function FloatingCartDialog({
  open,
  onClose,
  product,
  quantity,
  cartCount,
  variant,
}: FloatingCartDialogProps) {
  const siteData = useSiteData();
  const { cart, setOpenCartMenu } = useCartContext();

  const primary = siteData?.primary ?? "var(--primary,#365b99)";
  const siteLogo = siteData?.logo?.currentFile?.source || "/logo.png";
  const businessInfo = siteData?.businessInfo;

  const [loadingCheckout, setLoadingCheckout] = useState(false);
  const [disableButtons, setDisableButtons] = useState(false);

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

  const handleOpenCart = () => {
    onClose();
    setOpenCartMenu(true);
  };

  const onCheckout = async () => {
    // Owner ideas T13/T15: with a note, a pickup time, a minimum or a choice
    // of pickup and delivery, the shopper decides in the cart, so this quick
    // card opens it instead of skipping straight past those choices.
    // Release C (SQP-T3, FP1.4): the same for the newsletter box (either
    // provider) and, on a Square shop, a product question in the bag, which
    // only the cart can ask; the bag's quote says whether one has a question.
    const settings = readCartSettings(siteData?.cart);
    const ways = { deliveryOn: deliveryConfigOf(siteData?.pageConfigs)?.enabled === true, ships: shipsOrders(siteData?.businessInfo) };
    if (cartNeedsChoices(settings, ways)) {
      handleOpenCart();
      return;
    }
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
    } catch (error) {
      setLoadingCheckout(false);
      setDisableButtons(false);
      // Release C (SQP-T3): a question the bag's quote did not know of yet.
      // The cart opens with its box, never a dead end.
      if (error instanceof CheckoutShopRuleError && error.code === "QUESTION_REQUIRED") {
        handleOpenCart();
        return;
      }
      console.error("Checkout error:", error);
    }
  };

  useEffect(() => {
    if (!open || loadingCheckout) return;
    const t = setTimeout(() => onClose(), 10000);
    return () => clearTimeout(t);
  }, [open, onClose, loadingCheckout]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[80] pointer-events-none">
      {/* Desktop: top-right floating card */}
      <div className="hidden md:block pointer-events-auto absolute top-4 right-4 w-[360px]">
        <div className="rounded-2xl border bg-white/90 backdrop-blur shadow-lg overflow-hidden border-black/10">
          <div className="p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-5 w-5 text-green-500" />
                <div className="text-sm font-semibold">{ADDED_CARD_HEADING}</div>
              </div>
              <button
                type="button"
                onClick={onClose}
                disabled={loadingCheckout}
                className="h-8 w-8 cursor-pointer rounded-full grid place-items-center hover:bg-black/5 transition disabled:opacity-60"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {product && (
              <div className="mt-3 flex items-center gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={safeImg}
                  alt={safeName || "Product"}
                  // Logo fallback must never be cropped (wordmark logos die in
                  // object-cover) — contain it on white instead.
                  className={safeImg === siteLogo ? "h-14 w-14 rounded-xl object-contain bg-white p-1.5 border border-black/10" : "h-14 w-14 rounded-xl object-cover bg-black/5"}
                />
                <div className="min-w-0">
                  <div className="text-sm font-semibold line-clamp-1">
                    {safeName}
                  </div>
                  <div className="mt-0.5 text-xs text-black/60">
                    {addedCardLine(quantity, rawPrice, safeUnit)}
                  </div>
                </div>
              </div>
            )}

            <div className="mt-4 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleOpenCart}
                disabled={disableButtons}
                className="h-10 rounded-xl cursor-pointer border border-black/10 bg-white text-sm font-semibold shadow-sm transition disabled:opacity-60"
              >
                {viewCartLabel(cartCount)}
              </button>
              <button
                type="button"
                onClick={onCheckout}
                disabled={disableButtons}
                className="h-10 rounded-xl text-sm font-semibold shadow-sm transition disabled:opacity-60 inline-flex items-center justify-center gap-2"
                style={{ background: primary, color: "white" }}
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
          </div>
        </div>
      </div>

      {/* Mobile: bottom sheet */}
      <div className="md:hidden pointer-events-auto absolute inset-x-0 bottom-0">
        <div
          className="bg-black/40 h-[100dvh] w-full pointer-events-auto"
          onClick={onClose}
        />
        <div className="absolute inset-x-0 bottom-0 rounded-t-3xl bg-white p-4 shadow-2xl">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-green-500" />
              <div className="text-sm font-semibold">{ADDED_CARD_HEADING}</div>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={loadingCheckout}
              className="h-9 w-9 rounded-full grid place-items-center hover:bg-black/5 transition disabled:opacity-60"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {product && (
            <div className="mt-3 flex items-center gap-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={safeImg}
                alt={safeName || "Product"}
                className={safeImg === siteLogo ? "h-14 w-14 rounded-xl object-contain bg-white p-1.5 border border-black/10" : "h-14 w-14 rounded-xl object-cover bg-black/5"}
              />
              <div className="min-w-0">
                <div className="text-sm font-semibold line-clamp-1">
                  {safeName}
                </div>
                <div className="mt-0.5 text-xs text-black/60">
                  {addedCardLine(quantity, rawPrice)}
                </div>
              </div>
            </div>
          )}

          <div className="mt-4 grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={handleOpenCart}
              disabled={disableButtons}
              className="h-11 rounded-xl cursor-pointer border border-black/10 bg-white text-sm font-semibold shadow-sm transition disabled:opacity-60"
            >
              {viewCartLabel(cartCount)}
            </button>
            <button
              type="button"
              onClick={onCheckout}
              disabled={disableButtons}
              className="h-11 rounded-xl text-sm font-semibold shadow-sm transition disabled:opacity-60 inline-flex items-center justify-center gap-2"
              style={{ background: primary, color: "white" }}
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

          <div className="mt-2 text-[11px] text-black/50">
            {ADDED_CARD_HINT}
          </div>
        </div>
      </div>
    </div>
  );
}
