/**
 * TPL-8 (release E walk, the B6 note), the client half on engine 1.106.3 (ENG-17). Client answers its
 * per-visitor booking limit with a 429 carrying `RATE_LIMITED`; the proxy now passes that code
 * (bookingProxy.test.ts), and here the booking pages read it:
 *   - the request form and online booking get the engine's rate-limited result (WF-W37);
 *   - a failed open-times read, rate limited or not, is the picker's `failed` read state (WF-W38),
 *     never an empty list the engine draws as "No open times this day";
 *   - the manage page shows WF-W37 for a rate-limited load and WF-W39 for any other failure, while a
 *     rate-limited cancel press keeps the engine's own `couldNotCancelLine`;
 *   - `BOOKING_LIMIT`, the shop's own daily ceiling, stays the generic failure (VP-WF part 7).
 *
 * Every answer goes through the REAL proxy mapping (`mapUpstream`) with only Client's body faked, then
 * the readers the components call. The picker is the engine's own, drawn by dist path. A namespace
 * import, so at a base without the readers each row fails on its own assertion.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import BookingSlotPicker from '../../../node_modules/@hillbombcreations/site-renderer/dist/components/booking/BookingSlotPicker.js';
// A namespace read too, so at an engine without ENG-17 the file still loads and each row fails on its own assertion.
import * as shared from '../../../node_modules/@hillbombcreations/site-renderer/dist/components/booking/bookingShared.js';
import { mapUpstream } from './bookingProxy.ts';
import * as client from './bookingClient.ts';
import { bookingDays } from './bookPage.ts';
import { stripComments } from '../source/stripComments.ts';

type Reader = (status: number, body: unknown, day?: string) => unknown;
const read = (name: string): Reader => {
  const fn = (client as Record<string, unknown>)[name] as Reader | undefined; // the readers this row adds
  return fn ?? (() => `no ${name} export`);
};

const words = shared as unknown as { BOOKING_COPY: Record<string, string>; couldNotCancelLine: (p?: string) => string; couldNotLoadBookingLine?: (p?: string) => string }; // ENG-17's exports
const { BOOKING_COPY, couldNotCancelLine } = words;
const couldNotLoadBookingLine = (phone?: string) => words.couldNotLoadBookingLine?.(phone);

/** WF-W37 to WF-W39 as VP-WF parts 7 and 8 passed them. */
const WF_W37 = 'Too many tries in a short time. Try again in 10 minutes.';
const WF_W38_PHONE = "We couldn't load open times. Please call 555 0100.";
const WF_W38_NONE = "We couldn't load open times. Please use the contact page.";
const WF_W39_PHONE = "We couldn't load your booking. Please call 555 0100.";
const WF_W39_NONE = "We couldn't load your booking. Please contact the shop.";
const NO_TIMES = 'No open times this day';

/** What the browser receives for Client's answer, through the real proxy mapping. */
const viaProxy = (status: number, body: unknown) => mapUpstream(status, body);
const CLIENT_429 = { success: false, error: 'Rate limit exceeded', errorCode: 'RATE_LIMITED' };
const SHOP_CEILING = { success: false, error: 'Too many bookings today', errorCode: 'BOOKING_LIMIT' };

const DAY = '2026-11-04';
const days = bookingDays(new Date('2026-11-03T15:00:00Z'), 'America/Chicago');
const unescape = (html: string) => html.replaceAll('&#x27;', "'").replaceAll('&amp;', '&');

/** The engine's picker as BookingClient draws it from a slots answer. */
function pickerFor(answer: unknown, shopPhone?: string): string {
  const a = answer as { kind?: string; slots?: unknown; read?: unknown };
  return unescape(
    renderToStaticMarkup(
      createElement(BookingSlotPicker, {
        shopName: 'Example Studio',
        shopPhone,
        days,
        services: [{ id: 's1', name: 'Cut' }],
        staff: [],
        slots: (a.slots as never) ?? null,
        slotsRead: a.read as never,
        onQueryChange: () => {},
        onBook: async () => ({ ok: false as const, reason: 'error' as const }),
      }),
    ),
  );
}

test('control: the engine words are WF-W37 to WF-W39 as passed', () => {
  assert.equal(BOOKING_COPY.tooManyTries, WF_W37);
  assert.equal(couldNotLoadBookingLine('555 0100'), WF_W39_PHONE);
  assert.equal(couldNotLoadBookingLine(undefined), WF_W39_NONE);
  assert.equal(BOOKING_COPY.noTimes, NO_TIMES);
});

test('TPL-8 ALLOW: a rate-limited request reaches the request form as the rate-limited result (WF-W37)', () => {
  const answer = viaProxy(429, CLIENT_429);
  assert.deepEqual(read('readRequestAnswer')(answer.status, answer.body), { ok: false, reason: 'rate-limited' });
});

test('TPL-8 ALLOW: a rate-limited online booking reaches the picker as the rate-limited result (WF-W37)', () => {
  const answer = viaProxy(429, CLIENT_429);
  assert.deepEqual(read('readCreateRefusal')(answer.status, answer.body), { ok: false, reason: 'rate-limited' });
});

