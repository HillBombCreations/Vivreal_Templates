/**
 * F820 (release D, with F815-K; DS-27 4.1, VP-05): a new site's credits page,
 * whose stock-photo credit list starts as a draft, is served when the kit gives
 * it one header line of its own, and hidden when it has none. Read through the
 * installed engine's seed-only rule with Templates' options (SV-D27-1, -3).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PageConfig } from '@/types/SiteData';
import { findSeedOnlyPaths, type SeedOnlyPageRead, type SeedOnlyRules } from './seedOnlyPaths.ts';

const DIST = new URL('../../../node_modules/@hillbombcreations/site-renderer/dist/', import.meta.url);
// Cast: a dynamic import of a plain-JS dist file has no types; these are its exported signatures.
const RULES = (await import(new URL('composition/seedOnlyPage.js', DIST).href)) as SeedOnlyRules;
const failOnError = (err: unknown): void => assert.fail(String(err));

// VP-05's credits line (castlehill, pippin and terrain `/credits`, FIX applied).
const CREDITS_LINE = 'Curious who took a photograph here? Send us a note.';

function creditsPage(subtitle?: string): PageConfig {
  return {
    name: 'Credits', slug: 'credits', format: 'standard', collectionId: null, labels: { title: 'Credits' },
    hero: { title: 'Credits', ...(subtitle ? { subtitle } : {}) },
    blocks: [{ id: 's', type: { kind: 'layout', dispatchId: 'editorial-sections' }, order: 0, enabled: true, config: { bindings: [{ collectionId: 'credits', displayAs: 'editorial-sections' }] } }],
  } as unknown as PageConfig; // a stored page carries blocks the narrow type omits
}
// Every example credit is a draft on day one, so the live list reads 0 rows.
const draftsOnly = async (): Promise<SeedOnlyPageRead> => ({ getItems: () => [], listReadFailed: false, emptinessUnknown: false });

test('F820 ALLOW: /credits with the kit\'s line draws (not hidden, not seed-only)', async () => {
  assert.deepEqual(await findSeedOnlyPaths([creditsPage(CREDITS_LINE)], RULES, draftsOnly, failOnError), []);
});

test('F820 REFUSE: /credits with no line of its own and only draft credits is hidden', async () => {
  assert.deepEqual(await findSeedOnlyPaths([creditsPage()], RULES, draftsOnly, failOnError), ['/credits']);
});
