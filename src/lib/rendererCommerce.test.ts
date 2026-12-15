import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rendererCommerce } from './rendererCommerce.ts';
import { readCommerce } from './api/siteData/commerce.ts';
// The renderer's own predicate, by file path (its entry point loads React
// components the plain-Node runner cannot; this module is pure).
import { isListNotForSale, NOT_FOR_SALE } from '../../node_modules/@hillbombcreations/site-renderer/dist/lib/itemAction.js';

test('ALLOW (F-C19): a paused or moving shop tells the renderer, which draws Not for sale', () => {
  for (const state of ['paused', 'moving'] as const) {
    const commerce = rendererCommerce({ paymentsProvider: 'square', commerce: { state, lists: { l1: state } } });
    assert.deepEqual(commerce, { paymentsProvider: 'square', state });
    assert.equal(isListNotForSale(commerce), true);
  }
  assert.equal(NOT_FOR_SALE, 'Not for sale right now');
});

test('ALLOW (FP2-02): a shop not ready to take orders (Client 37454c9 site-data-commerce-not-ready.json) draws Not for sale', () => {
  const commerce = rendererCommerce({ paymentsProvider: 'stripe', commerce: readCommerce({ state: 'paused', lists: {}, ready: false }) });
  assert.deepEqual(commerce, { paymentsProvider: 'stripe', state: 'paused' });
  assert.equal(isListNotForSale(commerce), true);
});

test('REFUSE (FP2-02): a ready shop that is selling keeps Add', () => {
  const commerce = rendererCommerce({ paymentsProvider: 'stripe', commerce: readCommerce({ state: 'selling', lists: {}, ready: true }) });
  assert.equal('state' in commerce, false);
  assert.equal(isListNotForSale(commerce), false);
});

test('REFUSE (F-C19): a selling shop, an older payload or an unknown state keeps Add', () => {
  const cases = [
    rendererCommerce({ paymentsProvider: 'stripe', commerce: { state: 'selling', lists: {} } }),
    rendererCommerce({ paymentsProvider: 'stripe' }),
    // Cast: an unrecognised value from a future writer.
    rendererCommerce({ paymentsProvider: 'stripe', commerce: { state: 'frozen', lists: {} } as unknown as { state: 'selling'; lists: Record<string, never> } }),
    rendererCommerce(undefined),
  ];
  for (const commerce of cases) {
    assert.equal('state' in commerce, false);
    assert.equal(isListNotForSale(commerce), false);
  }
});

/*
 * Release E, ORDER-PAUSE (plan 4.4, SV-10): the business's pause rides the commerce object only when the site data
 * carries one. The next hop is the engine's real buy-control rule (`resolveItemAction`, 1.107.0), which answers the
 * owner's message in place of Add for the whole shop.
 */
const PAUSE = { message: 'Back after the holidays!', backOn: '2027-01-05', until: '2027-01-05T06:00:00.000Z' };
const PRODUCT = { name: 'Sourdough loaf', price: '9.00', checkoutIdentifier: 'price_loaf' };

test('ORDER-PAUSE ALLOW: a paused business passes its pause, and the engine draws the message in place of Add', async () => {
  const { resolveItemAction } = await import('../../node_modules/@hillbombcreations/site-renderer/dist/lib/itemAction.js');
  const commerce = rendererCommerce({ paymentsProvider: 'stripe', ordersPause: PAUSE });
  assert.deepEqual(commerce, { paymentsProvider: 'stripe', ordersPause: PAUSE });
  // Engine 1.108.0 (engine-164-1071-review-1 N1): the pause answer carries the item's own answer as `selling`.
  assert.deepEqual(resolveItemAction({ product: PRODUCT, variant: null, commerce }), { kind: 'not-for-sale', label: PAUSE.message, scope: 'shop', selling: { kind: 'cart' } });
});

test('ORDER-PAUSE REFUSE (engine 1.108.0 N1): an item off sale on its own keeps its own answer under the pause, never selling', async () => {
  const { resolveItemAction, NOT_FOR_SALE: OWN } = await import('../../node_modules/@hillbombcreations/site-renderer/dist/lib/itemAction.js');
  const commerce = rendererCommerce({ paymentsProvider: 'stripe', ordersPause: PAUSE });
  const offSale = { ...PRODUCT, purchasable: false };
  assert.deepEqual(resolveItemAction({ product: offSale, variant: null, commerce }), { kind: 'not-for-sale', label: PAUSE.message, scope: 'shop', selling: { kind: 'not-for-sale', label: OWN, scope: 'item' } });
});

test('ORDER-PAUSE REFUSE: without a pause the object is exactly today\'s, and the engine keeps Add', async () => {
  const { resolveItemAction } = await import('../../node_modules/@hillbombcreations/site-renderer/dist/lib/itemAction.js');
  for (const site of [{ paymentsProvider: 'stripe' as const }, { paymentsProvider: 'stripe' as const, ordersPause: undefined }]) {
    const commerce = rendererCommerce(site);
    assert.deepEqual(commerce, { paymentsProvider: 'stripe' });
    assert.equal('ordersPause' in commerce, false);
    assert.deepEqual(resolveItemAction({ product: PRODUCT, variant: null, commerce }), { kind: 'cart' });
  }
  // F-C19's paused lists keep their own words beside no pause.
  assert.deepEqual(rendererCommerce({ paymentsProvider: 'square', commerce: { state: 'paused', lists: {} } }), { paymentsProvider: 'square', state: 'paused' });
});
