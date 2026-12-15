import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSiteOrdersPause } from './ordersPause.ts';
// The engine's own reader, by file path (its entry point loads React components the plain-Node runner cannot; this
// module is pure). The app passes the same function from the package's entry (index.tsx).
import { readOrdersPause } from '../../../../node_modules/@hillbombcreations/site-renderer/dist/lib/ordersPause.js';

/**
 * Release E, ORDER-PAUSE (plan 4.4; SV-9, SV-10): the site details' top-level `ordersPause`, as VR_Client_API serves
 * it only while the pause is in effect (Client `publicOrdersPause`, op/order-pause dc369a15), through the engine's
 * own `readOrdersPause` (engine review 1 N2: the engine draws the message as given, so the clean-up happens here).
 */

const SERVED = { message: 'Back after the holidays!', backOn: '2027-01-05', until: '2027-01-05T06:00:00.000Z' };

test('ALLOW (SV-9): the served shape is carried as the engine reads it', () => {
  assert.deepEqual(readSiteOrdersPause({ ordersPause: SERVED, tier: 'pro' }, readOrdersPause), { ordersPause: SERVED });
  assert.deepEqual(
    readSiteOrdersPause({ ordersPause: { message: 'Closed for now', backOn: null, until: null } }, readOrdersPause),
    { ordersPause: { message: 'Closed for now', backOn: null, until: null } },
    'an undated pause',
  );
});

test('ALLOW (N2, SV-3): the message is cleaned before anything draws it: runs of space and line breaks collapse, 120 characters at most', () => {
  const messy = readSiteOrdersPause({ ordersPause: { message: '  Back   soon,\n\nthank you  ', backOn: null, until: null } }, readOrdersPause);
  assert.equal(messy.ordersPause?.message, 'Back soon, thank you');
  const long = readSiteOrdersPause({ ordersPause: { message: 'a'.repeat(200), backOn: null, until: null } }, readOrdersPause);
  assert.equal(long.ordersPause?.message.length, 120);
});

test('ALLOW: a malformed date reads as no date, never as no pause', () => {
  const read = readSiteOrdersPause({ ordersPause: { message: 'Closed', backOn: '2027-02-30', until: 'not a time' } }, readOrdersPause);
  assert.deepEqual(read, { ordersPause: { message: 'Closed', backOn: null, until: null } });
});

test('REFUSE: no usable message, or no object, is no pause: the key stays absent and the shop keeps selling', () => {
  const cases: unknown[] = [
    { ordersPause: { message: 42 } },
    { ordersPause: { backOn: '2027-01-05' } },
    { ordersPause: { message: '   \n ' } },
    { ordersPause: 'paused' },
    { ordersPause: ['Back soon'] },
    { ordersPause: null },
    { tier: 'pro' },
    null,
    'paused',
  ];
  for (const raw of cases) {
    const read = readSiteOrdersPause(raw, readOrdersPause);
    assert.deepEqual(read, {}, JSON.stringify(raw));
    assert.equal('ordersPause' in read, false);
  }
});
