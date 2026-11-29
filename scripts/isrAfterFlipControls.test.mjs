/**
 * F648 (release D, design-f648-shop-filters.md 6, T-3): the ISR build check's
 * after-flip controls verdict, fed planted reads, so its PASS can fail.
 * Namespace import, export asserted first: a check without it fails here on an
 * assertion.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as check from './isr-build-check.mjs';

const MARK = 'aria-label="Search products"';
const shop = { path: '/shop', status: 200, body: `<input ${MARK}/> First loaf` };
const heldAbout = { path: '/about', status: 200, body: '<main>First loaf</main>' };
const openAbout = { path: '/about', status: 200, body: `<input ${MARK}/> First loaf` };

test('T-3 ALLOW: gate on, the after-flip shop offers no search box while /shop keeps it', () => {
  assert.equal(typeof check.checkAfterFlipControls, 'function', 'checkAfterFlipControls is exported');
  assert.equal(check.SHOP_SEARCH_MARK, MARK);
  assert.deepEqual(check.checkAfterFlipControls([{ path: '/about', status: 200, body: 'old' }, heldAbout], shop, { gateOn: true }), []);
  assert.deepEqual(check.checkAfterFlipControls([openAbout], shop, { gateOn: false }), [], 'gate off: a request render keeps it');
});

test('T-3 REFUSE: a search box after the flip with the gate on fails; /shop without the mark fails; gate off without it fails', () => {
  assert.equal(typeof check.checkAfterFlipControls, 'function', 'checkAfterFlipControls is exported');
  assert.match(check.checkAfterFlipControls([openAbout], shop, { gateOn: true }).join(' '), /offers a search box/);
  assert.match(check.checkAfterFlipControls([heldAbout], { ...shop, body: 'First loaf' }, { gateOn: true }).join(' '), /cannot see the mark/);
  assert.match(check.checkAfterFlipControls([heldAbout], shop, { gateOn: false }).join(' '), /lost its search box/);
});
