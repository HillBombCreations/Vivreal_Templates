/**
 * Plans hotfix T-1 (plans-trial-walk-2026-12-20 plan.md section 8; SV-6, SV-7, SV-8): site engine 1.110.0 gives
 * the `pricing` section optional starting-price words and settings. This test runs a pricing section through the
 * REAL installed engine (its composition module, by path: the package entry imports `next/link`, which plain Node
 * cannot load), through Templates' own site-data hand-off and item mapper, the way `buildPageContext` hands a page
 * to `composePage`.
 *
 * ALLOW: a plan with a starting price lower than its price draws "Usually", the usual price struck, then the
 * starting price, its period, its note and the button note; the section settings reach the card. These are red on
 * a tree that installs 1.109.0, which reads none of the new words.
 * REFUSE: a site that sets none of the new fields composes byte for byte what 1.109.0 composed. The three pins
 * below were captured from this file's own fixtures rendered on the 1.109.0 install (Templates `e05f912`), and they
 * hold on both trees. Engine 1.111.0 changed one thing in them: the switch's "Save 20%" badge became `role="img"`, so
 * its label is read out. `as1109` takes that one attribute back out, so the pins still prove nothing else moved.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PageConfig, SiteData } from '@/types/SiteData';
import * as composition from '../../../../node_modules/@hillbombcreations/site-renderer/dist/composition/composePage.js';
import { SiteRendererProvider } from '../../../../node_modules/@hillbombcreations/site-renderer/dist/context/SiteRendererContext.js';
import { toRendererSiteData } from './rendererSiteData.ts';
import { toContentItem } from '../collections/mapItem.ts';

const SITE = { name: 'Fixture Studio', timezone: 'America/Chicago', socialLinks: [] } as unknown as SiteData; // Only the fields these pages read.

const PLANS = '6a0000000000000000000a01';

/** A pricing section as Studio stores it, bound to the plans list, with its section settings. */
const pricingSection = (sectionConfig?: Record<string, unknown>) => ({
  id: 'pr1',
  type: { kind: 'layout', dispatchId: 'pricing' },
  order: 0,
  enabled: true,
  config: { bindings: [{ collectionId: PLANS, displayAs: 'pricing', role: 'primary', ...(sectionConfig ? { sectionConfig } : {}) }] },
});

/** A Blank page made in Studio holding these sections. */
const blankPage = (slug: string, blocks: unknown[]): PageConfig =>
  ({ name: slug, slug, format: 'standard', collectionId: null, blocks, collections: [], integrations: [], enabled: true }) as unknown as PageConfig; // The stored page shape the engine reads.

/** What `buildPageContext` hands `composePage`, from stored rows. */
function composeInput(page: PageConfig, rows: Record<string, unknown>[]) {
  const items = new Map([[PLANS, rows.map((row) => toContentItem(row, 'collection'))]]);
  return {
    page,
    pages: [page],
    data: {
      getItems: (id: string) => items.get(id) ?? [],
      getIntegrationItems: () => [],
      siteData: toRendererSiteData(SITE),
    },
    isHome: false,
    options: { mode: 'live', emitSectionAnchors: false },
  } as unknown as Parameters<typeof composition.composePage>[0]; // Templates' page and site types are the stored shapes the engine reads.
}

/** What the visitor is served, rendered by the real `composePage`. */
const rendered = (page: PageConfig, rows: Record<string, unknown>[]): string =>
  renderToStaticMarkup(createElement(SiteRendererProvider, { children: composition.composePage(composeInput(page, rows)) } as never)); // JS leaf import: its props type is not resolved by path.

/** The page without engine 1.111.0's one change to it: the role on the saving badge. */
const as1109 = (html: string): string => html.replaceAll('<span role="img" aria-label="Save ', '<span aria-label="Save ');

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Plan rows as the content editor stores them (PRICING_FIELDS), with none of the 1.110.0 fields. */
const BASIC = { name: 'Basic', price: '$19', period: 'a month', features: ['One site', 'Your own address'], ctaLabel: 'Start Basic', ctaLink: '/signup?tier=basic' };
const PRO = { name: 'Pro', price: '$59', period: 'a month', features: ['Three sites', 'Online shop'], ctaLabel: 'Start Pro', ctaLink: '/signup?tier=pro' };
const row = (n: number, objectValue: Record<string, unknown>) => ({ _id: `6a0000000000000000000e0${n}`, objectValue });

/** The three pricing sections 1.109.0 drew (plain, a highlighted plan, a stored yearly price with its yearly link). */
const UNCHANGED = {
  plain: () => [row(1, BASIC), row(2, PRO)],
  highlighted: () => [row(1, BASIC), row(2, { ...PRO, highlighted: true })],
  yearlyLink: () => [row(1, { ...BASIC, annualPrice: '$192' }), row(2, { ...PRO, highlighted: true, annualPrice: '$588', annualCtaLink: '/signup?tier=pro&cycle=annual' })],
} as const;

