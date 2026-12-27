/**
 * F815 Templates (release D, design-f814-f815-draft-examples.md 4.2, 6, 11;
 * SV-D27-1, SV-D27-2, SV-D27-3): T-815-T1, T-815-T2 and T-OQ3-1 to T-OQ3-4.
 *
 * The seed-only verdict is the INSTALLED engine's (1.103.0), loaded by path,
 * never a stub. New exports are read off the module namespace and asserted
 * first, so a tree without them fails on an assertion.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { PageConfig } from '@/types/SiteData';
import * as seedOnlyPaths from './seedOnlyPaths.ts';
import type { SeedOnlyPageRead, SeedOnlyRules } from './seedOnlyPaths.ts';

const DIST = new URL('../../../node_modules/@hillbombcreations/site-renderer/dist/', import.meta.url);
// Cast: a dynamic import of a plain-JS dist file has no types; these are its exported signatures.
const RULES = (await import(new URL('composition/seedOnlyPage.js', DIST).href)) as SeedOnlyRules;

const failOnError = (err: unknown, slug: string | undefined): void => {
  assert.fail(`unexpected error on ${slug ?? 'all'}: ${String(err)}`);
};
const block = (id: string, kind: string, dispatchId: string, config: Record<string, unknown> = {}, order = 0) => ({ id, type: { kind, dispatchId }, order, enabled: true, config });

/** silo's privacy page as a new site stores it: a title and one policy list, now a draft (0 live rows). */
function policyPage(slug: string, extra: Record<string, unknown> = {}): PageConfig {
  return {
    name: slug, slug, format: 'standard', collectionId: null, labels: { title: slug }, hero: { title: slug },
    blocks: [block('sections', 'layout', 'editorial-sections', { bindings: [{ collectionId: 'p', displayAs: 'editorial-sections' }] })],
    ...extra,
  } as unknown as PageConfig; // a stored page carries blocks the narrow type omits
}
const read = (over: Partial<SeedOnlyPageRead> = {}): (() => Promise<SeedOnlyPageRead>) =>
  async () => ({ getItems: () => [], listReadFailed: false, emptinessUnknown: false, ...over });

test('T-815-T1 ALLOW: with the engine\'s own rule and Templates\' options, a policy page whose list read 0 rows is hidden', async () => {
  assert.deepEqual(seedOnlyPaths.SEED_ONLY_OPTIONS, { listsRead: 'complete', heroDress: 'ignore' }, 'SV-D27-1 and SV-D27-3');
  assert.deepEqual(await seedOnlyPaths.findSeedOnlyPaths([policyPage('privacy-policy')], RULES, read(), failOnError), ['/privacy-policy']);
  // castlehill's venue policy page: a background photo is decoration (SV-D27-3).
  const venue = policyPage('accessibility-statement', { hero: { title: 'Accessibility', background: { type: 'image', image: { key: 'k.jpg', type: 'image' } }, buttonLabel: 'Inquire', buttonLink: '/contact' } });
  assert.deepEqual(await seedOnlyPaths.findSeedOnlyPaths([venue], RULES, read(), failOnError), ['/accessibility-statement']);
});

test('T-815-T2 REFUSE: a failed or floor read is never hidden; a page with real words is never hidden', async () => {
  assert.deepEqual(await seedOnlyPaths.findSeedOnlyPaths([policyPage('privacy-policy')], RULES, read({ listReadFailed: true }), failOnError), []);
  assert.deepEqual(await seedOnlyPaths.findSeedOnlyPaths([policyPage('privacy-policy')], RULES, read({ listReadFromFloor: true }), failOnError), [], 'a floor answer is a silence');
  assert.deepEqual(await seedOnlyPaths.findSeedOnlyPaths([policyPage('privacy-policy', { hero: { title: 'Privacy', subtitle: 'Call us on 555 0100 with any question.' } })], RULES, read(), failOnError), []);
});

// ---- OQ-3: a page answering the empty 404 leaves the menu, footer, sitemap and privacy link.

/** A menu-linked generic page with one list and no words of its own. */
const genericPage = (slug: string, extra: Record<string, unknown> = {}) =>
  ({ name: slug, slug, format: 'standard', blocks: [block('list', 'layout', 'card-grid', { bindings: [{ collectionId: 'c', displayAs: 'cards' }] })], ...extra }) as unknown as PageConfig;
const candidate = (page: PageConfig) => !(page as { copy?: unknown }).copy;
const empty = { isEmpty: true, listReadFailed: false, emptinessUnknown: false };

