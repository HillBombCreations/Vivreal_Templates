import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripComments } from '../../lib/source/stripComments.ts';

/**
 * Release E, F915 (plan row 24), Templates' half. Engine 1.104.0 holds every
 * search box on a held search page, the collection template's too, by handing
 * its own CollectionPage `searchEnabled: false`. That holds on a live site only
 * while Templates lets the engine draw the collection arm: an override for
 * `CollectionPage` in composePage's `components` would replace it and could
 * draw a box the render cannot apply. Templates injects none (read at base
 * 44d73530 and here), so this pins it: the override maps Templates hands
 * composePage name only the storefront, schedule and subscribe arms.
 *
 * Since TPL-F794 (A13) a search page reached with a query renders per request
 * and reads it, so the held path is the home page's alone.
 */

const FILES = [
  '../../components/PageTemplates/liveProductsOverrides.tsx',
  '../../app/sr/[site]/[v]/[slug]/page.tsx',
  '../../app/sr/[site]/[v]/[slug]/[itemId]/page.tsx',
  '../../app/sr/[site]/[v]/page.tsx',
  '../../lib/renderComposedPage.tsx',
];

/** Every component-override key the sources hand composePage: `Name: (` or `Name: Component` inside an override map. */
function overrideKeys(src: string): string[] {
  const keys = new Set<string>();
  for (const m of src.matchAll(/\b([A-Z][A-Za-z]+(?:Page|Products|Schedule))\s*:\s*(?:\(|[A-Z])/g)) keys.add(m[1]);
  return [...keys].sort();
}

const read = (rel: string) => stripComments(readFileSync(new URL(rel, import.meta.url), 'utf8'));

test('F915 ALLOW: the override maps name the storefront, schedule and subscribe arms (control: the scan reads them)', () => {
  const keys = new Set(FILES.flatMap((rel) => overrideKeys(read(rel))));
  for (const k of ['ProductsPage', 'CoordinatedProducts', 'CoordinatedSchedule', 'SubscribePage']) assert.ok(keys.has(k), `${k} found`);
});

test('F915 REFUSE: no override replaces the engine CollectionPage, whose box the held page turns off', () => {
  for (const rel of FILES) assert.ok(!overrideKeys(read(rel)).includes('CollectionPage'), rel);
  assert.deepEqual(overrideKeys('components = { ...components, CollectionPage: Mine };'), ['CollectionPage'], 'control: the scan sees one');
});