test("TPL-8 REFUSE: the shop's daily ceiling (BOOKING_LIMIT) and any other failure stay the generic line, never WF-W37", () => {
  for (const [status, body] of [[429, SHOP_CEILING], [502, {}], [400, { errorCode: 'VALIDATION' }], [429, { errorCode: 'SOMETHING_NEW' }]] as const) {
    const answer = viaProxy(status, body);
    assert.deepEqual(read('readRequestAnswer')(answer.status, answer.body), { ok: false }, `request ${status}`);
    assert.deepEqual(read('readCreateRefusal')(answer.status, answer.body), { ok: false, reason: 'error' }, `create ${status}`);
  }
});

test('TPL-8 control: a sent request and a taken time read as before', () => {
  const sent = viaProxy(200, { success: true, data: { ok: true, emailed: true } });
  assert.deepEqual(read('readRequestAnswer')(sent.status, sent.body), { ok: true, emailed: true });
  const taken = viaProxy(409, { errorCode: 'SLOT_TAKEN', items: [{ start: '2026-11-04T21:00:00.000Z' }] });
  assert.deepEqual(read('readCreateRefusal')(taken.status, taken.body), { ok: false, reason: 'taken', next: [{ start: '2026-11-04T21:00:00.000Z' }] });
});

test('TPL-8 ALLOW: a rate-limited or failed open-times read shows WF-W38 as an alert, never "No open times this day"', () => {
  for (const [status, body] of [[429, CLIENT_429], [502, {}], [503, {}]] as const) {
    const answer = viaProxy(status, body);
    const slots = read('readSlotsAnswer')(answer.status, answer.body, DAY);
    assert.deepEqual(slots, { kind: 'slots', slots: [], read: 'failed' }, `slots ${status}`);
    const withPhone = pickerFor(slots, '555 0100');
    assert.ok(withPhone.includes(`role="alert"`) && withPhone.includes(WF_W38_PHONE), `phone form, ${status}`);
    assert.ok(!withPhone.includes(NO_TIMES), `never "No open times this day", ${status}`);
    assert.ok(pickerFor(slots).includes(WF_W38_NONE), `no-phone form, ${status}`);
  }
});

test('TPL-8 REFUSE: a successful read with no times still shows "No open times this day"', () => {
  const answer = viaProxy(200, { success: true, data: { timeZone: 'America/Chicago', slots: [] } });
  const slots = read('readSlotsAnswer')(answer.status, answer.body, DAY);
  assert.deepEqual(slots, { kind: 'slots', slots: [], read: 'ok' });
  const html = pickerFor(slots, '555 0100');
  assert.ok(html.includes(NO_TIMES));
  assert.ok(!html.includes(WF_W38_PHONE));
});

test('TPL-8 control: a shop that takes requests only still drops to the request form', () => {
  const answer = viaProxy(409, { errorCode: 'ONLINE_BOOKING_OFF', reason: 'request' });
  assert.deepEqual(read('readSlotsAnswer')(answer.status, answer.body, DAY), { kind: 'request' });
});

test('TPL-8 ALLOW: the manage page load reads a rate limit apart from any other failure', () => {
  const limited = viaProxy(429, CLIENT_429);
  assert.deepEqual(client.readLookup(limited.status, limited.body), { kind: 'rate-limited' });
  const failed = viaProxy(502, {});
  assert.deepEqual(client.readLookup(failed.status, failed.body), { kind: 'error' });
  const ceiling = viaProxy(429, SHOP_CEILING);
  assert.deepEqual(client.readLookup(ceiling.status, ceiling.body), { kind: 'error' }, 'BOOKING_LIMIT is not a rate limit');
});

test('TPL-8 wiring: the manage page draws WF-W37 for a rate-limited load and WF-W39 for any other failure', () => {
  const page = stripComments(fs.readFileSync(new URL('../../components/Booking/BookingManageClient.tsx', import.meta.url), 'utf8'));
  assert.match(page, /setView\(\{ kind: "error", rateLimited: found\.kind === "rate-limited" \}\)/);
  assert.match(page, /\{view\.rateLimited \? BOOKING_COPY\.tooManyTries : couldNotLoadBookingLine\(shopPhone\)\}/);
  assert.doesNotMatch(page, /try again in a minute/i, 'the old line is gone');
});

test('TPL-8 REFUSE: a rate-limited cancel press keeps couldNotCancelLine, not WF-W37', () => {
  const limited = viaProxy(429, CLIENT_429);
  assert.equal(client.readCancel(limited.status, limited.body), 'error', "the engine's error outcome");
  assert.notEqual(couldNotCancelLine('555 0100'), WF_W37);
});

test('TPL-8 wiring: /book reads every answer through the readers and hands the picker its read state', () => {
  const book = stripComments(fs.readFileSync(new URL('../../components/Booking/BookingClient.tsx', import.meta.url), 'utf8'));
  assert.match(book, /const answer = readRequestAnswer\(res\.status, await res\.json\(\)\.catch\(\(\) => null\)\);/);
  assert.match(book, /return readCreateRefusal\(res\.status, body\);/);
  assert.match(book, /readSlotsAnswer\(res\.status, await res\.json\(\)\.catch\(\(\) => null\), query\.day\)/);
  assert.match(book, /setSlotsRead\(answer\.read\);/);
  assert.match(book, /\} catch \{\s*if \(ticket === latest\.current\) \{\s*setSlots\(\[\]\);\s*setSlotsRead\("failed"\);/);
  assert.match(book, /slotsRead=\{slotsRead\}/);
});
