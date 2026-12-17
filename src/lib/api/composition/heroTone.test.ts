import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register as registerLoader } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as composition from '../../../../node_modules/@hillbombcreations/site-renderer/dist/composition/composePage.js';
import { SiteRendererProvider } from '../../../../node_modules/@hillbombcreations/site-renderer/dist/context/SiteRendererContext.js';
import * as engineContrast from '../../../../node_modules/@hillbombcreations/site-renderer/dist/contrast/index.js';
import { SPOTLIGHT_SCRIM_MIN_ALPHA } from '../../../../node_modules/@hillbombcreations/site-renderer/dist/contrast/correct.js';

/**
 * Release E, CONTRAST-GUARD (`design-contrast-guard.md` 6.7; plan 9.2.9, the contrast delta on #234): the
 * engine 1.106.0 judges and shades words over a hero's picture from the picture's measured `tone`, which CMS
 * writes at upload and Client passes on the media object (`currentFile.tone`, CL-TONE). Templates draws no
 * shade of its own and holds no copy of the engine's maths: it hands the stored page to the engine as Client
 * served it, so the tone has to arrive there whole, and a picture with no tone has to get the engine's net
 * (the shade never below today's 0.70 floor).
 *
 * Through the REAL `buildPageContext` (the `pageContextLoader.mjs` harness: only the Client API read,
 * `server-only` and the engine's package entry are stood in for, as `faqStructuredData.test.ts`) and the
 * installed engine's real `composePage`, drawn to markup. The tone is read with the engine's own helpers
 * (`toneOfMedia`, `readTone`, `SPOTLIGHT_SCRIM_MIN_ALPHA`). Every value is invented.
 */

registerLoader(new URL('./testSupport/pageContextLoader.mjs', import.meta.url).href);

const { configureClientStub } = await import('./testSupport/clientStub.mjs');
const { buildPageContext } = await import('./buildPageContext.ts');

type EngineContrast = {
  toneOfMedia?: (value: unknown) => unknown;
  readTone?: (value: unknown) => unknown;
};
const engine = engineContrast as unknown as EngineContrast; // a dist leaf: its types are not resolved by path

/** A measured dark photo, in the v 1 shape CMS writes and Client passes (plan 7.3). */
const DARK_TONE = Object.freeze({
  v: 1,
  mean: 0.06,
  p10: 0.02,
  p90: 0.11,
  grid: Array.from({ length: 16 }, () => 0.06),
  var: Array.from({ length: 16 }, () => 0.001),
  busy: 0.1,
});

/** The hero picture as Client serves it (`resolveMediaUrl`: name, signed source, srcset, and the tone when measured). */
function heroImage(tone: unknown) {
  return {
    key: 'invented/hero.jpg',
    currentFile: {
      name: 'hero.jpg',
      source: 'https://media.vivreal.io/invented/hero.jpg',
      srcset: 'https://media.vivreal.io/invented/hero.jpg.640.jpg 640w',
      ...(tone === undefined ? {} : { tone }),
    },
  };
}

/** A page whose hero draws white words over its photo: the help centre's search hero, or the bleed opener. */
function heroPage(variant: 'search-lede' | 'bleed-composite', tone: unknown, isHome: boolean) {
  return {
    name: isHome ? 'Home' : 'Help',
    slug: isHome ? 'home' : 'help',
    format: isHome ? 'home' : 'standard',
    collectionId: null,
    collections: [],
    integrations: [],
    enabled: true,
    hero: {
      variant,
      title: 'How can we help?',
      subtitle: 'Answers for every part of your site.',
      ...(variant === 'search-lede' ? { search: { action: '/search' } } : {}),
      background: { type: 'image', image: heroImage(tone) },
    },
    blocks: [{ id: 'hero', type: { kind: 'home-section', dispatchId: 'hero' }, order: -1, enabled: true, config: {} }],
  } as unknown as Parameters<typeof buildPageContext>[0]['page']; // the stored page shape the engine reads
}

async function compose(page: Parameters<typeof buildPageContext>[0]['page'], isHome: boolean) {
  configureClientStub({
    api: (requestPath: string) => {
      throw new Error(`a hero-only page makes no Client read, got ${requestPath}`);
    },
  });
  const siteData = { name: 'Fixture Help', pageConfigs: isHome ? [] : [page], socialLinks: [], lifecycleState: 'live' };
  const { input } = await buildPageContext({ siteData: siteData as never, page, isHome }); // the fields this page reads
  const html = renderToStaticMarkup(createElement(SiteRendererProvider, { children: composition.composePage(input as never) } as never)); // JS leaf imports: their prop types are not resolved by path
  return { input: input as unknown as { page: { hero: { background: { image: { currentFile: Record<string, unknown> } } } } }, html };
}

/** The shade alphas the hero draws under its words: every stop of its scrim's style. */
function scrimAlphas(html: string, variant: 'search-lede' | 'bleed-composite'): number[] {
  const cls = variant === 'search-lede' ? 'vr-sl-scrim' : 'vr-bch-scrim';
  const tag = html.match(new RegExp(`<div class="${cls}"[^>]*style="([^"]*)"`));
  assert.ok(tag, `the ${variant} hero drew no scrim over its photo; this test proves nothing`);
  const alphas = [...tag[1].matchAll(/rgba\(\s*8,\s*10,\s*16,\s*([0-9.]+)\s*\)/g)].map((m) => Number(m[1]));
  assert.ok(alphas.length > 0, `no shade colour in the ${variant} scrim: ${tag[1]}`);
  return alphas;
}

for (const isHome of [false, true]) {
  const where = isHome ? 'the home page' : 'a page';
  test(`TPL-TONE ALLOW: on ${where}, a hero photo's measured tone reaches the engine's hero props whole, and the engine reads it as measured`, async () => {
    assert.equal(typeof engine.toneOfMedia, 'function', 'the engine exports toneOfMedia (1.106.0)');
    const { input, html } = await compose(heroPage('search-lede', DARK_TONE, isHome), isHome);
    assert.ok(html.includes('How can we help?'), 'control: the hero is drawn');
    const image = input.page.hero.background.image;
    assert.deepEqual(image.currentFile.tone, DARK_TONE, 'the tone arrives as Client served it');
    assert.deepEqual(engine.toneOfMedia?.(image), DARK_TONE, "the engine's own helper finds it on the hero's picture");
    assert.notEqual(engine.readTone?.(engine.toneOfMedia?.(image)), null, 'and reads it as a v 1 measurement');
  });
}

for (const variant of ['search-lede', 'bleed-composite'] as const) {
  for (const [label, tone] of [
    ['no tone', undefined],
    ['a tone of another version', { ...DARK_TONE, v: 2 }],
  ] as const) {
    test(`TPL-TONE REFUSE: a ${variant} hero photo with ${label} draws the engine's net, no stop below the 0.70 floor`, async () => {
      const floor = SPOTLIGHT_SCRIM_MIN_ALPHA;
      assert.equal(floor, 0.7, "the engine's floor");
      const { input, html } = await compose(heroPage(variant, tone, false), false);
      assert.equal(engine.toneOfMedia?.(input.page.hero.background.image), undefined, 'control: the engine finds no measurement');
      const alphas = scrimAlphas(html, variant);
      assert.ok(Math.min(...alphas) >= floor, `${variant} with ${label}: the scrim stops are ${alphas.join(', ')}`);
    });
  }
}
