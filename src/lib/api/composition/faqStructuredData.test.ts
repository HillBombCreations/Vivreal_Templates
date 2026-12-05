import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register as registerLoader } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as composition from '../../../../node_modules/@hillbombcreations/site-renderer/dist/composition/composePage.js';
import { SiteRendererProvider } from '../../../../node_modules/@hillbombcreations/site-renderer/dist/context/SiteRendererContext.js';

/**
 * Release D SEO fold, B6 (vivreal-hq `audits/ai-search-universal-design.md`
 * (b) Templates; the engine's A2, 1.103.3): a live site's page with a
 * Questions section serves ONE FAQPage block, built from the questions the
 * page draws; a demo site (a near-duplicate of the prospect's real site)
 * serves none.
 *
 * Through the REAL `buildPageContext` (the `pageContextLoader.mjs` harness:
 * only the Client API read, `server-only` and the renderer entry are stood in
 * for, as `customerComposeOptions.test.ts`) and the installed engine's real
 * `composePage`. Walk row W-SEO-2.
 */

registerLoader(new URL('./testSupport/pageContextLoader.mjs', import.meta.url).href);

const { configureClientStub } = await import('./testSupport/clientStub.mjs');
const { buildPageContext } = await import('./buildPageContext.ts');

const QUESTIONS = '6a0000000000000000000c81';
const ROWS = [
  { _id: '6a0000000000000000000d81', objectValue: { title: 'Do you deliver?', description: 'Yes, within ten miles of the shop.' } },
  { _id: '6a0000000000000000000d82', objectValue: { title: 'Can I order a cake?', description: 'Yes, with two days of notice.' } },
];

/** A page holding one Questions section (`faq`) bound to a list of two answered questions. */
const PAGE = {
  name: 'Questions',
  slug: 'questions',
  format: 'standard',
  collectionId: null,
  collections: [],
  integrations: [],
  enabled: true,
  blocks: [
    { id: 'faq1', type: { kind: 'layout', dispatchId: 'faq' }, order: 0, enabled: true, config: { bindings: [{ collectionId: QUESTIONS, displayAs: 'faq', role: 'primary', title: 'Questions' }] } },
  ],
} as unknown as Parameters<typeof buildPageContext>[0]['page']; // the stored page shape the renderer reads

function clientApi(requestPath: string) {
  const [route, query] = requestPath.split('?');
  assert.equal(route, '/tenant/collectionObjects', `only collection reads are expected, got ${requestPath}`);
  const items = new URLSearchParams(query).get('collectionId') === QUESTIONS ? ROWS : [];
  return { items, totalCount: items.length, richTextImageUrls: {} };
}

/** The served page's FAQPage blocks for a site whose `lifecycleState` is `state` (absent when undefined). */
async function faqBlocks(state: string | null | undefined) {
  configureClientStub({ api: clientApi });
  const siteData = { name: 'Fixture Bakery', pageConfigs: [PAGE], socialLinks: [], ...(state === undefined ? {} : { lifecycleState: state }) };
  const { input } = await buildPageContext({ siteData: siteData as never, page: PAGE, isHome: false }); // the fields this page reads
  const html = renderToStaticMarkup(createElement(SiteRendererProvider, { children: composition.composePage(input as never) } as never)); // JS leaf imports: their prop types are not resolved by path.
  const blocks = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)]
    .map((m) => JSON.parse(m[1].replace(/\\u003c/g, '<')) as Record<string, unknown>)
    .filter((b) => b['@type'] === 'FAQPage');
  return { html, blocks };
}

test('B6 ALLOW: a live site\'s page with a Questions section serves one FAQPage block, the questions it draws', async () => {
  const { html, blocks } = await faqBlocks('live');
  assert.ok(html.includes('Do you deliver?'), 'control: the section draws its questions');
  assert.equal(blocks.length, 1, 'exactly one FAQPage block');
  assert.deepEqual(blocks[0].mainEntity, [
    { '@type': 'Question', name: 'Do you deliver?', acceptedAnswer: { '@type': 'Answer', text: 'Yes, within ten miles of the shop.' } },
    { '@type': 'Question', name: 'Can I order a cake?', acceptedAnswer: { '@type': 'Answer', text: 'Yes, with two days of notice.' } },
  ]);
});

test('B6 ALLOW: a site storing no lifecycle state (the existing fleet, the live default of isDemoSite) serves it too', async () => {
  const { blocks } = await faqBlocks(undefined);
  assert.equal(blocks.length, 1);
});

test('B6 REFUSE: a demo site serves none, and neither does a state that is not exactly live', async () => {
  for (const state of ['demo', 'LIVE', null]) {
    const { html, blocks } = await faqBlocks(state);
    assert.ok(html.includes('Do you deliver?'), `control (${String(state)}): the section still draws`);
    assert.equal(blocks.length, 0, `no FAQPage block for lifecycleState ${String(state)}`);
  }
});
