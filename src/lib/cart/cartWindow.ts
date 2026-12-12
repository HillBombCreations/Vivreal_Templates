/**
 * TPL-F418 (release E, `design-R-F418.md` option B, section 6): the live cart's mapper into the
 * engine's one cart window. The engine draws every part (P2 to P16) from props and owns the shell's
 * keyboard behaviour (P1); Templates keeps every hook and library that decides what the parts say
 * (`useCartContext`, `useCartQuote`, `cartQuote`, `cartStock`, `seasonOut`, `promoCodeRestore`,
 * `couponPreview`, `checkoutRequest`) and turns their outputs into the engine's props here. Studio's
 * preview passes the same props (POR-F418), so the live cart and the preview draw one window.
 *
 * Pure (no React, no `next/*`, no runtime value from the engine's barrel, which loads `next/link`):
 * `CartDialog.tsx` holds the state and the handlers and calls
 * `cartWindowProps` once per render, and `cartWindow.test.ts` calls the same functions and renders the
 * engine's own window with what they return. A part the mapper drops is a part the shopper loses, so
 * each part is passed exactly when the old drawing drew it.
 */
import type {
  CartChoicesProps,
  CartDialogLine,
  CartDialogProps as EngineCartDialogProps,
  CartDialogQuestion,
  CartDialogRefused,
  CartShippingSection,
  PickupDay,
} from "@hillbombcreations/site-renderer";
import type { Cart } from "@/types/Cart";
import { linePrice, type CartQuote } from "../cartQuote.ts";
import { atLineCap } from "../cartStock.ts";
import { seasonLineWords, type SeasonOut } from "../seasonOut.ts";
import { ANSWER_MAX, type CartQuestion } from "./cartAsks.ts";
import {
  cartDayLabel,
  cleanZip,
  deliveryAnswerLine,
  deliveryDaySection,
  NOTE_MAX,
  pickupOnlyLine,
  shipRateAmount,
  type CartSettings,
  type DeliveryQuote,
  type FulfilmentKind,
  type shippingSection,
} from "./cartSettings.ts";

/** A cart line as the dialog holds it: the cart key as `id`, with the stored line. */
export type CartWindowItem = Cart[string] & { id: string };

/** P4: each line with the price the quote gives it (or its list price), its sale, its cap and its shipping words. */
export function cartWindowLines(
  items: readonly CartWindowItem[],
  quote: CartQuote | null,
  cart: Cart,
  shippingNote: string | null,
): CartDialogLine[] {
  return items.map((item) => {
    const price = linePrice(item, quote);
    return {
      id: item.id,
      name: item.name ?? "",
      ...(item.imageUrl ? { imageUrl: item.imageUrl } : {}),
      priceEach: price.unit,
      quantity: item.quantity || 0,
      priceWas: price.was,
      ...(price.saleName ? { saleName: price.saleName } : {}),
      atCap: atLineCap(cart, item.id),
      // Always a string or null, never absent: absent would draw the engine's own default words.
      shippingNote,
    };
  });
}

/** P5: Square's questions, each box taking at most the answer checkout keeps. */
export function cartWindowQuestions(questions: readonly CartQuestion[]): CartDialogQuestion[] {
  return questions.map((q) => ({ productId: q.productId, question: q.question, required: q.required, maxLength: ANSWER_MAX }));
}

/** The box the cursor can be put in (an `<input>` in the page). */
export interface AnswerBox {
  focus(): void;
  scrollIntoView(options: { block: "center" }): void;
}

/**
 * P5's focus handle, Templates' side: puts the cursor in a question's box and scrolls it into view.
 * False when the box is not drawn (yet), so the caller keeps it pending until a re-quote draws it.
 * `boxes` is the map the engine's `onQuestionBox` fills as each box mounts.
 */
export function focusAnswerBoxIn(boxes: Readonly<Record<string, AnswerBox | null>>, productId: string): boolean {
  const box = boxes[productId];
  if (!box) return false;
  box.focus();
  box.scrollIntoView({ block: "center" });
  return true;
}

