/**
 * On a page with a colour treatment or a chosen page background, the title band sits inside the treated area
 * (renderer #140 review N1).
 *
 * `composePage` paints the treatment on its page wrapper, and the Studio draws the band inside that wrapper
 * (`options.titleBand`). This app mounts the band in its own shell, outside the wrapper (`renderComposedPage.tsx`), so
 * the shell wraps the band and the body in one element carrying the engine's own `pageWrapperStyle` (1.111.0). Until
 * then it was a hand copy, which could not follow the engine once it judges the words on the painted colour.
 *
 * Everything below runs the REAL installed renderer (by path: the package entry imports `next/link`, which plain Node
 * cannot load), no stubs. The shell's own JSX is pinned from source in `titleBandAdoption.test.ts`, and `shell()` below
 * builds the same tree from the same parts.
 *
 * The three treatments are the Studio's stored values, the ones the renderer's own `pagePaletteSurface.test.tsx` uses
 * (portal `PAGE_PALETTE_PRESETS`, ids `accent-washed`, `quiet`, `inverted`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as composition from '../../node_modules/@hillbombcreations/site-renderer/dist/composition/composePage.js';
import { TitleBand } from '../../node_modules/@hillbombcreations/site-renderer/dist/composition/titleBand.js';
import { pageWrapperStyle } from '../../node_modules/@hillbombcreations/site-renderer/dist/composition/pageGround.js';
import { SiteRendererProvider } from '../../node_modules/@hillbombcreations/site-renderer/dist/context/SiteRendererContext.js';

type RendererPage = Parameters<typeof composition.composePage>[0]['page'];
type Palette = NonNullable<RendererPage['palette']>;

const SITE = {
  name: 'Fixture Bakery',
  pages: {},
  pageConfigs: [],
  primary: '#b02248',
  secondary: '#3a5a40',
  hover: '#8e1b3a',
  surface: '#fffcf5',
  'surface-alt': '#f3eee4',
  'text-primary': '#1f1a17',
  'text-secondary': '#5c534d',
  'text-inverse': '#ffffff',
};
type Site = Partial<typeof SITE>;

/** The sites the words are judged on: one that reads, a pale brand, a dark one, and one with no palette at all. */
const SITES: Record<string, Site> = {
  reads: SITE,
  'pale brand': { ...SITE, primary: '#ffd9a0', secondary: '#cfe8d5', hover: '#ffc46b' },
  dark: { ...SITE, primary: '#ffb86b', surface: '#14110f', 'surface-alt': '#221d1a', 'text-primary': '#f6efe8', 'text-secondary': '#c9beb4', 'text-inverse': '#14110f' },
  'no palette': { name: SITE.name, pages: {}, pageConfigs: [] },
};

const TINTED: Palette = {
  surface: 'color-mix(in oklab, var(--primary) 8%, var(--surface))',
  'surface-alt': 'color-mix(in oklab, var(--primary) 14%, var(--surface))',
};
const SOFTER: Palette = { surface: 'var(--surface-alt)', 'surface-alt': 'var(--surface)' };
const FLIPPED: Palette = {
  surface: 'var(--text-primary)',
  'surface-alt': 'var(--text-primary)',
  'text-primary': 'var(--text-inverse)',
  'text-secondary': 'var(--text-inverse)',
  'text-inverse': 'var(--text-primary)',
};

/** A titled standard page with one Policy text section, which paints no background of its own. */
function bandPage(extra: Record<string, unknown> = {}): RendererPage {
  return {
    name: 'Our story',
    slug: 'our-story',
    format: 'standard',
    collectionId: null,
    labels: { title: 'Our story', subtitle: 'Since 1998' },
    blocks: [{ id: 'policy', type: { kind: 'static', dispatchId: 'static' }, order: 0, enabled: true, config: {} }],
    ...extra,
  } as unknown as RendererPage; // a Blank page holding one section, built inline in the stored shape
}

