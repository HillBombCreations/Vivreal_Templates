/**
 * Browser-side reading of the booking routes' answers (owner ideas T2, T4).
 * Pure, so `node --test` reads them the way the forms do.
 */
import type { BookingCreateResult, BookingSlot, BookingSubmitResult } from '@hillbombcreations/site-renderer';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * TPL-8 (release E walk, the B6 note): Client's per-visitor limit, as the booking proxy passes it
 * (`RATE_LIMITED` on a 429, bookingProxy.ts). Only that code: `BOOKING_LIMIT`, the shop's own daily
 * ceiling, is a different answer with no words of its own, so it stays the generic failure.
 */
export function isRateLimited(status: number, body: unknown): boolean {
  return status === 429 && isRecord(body) && body.errorCode === 'RATE_LIMITED';
}

/** A request answer, in the engine's request-form results (ENG-17's rate-limited case included). */
export function readRequestAnswer(status: number, body: unknown): BookingSubmitResult {
  if (status >= 200 && status < 300 && isRecord(body) && body.ok === true) return { ok: true, emailed: body.emailed === true };
  return isRateLimited(status, body) ? { ok: false, reason: 'rate-limited' } : { ok: false };
}

/** A refused online booking, in the engine's results: the time was taken, rate limited, or any other failure. */
export function readCreateRefusal(status: number, body: unknown): Extract<BookingCreateResult, { ok: false }> {
  if (status === 409 && isRecord(body) && body.errorCode === 'SLOT_TAKEN') {
    const next = Array.isArray(body.items) ? (body.items as BookingSlot[]) : []; // the proxy keeps only `{ start }` (mapUpstream)
    return { ok: false, reason: 'taken', next };
  }
  return isRateLimited(status, body) ? { ok: false, reason: 'rate-limited' } : { ok: false, reason: 'error' };
}

/**
 * An open-times answer for one day: the slots and whether the read worked, or the shop takes
 * requests only. A failed read, rate limited or not, is `failed` (VP-WF part 8 gives both the same
 * line), never an empty list the engine would draw as "No open times this day".
 */
export type SlotsAnswer = { kind: 'request' } | { kind: 'slots'; slots: BookingSlot[]; read: 'ok' | 'failed' };

export function readSlotsAnswer(status: number, body: unknown, day: string): SlotsAnswer {
  if (status === 409 && isRecord(body) && body.reason === 'request') return { kind: 'request' };
  if (status >= 200 && status < 300) return { kind: 'slots', slots: slotsForDay(body, day), read: 'ok' };
  return { kind: 'slots', slots: [], read: 'failed' };
}

/**
 * The open times of ONE day, from a slots answer covering up to seven days
 * (`{ timeZone, slots: [{ start, end }] }`). A time belongs to the day it
 * falls on in the SHOP's zone, never the visitor's, so a visitor in another
 * zone is offered exactly the times the shop opens.
 */
export function slotsForDay(body: unknown, day: string): BookingSlot[] {
  if (!isRecord(body) || !Array.isArray(body.slots)) return [];
  const zone = typeof body.timeZone === 'string' ? body.timeZone : 'UTC';
  let ymd: Intl.DateTimeFormat;
  try {
    ymd = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' });
  }
  return body.slots.flatMap((slot): BookingSlot[] => {
    if (!isRecord(slot) || typeof slot.start !== 'string') return [];
    const at = new Date(slot.start);
    if (Number.isNaN(at.getTime())) return [];
    return ymd.format(at) === day ? [{ start: slot.start }] : [];
  });
}

export type ManageLookup =
  | { kind: 'found'; booking: { serviceName: string; staffName?: string; start: string; cancelable: boolean } }
  | { kind: 'invalid' }
  | { kind: 'rate-limited' }
  | { kind: 'error' };

/** A lookup answer: the booking, an expired or used link, or a failure to read. */
export function readLookup(status: number, body: unknown): ManageLookup {
  if (status >= 200 && status < 300 && isRecord(body) && isRecord(body.booking)) {
    const b = body.booking;
    if (typeof b.start !== 'string' || Number.isNaN(new Date(b.start).getTime())) return { kind: 'error' };
    return {
      kind: 'found',
      booking: {
        serviceName: typeof b.serviceName === 'string' && b.serviceName ? b.serviceName : 'Your booking',
        ...(typeof b.staffName === 'string' && b.staffName ? { staffName: b.staffName } : {}),
        start: b.start,
        // A canceled booking reads as not cancelable; the manage screen says so.
        cancelable: b.cancelable === true && b.status !== 'cancelled',
      },
    };
  }
  if (isRecord(body) && (body.errorCode === 'BOOKING_LINK_INVALID' || body.errorCode === 'VALIDATION')) return { kind: 'invalid' };
  // TPL-8: load and cancel share Client's 30 in 600 s, so WF-W37's "10 minutes" is always true here.
  if (isRateLimited(status, body)) return { kind: 'rate-limited' };
  return { kind: 'error' };
}

/** A cancel answer, in the renderer's three outcomes. */
export function readCancel(status: number, body: unknown): 'canceled' | 'too-late' | 'error' {
  if (status >= 200 && status < 300 && isRecord(body) && body.canceled === true) return 'canceled';
  if (isRecord(body) && body.errorCode === 'ALREADY_CANCELED') return 'canceled';
  if (isRecord(body) && body.errorCode === 'CANCEL_TOO_LATE') return 'too-late';
  return 'error';
}

/** The cancel link's token, as VR_Client_API mints it: `<bookingId>.<43 base64url>`. */
export const MANAGE_TOKEN = /^[0-9a-f]{24}\.[A-Za-z0-9_-]{43}$/;