export interface CartChoicesInput {
  settings: CartSettings;
  choices: FulfilmentKind[];
  kind: FulfilmentKind | null;
  onKind: (kind: FulfilmentKind) => void;
  shipping: ReturnType<typeof shippingSection>;
  shipRateId: string | null;
  onShipRateId: (id: string) => void;
  radiusMiles: number | null;
  zip: string;
  onZip: (zip: string) => void;
  onCheckZip: () => void;
  checkingZip: boolean;
  delivery: DeliveryQuote | null;
  /** F58: the delivery day the shopper picked, when the shop lets them. */
  deliveryOn: string | null;
  onDeliveryOn: (day: string) => void;
  /** The days with a pickup time left (`pickupDaysOffered` over the renderer's `pickupWindows`); empty when pickup is off. */
  pickupDays: PickupDay[];
  pickupAt: string | null;
  onPickupAt: (iso: string | null) => void;
  timeZone?: string;
  /** The shop's zone named, when the shopper's device is in another (`shopTimeZoneNote`). */
  zoneNote: string | null;
  /** Pickup with pickup times on, and no time offered at all. */
  noPickupTimes: boolean;
  note: string;
  onNote: (note: string) => void;
  disabled: boolean;
}

function shippingFor(section: ReturnType<typeof shippingSection>): CartShippingSection {
  if (section.show !== "rates") return section;
  return {
    show: "rates",
    rates: section.rates.map((rate) => ({
      id: rate.id,
      name: rate.name,
      ...(rate.estimate ? { estimate: rate.estimate } : {}),
      amountLabel: shipRateAmount(rate),
    })),
  };
}

/** P6: the shopper's choices (the way, the rates, the ZIP and its answer, the day, the pickup time, the note). */
export function cartWindowChoices(input: CartChoicesInput): CartChoicesProps {
  // F58: the day note, the days to pick, or nothing until the ZIP is checked.
  const daySection = deliveryDaySection(input.settings, input.delivery);
  return {
    kinds: input.choices,
    kind: input.kind,
    onKind: input.onKind,
    // F81 N-A2: one way, Pickup: no radio to read, so say it.
    pickupOnlyLine: pickupOnlyLine(input.choices),
    shipping: shippingFor(input.shipping),
    shipRateId: input.shipRateId,
    onShipRateId: input.onShipRateId,
    radiusMiles: input.radiusMiles,
    zip: input.zip,
    onZip: input.onZip,
    onCheckZip: input.onCheckZip,
    checkingZip: input.checkingZip,
    zipReady: cleanZip(input.zip) !== null,
    deliveryAnswer: input.delivery ? deliveryAnswerLine(input.delivery, input.choices.includes("pickup")) : null,
    deliveryDay:
      daySection.show === "days"
        ? { show: "days", dates: daySection.dates, labelFor: cartDayLabel, chosen: input.deliveryOn, onChoose: input.onDeliveryOn }
        : daySection,
    noPickupTimes: input.noPickupTimes,
    pickupDays: input.pickupDays,
    dayLabelFor: cartDayLabel,
    pickupAt: input.pickupAt,
    onPickupAt: input.onPickupAt,
    timeZone: input.timeZone,
    zoneNote: input.zoneNote,
    ...(input.settings.note.on
      ? { note: { label: input.settings.note.label, value: input.note, max: NOTE_MAX, onNote: input.onNote } }
      : {}),
    disabled: input.disabled,
  };
}

/** The lines checkout refused (`refusedBlock`), with the words each season line says. */
export interface RefusedLines {
  headline: string;
  lines: Array<{ name: string; season?: SeasonOut }>;
  showRemove: boolean;
}

/**
 * P9: the headline, each season line on its own line (F749), the other names, and the one Remove when
 * any line is refused. `seasonLabel` is the engine's `seasonOutLabel` on the shop's today.
 */
export function cartWindowRefused(
  refused: RefusedLines | null,
  seasonLabel: (season: SeasonOut) => string | undefined,
  onRemove: () => void,
): CartDialogRefused | null {
  if (!refused) return null;
  return {
    headline: refused.headline,
    lines: refused.lines.map((line) =>
      line.season ? { name: line.name, seasonLine: seasonLineWords(line.name, line.season, seasonLabel(line.season)) } : { name: line.name },
    ),
    ...(refused.showRemove ? { onRemove } : {}),
  };
}