function compose(page: RendererPage, options: Record<string, unknown>, site: Site): ReactNode {
  return composition.composePage({
    page,
    pages: [page],
    data: { siteData: site, getItems: () => [], getIntegrationItems: () => [] },
    options,
    isHome: false,
  } as unknown as Parameters<typeof composition.composePage>[0]); // the fixture site carries only the colour tokens
}

const html = (node: ReactNode) => renderToStaticMarkup(createElement(SiteRendererProvider, null, node));

/** What the Studio draws: the band inside composePage's wrapper. */
const studio = (page: RendererPage, site: Site = SITE) => html(compose(page, { mode: 'preview', titleBand: true }, site));

/** The body this app streams in: composePage live, its sr-only title suppressed because the shell owns the band. */
const liveBody = (page: RendererPage, site: Site = SITE) => compose(page, { mode: 'live', suppressSrTitle: true }, site);

/** This app's shell around the band and the body, as `renderComposedPage` builds it. */
function shell(page: RendererPage, site: Site = SITE): string {
  const style = pageWrapperStyle(page, site);
  const band = TitleBand({ page });
  const body = liveBody(page, site);
  return html(style ? createElement('div', { style }, band, body) : createElement(Fragment, null, band, body));
}

/** The style attribute of the first tag, or null when it carries none. */
function firstTagStyle(markup: string): string | null {
  const tag = /^<div[^>]*>/.exec(markup);
  assert.ok(tag, `expected a div first: ${markup.slice(0, 120)}`);
  return /\sstyle="([^"]*)"/.exec(tag[0])?.[1] ?? null;
}

/** Every treatment and background combination the Studio can store, plus the shapes a round trip leaves. */
const MATRIX: Array<[string, Record<string, unknown>]> = [
  ['no treatment', {}],
  ['"Same as your site" after a round trip (empty palette)', { palette: {} }],
  ['unreadable palette values', { palette: { surface: 'not-a-colour', primary: 'url(x)' } }],
  ['Tinted', { palette: TINTED }],
  ['Softer', { palette: SOFTER }],
  ['Flipped colors', { palette: FLIPPED }],
  ['main colour only', { palette: { primary: '#2255aa' } }],
  ['a kit literal palette', { palette: { surface: '#f7dede', 'surface-alt': '#f2cccc', 'text-primary': '#26268f' } }],
  ['background surface', { background: 'surface' }],
  ['background surface-alt', { background: 'surface-alt' }],
  ['background primary', { background: 'primary' }],
  ['background secondary', { background: 'secondary' }],
  ['an unknown background', { background: 'dark' }],
  ['Tinted on surface-alt', { palette: TINTED, background: 'surface-alt' }],
  ['Flipped colors on primary', { palette: FLIPPED, background: 'primary' }],
  ['a kit literal palette on surface', { palette: { surface: '#f7dede', 'text-primary': '#26268f' }, background: 'surface' }],
];

test('[N1 PARITY] the shell is painted exactly as the Studio page, for every treatment, background and site', () => {
  for (const [site, colours] of Object.entries(SITES)) {
    let styled = 0;
    for (const [name, extra] of MATRIX) {
      const page = bandPage(extra);
      const painted = firstTagStyle(studio(page, colours));
      if (painted === null) {
        assert.equal(pageWrapperStyle(page, colours), undefined, `${site}, ${name}: the shell adds an element the Studio does not`);
        continue;
      }
      styled += 1;
      assert.equal(firstTagStyle(shell(page, colours)), painted, `${site}, ${name}: the shell differs from composePage's wrapper`);
    }
    // Both arms are exercised, so the equality cannot pass on all-absent. Four rows paint nothing (none, empty,
    // unreadable, an unknown background). A site with no palette also has no colour of its own for the six rows that
    // name one: Tinted, Softer, Flipped (twice), and the main and second colour as a background.
    assert.equal(styled, MATRIX.length - (site === 'no palette' ? 10 : 4), site);
  }
});

