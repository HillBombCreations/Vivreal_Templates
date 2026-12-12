/**
 * Release E, F916: the item page sends the collection to the browser only when
 * a storefront look draws the product page. The engine's server-safe look
 * check runs for real, by path (its root entry imports `next/link`); the route
 * is read as source for its one wiring line. That the check also runs under
 * the server/client line is `serverEngineCalls.test.ts` (D-W2-15).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { hasLookProductPage } from '../../../node_modules/@hillbombcreations/site-renderer/dist/DetailPage/productPageShellIds.js';
import { lookSiblingItems } from './lookSiblingItems.ts';
import { stripComments } from '../source/stripComments.ts';

const ITEMS = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
const drawn = (shell: unknown) => hasLookProductPage(shell);

test('F916 ALLOW: a look that draws the product page gets the sibling items (a venue look)', () => {
  assert.equal(drawn('windward-house-storefront'), true, 'control: the engine knows the look');
  assert.deepEqual(lookSiblingItems(drawn('windward-house-storefront'), ITEMS), ITEMS);
});

test('F916 REFUSE: a standard product page, or an unknown shell, sends no collection to the browser', () => {
  for (const shell of [undefined, null, '', 'not-a-look']) {
    assert.equal(drawn(shell), false, String(shell));
    assert.equal(lookSiblingItems(drawn(shell), ITEMS), undefined, String(shell));
  }
});

test('F916 wiring: the item route hands collectionItems only through the look check', () => {
  const route = stripComments(fs.readFileSync(new URL('../../app/sr/[site]/[v]/[slug]/[itemId]/page.tsx', import.meta.url), 'utf8'));
  assert.match(route, /collectionItems=\{lookSiblingItems\(hasLookProductPage\(storefrontConfig\?\.shell\), unscopedItems\)/);
  assert.doesNotMatch(route, /collectionItems=\{unscopedItems\}/);
});
