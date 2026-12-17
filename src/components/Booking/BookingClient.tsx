"use client";

import { useCallback, useRef, useState, type ComponentProps } from "react";
import {
  BookingRequestForm,
  BookingSlotPicker,
  type BookingChoice,
  type BookingCreateResult,
  type BookingCreateValues,
  type BookingDay,
  type BookingQuery,
  type BookingRequestValues,
  type BookingSlot,
  type BookingSubmitResult,
  type SiteAvailability,
} from "@hillbombcreations/site-renderer";
import { recordSiteGoal } from "@/lib/siteGoals";
import { readCreateRefusal, readRequestAnswer, readSlotsAnswer } from "@/lib/booking/bookingClient";
import { sitePath } from "@/lib/sitePath";

/**
 * The `/book` forms (owner ideas 2026-10-29, plan 3.4, T2). The renderer draws
 * them and owns every word; this wires them to the site's own booking routes
 * (`/api/booking/*`, lib/booking/bookingProxy.ts) and records the booking
 * result for the owner's visit report (lib/siteGoals.ts).
 *
 * Online mode drops to the request form when VR_Client_API says the shop
 * takes requests, not bookings (`ONLINE_BOOKING_OFF` with `reason: request`,
 * D26), so a customer is never left with a form that cannot be sent.
 *
 * Release E: `hideNote` (F932, the request form only) and the new-client
 * status `availability` with `availabilitySite` (TPL-F52, both forms), from
 * `bookFormExtras`.
 *
 * TPL-8 (release E walk, the B6 note): Client's rate limit (`RATE_LIMITED`)
 * reaches both forms as the engine's rate-limited result, and a failed
 * open-times read, rate limited or not, is the picker's `failed` read state,
 * never an empty list drawn as "No open times this day"
 * (lib/booking/bookingClient.ts reads every answer).
 */
type AvailabilitySite = ComponentProps<typeof BookingRequestForm>["availabilitySite"];

export default function BookingClient({
  mode: initialMode,
  shopName,
  shopPhone,
  timeZone,
  services,
  staff,
  days,
  initialServiceId,
  hideNote,
  availability,
  availabilitySite,
}: {
  mode: "request" | "online";
  shopName: string;
  shopPhone?: string;
  timeZone?: string;
  services: BookingChoice[];
  staff: BookingChoice[];
  days: BookingDay[];
  initialServiceId?: string;
  hideNote: boolean;
  availability: SiteAvailability | null;
  availabilitySite: AvailabilitySite;
}) {
  const [mode, setMode] = useState(initialMode);
  const [slots, setSlots] = useState<BookingSlot[] | null>(null);
  const [slotsRead, setSlotsRead] = useState<"ok" | "failed">("ok");
  const latest = useRef(0);

  const onRequest = useCallback(async (values: BookingRequestValues): Promise<BookingSubmitResult> => {
    try {
      const res = await fetch(sitePath("/api/booking/request"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const answer = readRequestAnswer(res.status, await res.json().catch(() => null));
      if (answer.ok) recordSiteGoal("booking");
      return answer;
    } catch {
      return { ok: false };
    }
  }, []);

  const onQueryChange = useCallback(async (query: BookingQuery) => {
    const ticket = ++latest.current;
    setSlots(null);
    setSlotsRead("ok");
    const params = new URLSearchParams({ serviceItemId: query.serviceId, from: query.day });
    if (query.staffId) params.set("staffId", query.staffId);
    try {
      const res = await fetch(sitePath(`/api/booking/slots?${params}`), { cache: "no-store" });
      const answer = readSlotsAnswer(res.status, await res.json().catch(() => null), query.day);
      if (ticket !== latest.current) return; // a newer choice is already loading
      if (answer.kind === "request") {
        setMode("request");
        return;
      }
      setSlots(answer.slots);
      setSlotsRead(answer.read);
    } catch {
      if (ticket === latest.current) {
        setSlots([]);
        setSlotsRead("failed");
      }
    }
  }, []);

  const onBook = useCallback(async (values: BookingCreateValues): Promise<BookingCreateResult> => {
    try {
      const res = await fetch(sitePath("/api/booking/create"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceItemId: values.serviceId,
          staffId: values.staffId,
          start: values.start,
          name: values.name,
          phone: values.phone,
          email: values.email,
          website: values.website,
        }),
      });
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (res.ok && body?.ok === true && typeof body.start === "string") {
        recordSiteGoal("booking");
        return {
          ok: true,
          serviceName: typeof body.serviceName === "string" && body.serviceName ? body.serviceName : services.find((s) => s.id === values.serviceId)?.name ?? "",
          ...(typeof body.staffName === "string" ? { staffName: body.staffName } : {}),
          start: body.start,
          email: typeof body.email === "string" ? body.email : values.email,
        };
      }
      return readCreateRefusal(res.status, body);
    } catch {
      return { ok: false, reason: "error" };
    }
  }, [services]);

  if (mode === "online") {
    return (
      <BookingSlotPicker
        shopName={shopName}
        shopPhone={shopPhone}
        timeZone={timeZone}
        services={services}
        staff={staff}
        days={days}
        slots={slots}
        slotsRead={slotsRead}
        initialServiceId={initialServiceId}
        onQueryChange={onQueryChange}
        onBook={onBook}
        availability={availability}
        availabilitySite={availabilitySite}
      />
    );
  }
  return (
    <BookingRequestForm
      shopName={shopName}
      shopPhone={shopPhone}
      services={services}
      staff={staff}
      days={days}
      initialServiceId={initialServiceId}
      onSubmit={onRequest}
      hideNote={hideNote}
      availability={availability}
      availabilitySite={availabilitySite}
    />
  );
}
