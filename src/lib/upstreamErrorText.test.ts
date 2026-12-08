import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upstreamErrorForVisitor } from './upstreamErrorText.ts';

const FALLBACK = 'Failed to send message';

test('a VALIDATION or INTERNAL body gives the site its own fallback, never the API sentence', () => {
  assert.equal(
    upstreamErrorForVisitor({ success: false, error: 'Check the highlighted fields.', errorCode: 'VALIDATION', fields: [] }, FALLBACK),
    FALLBACK,
  );
  assert.equal(upstreamErrorForVisitor({ error: 'Internal Server Error', errorCode: 'INTERNAL' }, FALLBACK), FALLBACK);
});

test('ALLOW: a refusal written for the visitor passes through as before', () => {
  assert.equal(upstreamErrorForVisitor({ error: 'Please enter your name', field: 'name' }, FALLBACK), 'Please enter your name');
  assert.equal(
    upstreamErrorForVisitor({ error: 'This site is paused.', code: 'GroupFrozen', ownerSafe: true }, FALLBACK),
    'This site is paused.',
  );
  assert.equal(upstreamErrorForVisitor({ message: 'That code has ended.' }, FALLBACK), 'That code has ended.');
});

test('REFUSE: a pre-contract Joi array, a blank, or a non-object body is the fallback', () => {
  assert.equal(upstreamErrorForVisitor({ error: [{ message: '"email" is required', path: ['email'] }] }, FALLBACK), FALLBACK);
  assert.equal(upstreamErrorForVisitor({ error: '   ' }, FALLBACK), FALLBACK);
  assert.equal(upstreamErrorForVisitor(null, FALLBACK), FALLBACK);
  assert.equal(upstreamErrorForVisitor('Internal Server Error', FALLBACK), FALLBACK);
});

test('TPL-F416-3 REFUSE: the key ceiling refusal (RATE_LIMITED) never reaches a visitor as "Rate limit exceeded"', () => {
  const coupon = 'We could not check that code. Please try again.';
  assert.equal(
    upstreamErrorForVisitor({ success: false, data: null, error: 'Rate limit exceeded', errorCode: 'RATE_LIMITED' }, coupon),
    coupon,
  );
});

test('TPL-F416-3 ALLOW: an upstream error with no listed code still reaches the visitor as today', () => {
  assert.equal(upstreamErrorForVisitor({ error: 'Too many requests, please wait.', errorCode: 'SOMETHING_ELSE' }, FALLBACK), 'Too many requests, please wait.');
});