function counted(answer: (page: PageConfig) => seedOnlyPaths.EmptyPageRead) {
  const reads: string[] = [];
  return { reads, readPage: async (page: PageConfig) => { reads.push(page.slug); return answer(page); } };
}

test('T-OQ3-1 ALLOW: a menu-linked page with one list of 0 rows that draws nothing is a hidden path', async () => {
  assert.equal(typeof seedOnlyPaths.findEmptyPagePaths, 'function', 'findEmptyPagePaths is exported');
  const { readPage } = counted(() => empty);
  const paths = await seedOnlyPaths.findEmptyPagePaths([genericPage('merch')], candidate, readPage, failOnError, () => assert.fail('capped'));
  assert.deepEqual(paths, ['/merch']);
  assert.deepEqual(seedOnlyPaths.combineHiddenPaths(['/privacy-policy'], paths), ['/privacy-policy', '/merch']);
});

test('T-OQ3-2 REFUSE: a failed, floor or unknown read keeps the link', async () => {
  assert.equal(typeof seedOnlyPaths.findEmptyPagePaths, 'function', 'findEmptyPagePaths is exported');
  for (const over of [{ listReadFailed: true }, { listReadFromFloor: true }, { emptinessUnknown: true, isEmpty: false }]) {
    const { readPage } = counted(() => ({ ...empty, ...over }));
    assert.deepEqual(await seedOnlyPaths.findEmptyPagePaths([genericPage('merch')], candidate, readPage, failOnError, () => {}), [], JSON.stringify(over));
  }
  // A throw hides nothing.
  const errors: string[] = [];
  const paths = await seedOnlyPaths.findEmptyPagePaths([genericPage('merch')], candidate, async () => { throw new Error('upstream'); }, (_e, slug) => errors.push(String(slug)), () => {});
  assert.deepEqual(paths, []);
  assert.deepEqual(errors, ['merch']);
});

test('T-OQ3-3 REFUSE: one live item keeps the link; a page with authored copy is never read', async () => {
  assert.equal(typeof seedOnlyPaths.findEmptyPagePaths, 'function', 'findEmptyPagePaths is exported');
  const live = counted(() => ({ ...empty, isEmpty: false }));
  assert.deepEqual(await seedOnlyPaths.findEmptyPagePaths([genericPage('merch')], candidate, live.readPage, failOnError, () => {}), []);
  const authored = counted(() => empty);
  assert.deepEqual(await seedOnlyPaths.findEmptyPagePaths([genericPage('about', { copy: 'We bake.' })], candidate, authored.readPage, failOnError, () => {}), []);
  assert.deepEqual(authored.reads, [], '0 reads for a page with copy');
});

test('T-OQ3-4 REFUSE: the ninth candidate keeps its link and the cap is reported', async () => {
  assert.equal(seedOnlyPaths.HIDDEN_CANDIDATE_CAP, 8);
  const pages = Array.from({ length: 9 }, (_, i) => genericPage(`p${i + 1}`));
  const { reads, readPage } = counted(() => empty);
  const capped: number[] = [];
  const paths = await seedOnlyPaths.findEmptyPagePaths(pages, candidate, readPage, failOnError, (n) => capped.push(n));
  assert.equal(paths.length, 8);
  assert.ok(!paths.includes('/p9'), 'the ninth keeps its link');
  assert.deepEqual(reads.length, 8, 'only eight are read');
  assert.deepEqual(capped, [1]);
});

test('OQ-3 readers: the sitemap and privacy link read getHiddenPaths, which caps and logs; the Navbar and Footer read it through getMenuHiddenPaths', () => {
  const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
  assert.match(src('../../components/Navigation/Navbar.tsx'), /hiddenPaths = await getMenuHiddenPaths\(\)/);
  assert.match(src('../../components/Footer/index.tsx'), /hiddenPaths=\{await getMenuHiddenPaths\(\)\}/);
  assert.match(src('./getMenuHiddenPaths.ts'), /combineHiddenPaths\(await getHiddenPaths\(\),/);
  assert.match(src('./loadSitemapEntries.ts'), /withoutSeedOnlyEntries\(await getSiteMap\(\), await getHiddenPaths\(\)\)/);
  assert.match(src('../../app/sr/[site]/[v]/layout.tsx'), /resolvePrivacyPolicyHref\(siteData\.pageConfigs, await getHiddenPaths\(\)\)/);
  const wrapper = src('./getSeedOnlyPaths.ts');
  assert.match(wrapper, /pageMustDecideEmptiness\(/, 'candidates are the empty-404 candidates');
  assert.match(wrapper, /site\.hiddenPaths\.capped/, 'one log line counts the capped pages');
});