/** sha256 of each section's composed page on the 1.109.0 install (Templates e05f912, renderer shasum 4acb76c3). */
const PINNED_1109: Record<keyof typeof UNCHANGED, string> = {
  plain: 'cea837f218d4717de6f09a5d4150ed0085721f8554abc8007eedcca586a5fa96',
  highlighted: '200b9f9e43d9c2835bd4d097b7fe0ec1df59584165d09d789931559db77c634e',
  yearlyLink: '3a0f686779b45b453c1699255cfc0252558e8404333962d149c59126ecf1761a',
};

/** The GO's offer on a plan card: "$1 or free" today, a usual price of $19 a month. */
const OFFER = { introPrice: '$1 or free', introPeriod: 'today', introNote: 'Then $19 a month. Stop any time.', introCtaNote: 'You add a card after you sign up.' };

for (const name of Object.keys(UNCHANGED) as (keyof typeof UNCHANGED)[]) {
  test(`REFUSE (T-1): a ${name} pricing section with none of the new fields composes exactly what 1.109.0 composed, but for the badge's role`, () => {
    const html = rendered(blankPage('pricing', [pricingSection()]), UNCHANGED[name]());
    assert.ok(html.includes('Start Basic') && html.includes('$59'), 'control: the section drew its plans');
    assert.ok(!html.includes('<s ') && !html.includes('<s>') && !html.includes('Usually'), 'control: nothing is struck and no "Usually" is drawn');
    assert.equal(sha256(as1109(html)), PINNED_1109[name], 'the composed page is byte-equal to the 1.109.0 build');
    assert.equal(html.includes('role="img" aria-label="Save '), html.includes('aria-label="Save '), 'a drawn badge has the role');
  });
}

test('ALLOW (T-1): a starting price lower than the price draws "Usually", the struck price, then the starting price and its words', () => {
  const html = rendered(blankPage('pricing', [pricingSection()]), [row(1, { ...BASIC, ...OFFER }), row(2, PRO)]);
  const usually = html.indexOf('Usually ');
  const struck = html.search(/<s[^>]*>\$19<\/s>/);
  const starting = html.indexOf('$1 or free');
  assert.ok(usually >= 0, '"Usually" is drawn');
  assert.ok(struck > usually, 'the usual price is struck, after "Usually"');
  assert.ok(starting > struck, 'the starting price follows the struck price');
  for (const words of ['today', OFFER.introNote, OFFER.introCtaNote]) assert.ok(html.includes(words), `"${words}" is drawn`);
  assert.equal((html.match(/<s[\s>]/g) ?? []).length, 1, 'only the plan with a starting price is struck');
});

test('REFUSE (T-1): a starting price that is not lower than the price strikes nothing and draws no starting-price words', () => {
  const html = rendered(blankPage('pricing', [pricingSection()]), [row(1, { ...BASIC, ...OFFER, introPrice: '$29' }), row(2, PRO)]);
  assert.ok(!/<s[\s>]/.test(html), 'nothing is struck');
  assert.ok(!html.includes('Usually') && !html.includes('$29') && !html.includes(OFFER.introCtaNote), 'no starting-price words are drawn');
  assert.ok(html.includes('$19'), 'control: the usual price is still drawn');
});

test('ALLOW (T-1): the section settings reach the card (usualPriceLabel, annualToggleLabel, ctaPlacement price)', () => {
  const config = { usualPriceLabel: 'Normally', annualToggleLabel: 'Yearly', ctaPlacement: 'price', annualLine: 'Yearly plans start on the next step.' };
  const html = rendered(blankPage('pricing', [pricingSection(config)]), [row(1, { ...BASIC, ...OFFER }), row(2, PRO)]);
  assert.ok(html.includes('Normally ') && !html.includes('Usually'), 'the section\'s own word replaces "Usually"');
  assert.ok(html.includes('Yearly') && !html.includes('>Annual<'), 'the switch reads the section\'s own yearly word');
  assert.ok(html.indexOf('/signup?tier=pro') < html.indexOf('Three sites'), 'the button sits under the price, before the plan\'s list');
  assert.ok(!html.includes(config.annualLine), 'the yearly line waits for the yearly view (the page opens on monthly)');
});

test('REFUSE (T-1): with no settings the button stays at the bottom of the card, after the plan\'s list', () => {
  const html = rendered(blankPage('pricing', [pricingSection()]), [row(1, BASIC), row(2, PRO)]);
  assert.ok(html.indexOf('/signup?tier=pro') > html.indexOf('Three sites'), 'the shipped card: list first, then the button');
  assert.ok(html.includes('Annual'), 'the shipped switch word');
});