/** Everything the dialog decided this render. */
export interface CartWindowState {
  open: boolean;
  /** Checkout is starting. */
  loading: boolean;
  settings: CartSettings;
  logoUrl: string;
  siteName?: string;
  favicon?: string;
  lines: CartDialogLine[];
  questions: CartDialogQuestion[];
  answers: Record<string, string>;
  /** The question Checkout was held for. */
  answerNeeded: string | null;
  /** `showsPromoBox`: the switch and the plan. */
  showsPromo: boolean;
  appliedCode: string | null;
  discount: number;
  codeError: string | null;
  applyingCode: boolean;
  choices: CartChoicesProps;
  ruleNotice: string | null;
  deliveryLine: string | null;
  noWayToGetOrder: boolean;
  stockNotice: string | null;
  refused: CartDialogRefused | null;
  saleEnded: boolean;
  subtotal: number;
  total: number;
  /** CART-TAX-FLAG: the shop's checkout adds sales tax (`siteData.salesTax === true`); the engine owns the words. */
  salesTax: boolean;
  totalLeavesOut: string | null;
  shippingLine: string | null;
  belowMinimum: string | null;
  /** The join box's business name, or null when the box does not show (`showsJoinBox`). */
  joinBusinessName: string | null;
  joinTicked: boolean;
  checkoutError: string | null;
  /** A choice the shop needs is missing (`choiceBlock`). */
  choiceMissing: boolean;
}

/**
 * The handlers the mapper wires. Checkout and P5's focus handle are not among them: both touch the
 * dialog's refs (the cursor goes into a held box), so the dialog passes them to the window itself.
 */
export interface CartWindowHandlers {
  onClose: () => void;
  onSetQty: (id: string, nextQty: number) => void;
  onApplyCode: (code: string) => Promise<void>;
  onRemoveCode: () => void;
  onAnswer: (productId: string, value: string) => void;
  onJoin: (ticked: boolean) => void;
}

/** The window's props the mapper decides: all of them but Checkout and the focus handle (`CartWindowHandlers`). */
export type CartWindowProps = Omit<EngineCartDialogProps, "onCheckout" | "onQuestionBox">;

/** The engine window's props for this render: every part the live cart draws, in the live site's frame. */
export function cartWindowProps(state: CartWindowState, on: CartWindowHandlers): CartWindowProps {
  // A code shows as applied, with its discount line and Total, only while it takes something off (RW3-4).
  const hasDiscount = state.appliedCode !== null && state.discount > 0;
  return {
    open: state.open,
    onClose: on.onClose,
    loading: state.loading,
    frame: "site",
    title: state.settings.title,
    logoUrl: state.logoUrl,
    siteName: state.siteName,
    fallbackLogoUrl: state.favicon,
    emptyText: state.settings.emptyText,
    lines: state.lines,
    onSetQty: on.onSetQty,
    questions: state.questions,
    answers: state.answers,
    onAnswer: on.onAnswer,
    neededProductId: state.answerNeeded,
    choices: state.choices,
    // F426 D4: the promo box only when the owner's switch AND the plan allow it.
    ...(state.showsPromo ? { onApplyCode: on.onApplyCode, onRemoveCode: on.onRemoveCode } : {}),
    ...(state.appliedCode !== null ? { appliedCode: state.appliedCode } : {}),
    ...(hasDiscount ? { discount: state.discount } : {}),
    ...(state.codeError !== null ? { codeError: state.codeError } : {}),
    applying: state.applyingCode,
    stockNotice: state.stockNotice,
    ruleNotice: state.ruleNotice,
    refused: state.refused,
    saleEnded: state.saleEnded,
    subtotal: state.subtotal,
    total: state.total,
    salesTax: state.salesTax,
    totalNote: state.totalLeavesOut,
    deliveryLine: state.deliveryLine,
    shippingLine: state.shippingLine,
    belowMinimum: state.belowMinimum,
    noWayToGetOrder: state.noWayToGetOrder,
    join: state.joinBusinessName ? { businessName: state.joinBusinessName, ticked: state.joinTicked, onToggle: on.onJoin } : null,
    checkoutError: state.checkoutError,
    checkoutDisabled: state.choiceMissing,
    checkoutLabel: state.settings.checkoutLabel,
  };
}
