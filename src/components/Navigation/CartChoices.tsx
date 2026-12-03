"use client";

import { useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { CategoryBar, pickupWindows, slotWhenLabel, type CategoryBarLookSpec, type PickupDay } from "@hillbombcreations/site-renderer";
import {
  cartDayLabel,
  CHOOSE_DELIVERY_DAY,
  CHOOSE_SHIPPING,
  FREE_SHIPPING,
  pickupOnlyLine,
  shipRateAmount,
  cleanZip,
  DELIVERY_DAY_NOTE,
  deliveryDaySection,
  deliveryAnswerLine,
  FULFILMENT_LABELS,
  NO_PICKUP_TIMES,
  NOTE_MAX,
  pickupDaysOffered,
  shopTimeZoneNote,
  type CartSettings,
  type DeliveryQuote,
  type FulfilmentKind,
  type shippingSection,
} from "@/lib/cart/cartSettings";

/**
 * T1 and T2 (site engine 1.103.4, CHIPS-15-E; approved frame M4): the cart's
 * day buttons on the engine's bar, so a row of days never scrolls sideways.
 * A day is drawn as before (12 px semibold, 10 px each side, a 1 px rule,
 * 36 px tall, 6 px apart); More is drawn as one more day; the phone control
 * is the ZIP box's white box (M4's `.cd-control`), whose white ground and
 * 12 px inline padding win over the bar's own transparent 16 px only as
 * important classes. One constant, so the bar's measure keeps its identity.
 */
const CART_DAY_SPEC: CategoryBarLookSpec = {
  metrics: { font: 12, tracking: 0, glyph: 0.62, uppercase: false, inline: 11, gap: 6 },
  renderOption: (o) => ({
    className: "h-9 shrink-0 cursor-pointer whitespace-nowrap rounded-lg border px-2.5 text-xs font-semibold disabled:opacity-60",
    style: o.chosen ? { borderColor: "var(--primary,#365b99)" } : { borderColor: "rgba(0,0,0,0.1)" },
    content: o.label,
  }),
  moreClassName: "h-9 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg border border-black/10 px-2.5 text-xs font-semibold disabled:opacity-60",
  controlClassName: "cursor-pointer rounded-xl border border-black/10 bg-white! px-3! text-sm disabled:pointer-events-none disabled:opacity-60",
  clipRoom: [8, 6, 8],
  ringRoom: { row: 6, more: 6 },
};

/**
 * The shopper's choices in the cart (owner ideas 2026-10-29, plan 3.9, 3.10;
 * T13, T15): Pickup or Delivery, the delivery ZIP and the server's answer,
 * a pickup time, and a note. Controlled: CartDialog owns the values, because
 * checkout sends them. Every rule here is shown, never trusted: VR_Client_API
 * re-checks each at checkout.
 */
export default function CartChoices({
  settings,
  choices,
  kind,
  onKind,
  shipping,
  shipRateId,
  onShipRateId,
  radiusMiles,
  zip,
  onZip,
  onCheckZip,
  checkingZip,
  delivery,
  deliveryOn,
  onDeliveryOn,
  hours,
  timeZone,
  pickupAt,
  onPickupAt,
  noPickupTimes,
  note,
  onNote,
  disabled,
}: {
  settings: CartSettings;
  choices: FulfilmentKind[];
  kind: FulfilmentKind | null;
  onKind: (kind: FulfilmentKind) => void;
  /** F59: the shipping rates to pick from, "Free shipping", or nothing (`shippingSection`). */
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
  hours: unknown;
  timeZone?: string;
  pickupAt: string | null;
  onPickupAt: (iso: string | null) => void;
  /** Pickup with pickup times on, and no time offered at all. */
  noPickupTimes: boolean;
  note: string;
  onNote: (note: string) => void;
  disabled: boolean;
}) {
  // Pickup times from the renderer's one rule (the server checks the same
  // one), recomputed when the cart opens, and only the days with a time left
  // (F429 part 2). No time at all means no picker.
  const days: PickupDay[] = useMemo(
    () =>
      settings.pickup.on
        ? pickupDaysOffered(
            pickupWindows({ hours, timeZone, now: new Date(), noticeMinutes: settings.pickup.noticeMinutes, daysAhead: settings.pickup.daysAhead }),
          )
        : [],
    [settings.pickup.on, settings.pickup.noticeMinutes, settings.pickup.daysAhead, hours, timeZone],
  );
  const showPickupTimes = kind === "pickup" && days.length > 0;
  const [day, setDay] = useState<string | null>(null);
  const activeDay = days.find((d) => d.date === day) ?? days[0] ?? null;
  // The cart renders only with items, which load from the browser after
  // hydration, so reading the browser's zone here never differs from a server render.
  const zoneNote = useMemo(() => shopTimeZoneNote(timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone), [timeZone]);
  // F58: the day note, the days to pick, or nothing until the ZIP is checked.
  const daySection = deliveryDaySection(settings, delivery);
  // F81 N-A2: one way, Pickup: no radio to read, so say it.
  const pickupOnly = pickupOnlyLine(choices);

  return (
    <div className="mb-3 space-y-3">
      {choices.length > 1 ? (
        <div
          role="radiogroup"
          aria-label="How you get your order"
          className="grid gap-2"
          style={{ gridTemplateColumns: `repeat(${choices.length}, minmax(0, 1fr))` }}
        >
          {choices.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={kind === option}
              disabled={disabled}
              onClick={() => onKind(option)}
              className="h-10 cursor-pointer rounded-xl border text-sm font-semibold disabled:opacity-60"
              style={kind === option ? { borderColor: "var(--primary,#365b99)", color: "var(--primary,#365b99)" } : { borderColor: "rgba(0,0,0,0.1)" }}
            >
              {FULFILMENT_LABELS[option]}
            </button>
          ))}
        </div>
      ) : null}

      {pickupOnly ? (
        <div className="text-xs font-medium" role="status">
          {pickupOnly}
        </div>
      ) : null}

      {shipping.show === "free" ? (
        <div className="text-xs font-medium" role="status">
          {FREE_SHIPPING}
        </div>
      ) : null}

      {shipping.show === "rates" ? (
        <div>
          <div className="mb-1.5 text-xs font-semibold text-black/55">{CHOOSE_SHIPPING}</div>
          <div role="radiogroup" aria-label={CHOOSE_SHIPPING} className="grid gap-1.5">
            {shipping.rates.map((rate) => (
              <button
                key={rate.id}
                type="button"
                role="radio"
                aria-checked={shipRateId === rate.id}
                disabled={disabled}
                onClick={() => onShipRateId(rate.id)}
                className="flex min-h-10 cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-1.5 text-left text-sm disabled:opacity-60"
                style={shipRateId === rate.id ? { borderColor: "var(--primary,#365b99)" } : { borderColor: "rgba(0,0,0,0.1)" }}
              >
                <span className="min-w-0">
                  <span className="block font-semibold">{rate.name}</span>
                  {rate.estimate ? <span className="block text-xs text-black/60">{rate.estimate}</span> : null}
                </span>
                <span className="shrink-0 font-semibold">{shipRateAmount(rate)}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {kind === "delivery" ? (
        <div>
          {radiusMiles ? (
            <div className="mb-1.5 text-xs text-black/60">We deliver within {radiusMiles} miles.</div>
          ) : null}
          <div className="flex items-center gap-2">
            <input
              type="text"
              inputMode="numeric"
              autoComplete="postal-code"
              maxLength={5}
              value={zip}
              onChange={(e) => onZip(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  onCheckZip();
                }
              }}
              disabled={disabled || checkingZip}
              placeholder="Your ZIP"
              aria-label="Your ZIP"
              className="h-10 flex-1 rounded-xl border border-black/10 bg-white px-3 text-base md:text-sm outline-none focus:border-black/25 disabled:opacity-60"
            />
            <button
              type="button"
              onClick={onCheckZip}
              disabled={disabled || checkingZip || !cleanZip(zip)}
              className="h-10 px-4 cursor-pointer rounded-xl border border-black/10 bg-white text-sm font-semibold hover:bg-black/5 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Check your ZIP
            </button>
          </div>
          {delivery ? (
            <div className="mt-1.5 text-xs font-medium" role="status">
              {deliveryAnswerLine(delivery, choices.includes("pickup"))}
            </div>
          ) : null}
          {daySection.show === "note" ? <div className="mt-1.5 text-xs text-black/60">{DELIVERY_DAY_NOTE}</div> : null}
          {daySection.show === "days" ? (
            <div className="mt-2">
              {/* T1 (OQ-13 (a)): the heading is the bar's label, hidden from
                  sight (still read) while the phone control already says
                  "Delivery day". Escape in its sheet or list closes only that
                  (the bar's own listener), never the cart (B7). */}
              <CategoryBar
                look="chip"
                lookSpec={CART_DAY_SPEC}
                semantics="radio"
                values={daySection.dates}
                labelFor={cartDayLabel}
                activeValue={deliveryOn ?? ""}
                onSelect={onDeliveryOn}
                all={null}
                groupLabel={CHOOSE_DELIVERY_DAY}
                noun={{ one: "delivery day", many: "days" }}
                sheetTitle="Delivery day"
                labelAbove={{ text: CHOOSE_DELIVERY_DAY, className: "mb-1.5 text-xs font-semibold text-black/55" }}
                loading={disabled}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {noPickupTimes ? (
        <div className="text-xs font-medium" role="status">
          {NO_PICKUP_TIMES}
        </div>
      ) : null}

      {showPickupTimes ? (
        <div>
          <div className="mb-1.5 text-xs font-semibold text-black/55">Pickup time</div>
          {/* T2: "Pickup time" stays in sight (it covers the day and the
              time), so the bar draws no label of its own. */}
          <CategoryBar
            look="chip"
            lookSpec={CART_DAY_SPEC}
            semantics="pressed"
            values={days.map((d) => d.date)}
            labelFor={cartDayLabel}
            activeValue={activeDay?.date ?? ""}
            onSelect={(date) => {
              setDay(date);
              onPickupAt(null);
            }}
            all={null}
            groupLabel="Pickup day"
            noun={{ one: "pickup day", many: "days" }}
            sheetTitle="Pickup day"
            loading={disabled}
          />
          {/* F428: the native list stays (the phone's own picker suits up to
              about 48 times); only the closed box is drawn, to match the ZIP
              box. The muted colour is set on the select and options inherit it,
              so each option sets the cart's text colour back for the open list.
              F429 part 2: every day offered has a time, so there is no empty
              day to explain. */}
          <div className="relative mt-1.5">
            <select
              aria-label="Pickup time"
              value={pickupAt ?? ""}
              disabled={disabled}
              onChange={(e) => onPickupAt(e.target.value || null)}
              className={`peer h-10 w-full cursor-pointer appearance-none rounded-xl border border-black/10 bg-white pl-3 pr-9 text-base md:text-sm outline-none focus:border-black/25 disabled:cursor-not-allowed disabled:opacity-60 ${pickupAt ? "" : "text-black/50"}`}
            >
              <option value="" className="text-[var(--text-primary,#0b1220)]">Pick a time</option>
              {(activeDay?.times ?? []).map((t) => (
                <option key={t.start} value={t.start} className="text-[var(--text-primary,#0b1220)]">
                  {t.label}
                </option>
              ))}
            </select>
            <ChevronDown
              aria-hidden="true"
              className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-black/50 peer-disabled:opacity-60"
            />
          </div>
          {pickupAt ? <div className="mt-1.5 text-xs font-semibold">Pickup {slotWhenLabel(pickupAt, timeZone)}</div> : null}
          {zoneNote ? <div className="mt-1.5 text-xs text-black/60">{zoneNote}</div> : null}
        </div>
      ) : null}

      {settings.note.on ? (
        <div>
          <label className="mb-1.5 block text-xs font-semibold text-black/55" htmlFor="vr-cart-note">
            {settings.note.label}
          </label>
          <textarea
            id="vr-cart-note"
            value={note}
            maxLength={NOTE_MAX}
            rows={2}
            disabled={disabled}
            onChange={(e) => onNote(e.target.value.slice(0, NOTE_MAX))}
            className="w-full rounded-xl border border-black/10 bg-white px-3 py-2 text-base md:text-sm outline-none focus:border-black/25 disabled:opacity-60"
          />
          <div className="text-right text-[11px] text-black/50">
            {note.length}/{NOTE_MAX}
          </div>
        </div>
      ) : null}
    </div>
  );
}