test('[A11Y-8 REFUSE] on a pale brand colour the band title is never the white that does not read there', () => {
  const page = bandPage({ background: 'primary' });
  const words = (site: Site) => /(?:^|;)--text-primary:([^;]+)/.exec(firstTagStyle(shell(page, site)) ?? '')?.[1];
  assert.equal(words(SITES['pale brand']), SITE['text-primary'], 'the title takes the site text colour, which reads');
  assert.equal(words(SITE), 'var(--text-inverse, #ffffff)', 'ALLOW: where white reads it stays');
});

test('[N1 REFUSE] a treated page never leaves its title band outside the treated area', () => {
  for (const [name, palette] of [['Tinted', TINTED], ['Softer', SOFTER], ['Flipped colors', FLIPPED]] as const) {
    const page = bandPage({ palette });
    const studioHtml = studio(page);
    const shellHtml = shell(page);
    const painted = firstTagStyle(studioHtml);
    assert.ok(painted?.includes('background-color:var(--surface)'), `${name}: control, the renderer paints the treated page`);
    assert.ok(studioHtml.indexOf('Our story</h1>') > 0, `${name}: control, the Studio draws the band inside its wrapper`);

    // The shell opens with one element painted exactly as the Studio's page...
    assert.equal(firstTagStyle(shellHtml), painted, `${name}: the band is not on the treated surface`);
    // ...and it holds the band and the whole body: it closes last.
    const band = shellHtml.indexOf('Our story</h1>');
    const bodyWrapper = shellHtml.indexOf('<div class="pb-16 md:pb-24"');
    assert.ok(band > 0 && bodyWrapper > band, `${name}: the band and the body are not both inside the treated element`);
    assert.ok(shellHtml.endsWith('</div></div>'), `${name}: the treated element does not close after the body`);
    // The body behind the band and the body below it are the same treatment.
    assert.equal(firstTagStyle(shellHtml.slice(bodyWrapper)), painted, `${name}: the band and the body read different surfaces`);
  }
});

test('[N1 ALLOW] an untreated band page keeps its bytes: no element added', () => {
  const page = bandPage();
  assert.equal(pageWrapperStyle(page, SITE), undefined);
  const before = renderToStaticMarkup(TitleBand({ page })) + html(liveBody(page));
  assert.ok(before.startsWith('<div class="content-grid pt-28 pb-0" style="padding-top:max(7rem, var(--vr-header-clear, 0px))">'), 'control: the band renders first');
  assert.equal(shell(page), before);
  // A round-trip empty palette and a palette with nothing readable are untreated too.
  assert.equal(pageWrapperStyle(bandPage({ palette: {} }), SITE), undefined);
  assert.equal(pageWrapperStyle(bandPage({ palette: { surface: 'not-a-colour' } }), SITE), undefined);
});

test('[N1 ALLOW] a chosen page background puts the band on that background, as the Studio does', () => {
  const page = bandPage({ background: 'primary' });
  const style = firstTagStyle(shell(page));
  // Engine 1.112.0 writes the engine's own default beside the site's colour, so a site that stored none still paints one.
  assert.ok(style?.includes('background-color:var(--primary, #365b99)'), `the band is not on the chosen background: ${style}`);
  assert.ok(style?.includes('--text-primary:var(--text-inverse, #ffffff)'), 'the band title does not read the inverse ink on an accent page');
});

test('[N1 ALLOW] a treatment that keeps the page surface rebases the band\'s colours and paints nothing new', () => {
  const style = firstTagStyle(shell(bandPage({ palette: { primary: '#2255aa' } })));
  assert.ok(style?.includes('--primary:#2255aa'), `control: the main colour override is applied: ${style}`);
  assert.ok(!/(^|;)(background-color|color):/.test(style ?? ''), `painted a surface the treatment never set: ${style}`);
});
