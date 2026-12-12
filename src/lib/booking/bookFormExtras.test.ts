/**
 * Release E, F932 (PLAN-ROW-20, delta 2: absent means off) and TPL-F52 (the
 * engine's F52, F941 note 1): what `/book` hands the engine's booking forms
 * beyond the booking subset. The engine's real forms are rendered (leaf files
 * by path, as bookPage.test.ts does); the `.tsx` route and client bridge are
 * read as source for their wiring.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import BookingRequestForm from '../../../node_modules/@hillbombcreations/site-renderer/dist/components/booking/BookingRequestForm.js';
import BookingSlotPicker from '../../../node_modules/@hillbombcreations/site-renderer/dist/components/booking/BookingSlotPicker.js';
import { bookFormExtras, bookingDays } from './bookPage.ts';
import { readBooking } from '../api/siteData/booking.ts';
import { readAvailability } from '../api/siteData/availability.ts';
import { stripComments } from '../source/stripComments.ts';

const NOTE_BOX = 'Anything else?';
const CLOSED_NOTE = 'This page is for existing clients.';
const PAGES = [{ slug: 'contact', format: 'contact', enabled: true }, { slug: 'about', format: 'about' }];
const days = bookingDays(new Date('2026-11-03T15:00:00Z'), 'America/Chicago');

function requestForm(extra: Record<string, unknown>): string {
  return renderToStaticMarkup(createElement(BookingRequestForm, { shopName: 'Clipper Lane', days, onSubmit: async () => ({ ok: true, emailed: false }), ...extra }));
}
function slotPicker(extra: Record<string, unknown>): string {
  return renderToStaticMarkup(
    createElement(BookingSlotPicker, {
      shopName: 'Clipper Lane',
      days,
      services: [{ id: 's1', name: 'Cut' }],
      staff: [],
      slots: null,
      onQueryChange: () => {},
      onBook: async () => ({ ok: false as const, reason: 'error' as const }),
      ...extra,
    }),
  );
}
/** The site as `getSiteData` reads it from Client's answer. */
const siteOf = (raw: Record<string, unknown>) => ({ pageConfigs: PAGES, ...readBooking(raw), ...readAvailability(raw) });

test('F932 ALLOW: hideNote true from Client hides the note box on the request form', () => {
  const extras = bookFormExtras(siteOf({ booking: { mode: 'request', staff: [], services: [], hideNote: true } }));
  assert.equal(extras.hideNote, true);
  assert.ok(!requestForm({ hideNote: extras.hideNote }).includes(NOTE_BOX));
  assert.ok(requestForm({}).includes(NOTE_BOX), 'control: the box is drawn without the switch');
});

test('F932 REFUSE (delta 2): booking settings with no hideNote, or anything but true, show the box', () => {
  for (const hideNote of [undefined, false, 'true', 1, null]) {
    const raw = { booking: { mode: 'request', staff: [], services: [], ...(hideNote === undefined ? {} : { hideNote }) } };
    assert.equal('hideNote' in (readBooking(raw).booking ?? {}), false, JSON.stringify(hideNote));
    const extras = bookFormExtras(siteOf(raw));
    assert.equal(extras.hideNote, false, JSON.stringify(hideNote));
    assert.ok(requestForm({ hideNote: extras.hideNote }).includes(NOTE_BOX), JSON.stringify(hideNote));
  }
});

test('TPL-F52 ALLOW: a closed status shows the existing-clients note on both booking forms', () => {
  const extras = bookFormExtras(siteOf({ booking: { mode: 'online', staff: [], services: [] }, availability: { state: 'closed' } }));
  assert.deepEqual(extras.availability, { state: 'closed' });
  assert.deepEqual(extras.availabilitySite, { booking: { mode: 'online' }, pageConfigs: [{ slug: 'contact', format: 'contact' }, { slug: 'about', format: 'about' }] }, 'only the slug and format of each page');
  const props = { availability: extras.availability, availabilitySite: extras.availabilitySite };
  assert.ok(requestForm(props).includes(CLOSED_NOTE), 'request form');
  assert.ok(slotPicker(props).includes(CLOSED_NOTE), 'slot picker');
});

test('TPL-F52 REFUSE: a site with no availability, or a malformed one, shows the booking pages as today', () => {
  const today = { request: requestForm({}), picker: slotPicker({}) };
  assert.ok(!today.request.includes(CLOSED_NOTE), 'control: no note today');
  for (const availability of [undefined, null, 'closed', ['closed'], 7]) {
    const raw = { booking: { mode: 'request', staff: [], services: [] }, ...(availability === undefined ? {} : { availability }) };
    assert.deepEqual(readAvailability(raw), {}, JSON.stringify(availability));
    const extras = bookFormExtras(siteOf(raw));
    assert.equal(extras.availability, null);
    const props = { availability: extras.availability, availabilitySite: extras.availabilitySite };
    assert.equal(requestForm(props), today.request, 'byte-identical request form');
    assert.equal(slotPicker(props), today.picker, 'byte-identical slot picker');
  }
});

test('wiring: getSiteData reads availability from the top level of the site read', () => {
  const read = stripComments(fs.readFileSync(new URL('../api/siteData/index.tsx', import.meta.url), 'utf8'));
  assert.match(read, /^\s*\.\.\.readAvailability\(raw\),$/m);
  assert.match(read, /^\s*\.\.\.readBooking\(raw\),$/m, 'control: the booking read beside it is found');
});

test('wiring: /book hands the three props to BookingClient, which hands the note switch to the request form only and the status to both', () => {
  const page = stripComments(fs.readFileSync(new URL('../../app/sr/[site]/[v]/book/page.tsx', import.meta.url), 'utf8'));
  assert.match(page, /const extras = bookFormExtras\(siteData\);/);
  for (const prop of ['hideNote', 'availability', 'availabilitySite']) assert.match(page, new RegExp(`\\b${prop}=\\{extras\\.${prop}\\}`), prop);
  const client = stripComments(fs.readFileSync(new URL('../../components/Booking/BookingClient.tsx', import.meta.url), 'utf8'));
  const element = (tag: string) => client.slice(client.indexOf(`<${tag}\n`), client.indexOf('/>', client.indexOf(`<${tag}\n`)));
  const picker = element('BookingSlotPicker');
  const form = element('BookingRequestForm');
  assert.ok(picker.length > 0 && form.length > 0, 'control: both forms found');
  for (const el of [picker, form]) {
    assert.match(el, /\bavailability=\{availability\}/);
    assert.match(el, /\bavailabilitySite=\{availabilitySite\}/);
  }
  assert.match(form, /\bhideNote=\{hideNote\}/);
  assert.doesNotMatch(picker, /hideNote/, 'the slot picker takes no note switch');
});
