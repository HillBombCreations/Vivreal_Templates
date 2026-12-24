/**
 * One main area on every page, and "Skip to content" as the first thing the keyboard reaches (ACC-9),
 * read from the page itself: the real layout, route, header, body and footer of each route file, drawn
 * whole by React's own server renderer over an invented site. Only the network and what plain node cannot
 * run are replaced (`testSupport/pageRouteLoader.mjs`).
 *
 * The contract is the engine's from 1.111.0: this repo draws the main area (`components/PageMain`), the
 * engine draws none. The installed engine still draws its own on the pages in `WAITS_FOR_ENGINE`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { register } from 'node:module';
import { join, sep } from 'node:path';
import { text } from 'node:stream/consumers';
import { after, before, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ElementType, ReactElement } from 'react';
import type { PageConfig } from '@hillbombcreations/site-renderer';
import { giveSite } from './testSupport/giveSite.ts';
import { VIVREAL_MARKETING_SITE_ID } from './lib/domains/publicSearch.ts';

register(new URL('./testSupport/pageRouteLoader.mjs', import.meta.url).href);

const APP = join(process.cwd(), 'src/app');
const SR = 'sr/[site]/[v]';

/* ------------------------------------------------------------------ the invented site */

const COLLECTION = 'b2'.repeat(12);
const ITEM = 'c3'.repeat(12);
/** The address the site gives the item: its title and the end of its id (`lib/detail/readableSegment.ts`). */
const ITEM_SEGMENT = 'first-thing-c3c3c3';
const record = {
  _id: ITEM,
  refID: COLLECTION,
  objectValue: { title: 'First thing', name: 'First thing', description: 'About it.', price: '12', date: '2099-05-01' },
};
/** A product of the shop's payments provider, which the page's own list does not hold. */
const PRODUCT = 'd4'.repeat(12);
const product = { _id: PRODUCT, objectValue: { name: 'Mug', price: '12', default_price: 'price_1', description: 'A mug.' } };

type Page = Record<string, unknown>;
const page = (format: string, extra: Page = {}): Page => ({
  name: 'Things',
  slug: 'things',
  format,
  collectionId: COLLECTION,
  collections: [{ collectionId: COLLECTION, role: 'primary' }],
  labels: { title: 'Things' },
  ...extra,
});
const PALETTE = { surface: '#223344', textPrimary: '#ffffff' };

let siteAnswer: Record<string, unknown> = {};
Object.assign(globalThis, {
  __pageRouteApi: (path: string) => {
    if (path.startsWith('/tenant/siteDetails')) return siteAnswer;
    if (path.startsWith('/tenant/collectionObjects')) return { items: [record], totalCount: 1 };
    if (path.startsWith('/tenant/integrationObjects')) return { items: [product], totalCount: 1 };
    return undefined;
  },
});

/* ------------------------------------------------------------------ the pages */

interface Case {
  /** The route file under `src/app`. */
  file: string;
  params?: Record<string, unknown>;
  pages?: Page[];
  /** More of the site's answer. */
  site?: Record<string, unknown>;
  siteId?: string;
  /** A page that is its own document: no site layout, no header and no footer. */
  alone?: true;
  error?: unknown;
  /** Words only this branch of the route draws. */
  says?: string;
}
const HOME = `${SR}/page.tsx`;
const SLUG = `${SR}/[slug]/page.tsx`;
const ITEM_PAGE = `${SR}/[slug]/[itemId]/page.tsx`;
const slug = { slug: 'things' };
const byId = { slug: 'things', itemId: ITEM };
const byTitle = { slug: 'things', itemId: ITEM_SEGMENT };
const detailPage = { itemCollectionId: COLLECTION };
const menuBlocks = [
  { type: { kind: 'page-template', dispatchId: 'menu' }, config: { bindings: [{ collectionId: COLLECTION, sectionConfig: { menuRole: 'items' } }] } },
];

/** Every format the `[slug]` route draws, read from the route, so a new one is drawn here too. */
const FORMATS = (() => {
  const source = readFileSync(join(APP, SLUG), 'utf8');
  const start = source.indexOf('const COMPOSE_FORMATS = new Set');
  const list = source.slice(start, source.indexOf(']);', start)).replace(/\/\/.*$/gm, '');
  return [...list.matchAll(/["']([a-z-]+)["']/g)].map((m) => m[1]);
})();

const CASES: Record<string, Case> = {
  'home': { file: HOME, pages: [page('home', { name: 'home', slug: 'home' })] },
  'home, nothing built yet': { file: HOME, pages: [] },
  ...Object.fromEntries(FORMATS.map((f) => [`page: ${f}`, { file: SLUG, params: slug, pages: [page(f)] }])),
  'page with its own colours': { file: SLUG, params: slug, pages: [page('list', { palette: PALETTE })] },
  'page with a query': { file: `${SR}/~q/[slug]/page.tsx`, params: slug, pages: [page('list')] },
  'page inside a page': { file: ITEM_PAGE, params: { slug: 'things', itemId: 'deep' }, pages: [page('list', { slug: 'things/deep' })] },
  'page inside a page, with its own colours': {
    file: ITEM_PAGE,
    params: { slug: 'things', itemId: 'deep' },
    pages: [page('list', { slug: 'things/deep', palette: PALETTE })],
  },
  'item: show': { file: ITEM_PAGE, params: byTitle, pages: [page('shows')] },
  'item: person': { file: ITEM_PAGE, params: byTitle, pages: [page('team')] },
  'item: shop product': { file: ITEM_PAGE, params: { slug: 'things', itemId: PRODUCT }, pages: [page('products')], says: 'Mug' },
  'item: product from a list': { file: ITEM_PAGE, params: byId, pages: [page('products', { detailPage })], says: 'First thing' },
  'item: post': { file: ITEM_PAGE, params: byId, pages: [page('list', { detailPage })] },
  'item: dish': { file: ITEM_PAGE, params: byId, pages: [page('menu', { blocks: menuBlocks })] },
  'item with a query': { file: `${SR}/~q/[slug]/[itemId]/page.tsx`, params: byTitle, pages: [page('shows')] },
  'item of a page inside a page': {
    file: `${SR}/[...segments]/page.tsx`,
    params: { segments: ['things', 'deep', ITEM] },
    pages: [page('list', { slug: 'things/deep', detailPage })],
  },
  'booking form': { file: `${SR}/book/page.tsx`, pages: [], site: { booking: { mode: 'request' } } },
  'the shop\'s own booking page': { file: `${SR}/book/page.tsx`, pages: [page('list', { slug: 'book' })] },
  'a customer\'s booking': { file: `${SR}/booking/manage/page.tsx`, pages: [] },
  'the web address search': { file: `${SR}/domains/page.tsx`, pages: [], siteId: VIVREAL_MARKETING_SITE_ID },
  'no such page': { file: `${SR}/not-found.tsx`, pages: [] },
  'no such site': { file: 'not-found.tsx', alone: true },
  'a parked address': { file: 'pk/[host]/page.tsx', params: { host: 'parked.example' }, alone: true },
  'an error': { file: 'error.tsx', error: new Error('x'), alone: true },
  'an error, whole page': { file: 'global-error.tsx', error: new Error('x'), alone: true },
  'a site past its limit': { file: 'error.tsx', error: { status: 402 }, alone: true },
};

/**
 * Pages where the INSTALLED engine draws a main area of its own inside this repo's. Empty this list in
 * the change that installs 1.111.0: a page on it that has one main area fails.
 */
const WAITS_FOR_ENGINE = new Set<string>([
  'page: static',
  'page: shows',
  'page: team',
  'page: checkout-cancel',
  'page: schedule',
  'page: menu',
  'page: collection-list',
]);

/* ------------------------------------------------------------------ reading a drawn page */

interface Node {
  /** The element's tag, or `#text` for words. */
  tag: string;
  attrs: Record<string, string>;
  text: string;
  /** The open elements around it, outermost first. */
  inside: Node[];
}
const VOID = new Set('area base br col embed hr img input link meta source track wbr'.split(' '));

/** Every element and every run of words of `html`, in order. React escapes `>` in an attribute, so a tag ends at its `>`. */
function readPage(html: string): Node[] {
  const plain = html.replace(/<!--[^]*?-->|<!doctype[^>]*>/gi, '').replace(/<(script|style)\b[^>]*>[^]*?<\/\1>/g, '');
  const open: Node[] = [];
  const all: Node[] = [];
  for (const [, words, close, tag, rest] of plain.matchAll(/([^<]+)|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g)) {
    if (words !== undefined) {
      if (words.trim()) all.push({ tag: '#text', attrs: {}, text: words.trim(), inside: [...open] });
    } else if (close) {
      assert.equal(open.pop()?.tag, tag, 'the page closes what it opens');
    } else {
      const attrs = Object.fromEntries([...rest.matchAll(/([a-zA-Z:-]+)(?:="([^"]*)")?/g)].map((m) => [m[1].toLowerCase(), m[2] ?? '']));
      const node = { tag, attrs, text: '', inside: [...open] };
      all.push(node);
      if (!VOID.has(tag) && !rest.endsWith('/')) open.push(node);
    }
  }
  assert.deepEqual(open, [], 'the page closes what it opens');
  return all;
}

const mains = (nodes: Node[]) => nodes.filter((n) => n.tag === 'main' || n.attrs.role === 'main');
const DRAWN = new Set('#text a button img input select svg textarea video'.split(' '));
/** Words, a picture, a control, or a box that says it is still loading (a customer's booking is read in the browser). */
const draws = (n: Node): boolean => DRAWN.has(n.tag) || n.attrs['aria-busy'] === 'true';

/** What is wrong with a page's areas, in words. Empty when nothing is. */
function areaFaults(html: string): string[] {
  const nodes = readPage(html);
  const [main, ...more] = mains(nodes);
  if (!main) return ['no main area'];
  const faults = more.length ? [`${more.length + 1} main areas`] : [];
  if (main.attrs.id !== 'main-content') faults.push('the skip link cannot find the main area');
  if ('tabindex' in main.attrs) faults.push('every press on the page focuses the main area');
  const header = nodes.find((n) => n.attrs['data-chrome'] === 'navbar');
  const footer = nodes.find((n) => n.attrs['data-chrome'] === 'footer');
  if (!header || !footer) return [...faults, 'no header or no footer'];
  if (header.inside.includes(main) || footer.inside.includes(main)) return [...faults, 'the header or the footer is inside the main area'];
  const body = nodes.slice(nodes.indexOf(header) + 1, nodes.indexOf(footer)).filter((n) => !n.inside.includes(header));
  const drawn = body.filter(draws);
  if (!drawn.length) faults.push('the page draws nothing');
  const stray = drawn.filter((n) => !n.inside.includes(main));
  if (stray.length) faults.push(`outside the main area: ${stray.map((n) => n.text || n.tag).join(', ')}`);
  return faults;
}

/** What the keyboard stops at: a control or a link that is not switched off, or a box made a stop. */
function isStop({ tag, attrs, inside }: Node): boolean {
  if ('disabled' in attrs || attrs.type === 'hidden' || inside.some((n) => 'inert' in n.attrs || 'hidden' in n.attrs)) return false;
  if ('tabindex' in attrs) return Number(attrs.tabindex) >= 0;
  return tag === 'a' ? 'href' in attrs : ['button', 'iframe', 'input', 'select', 'summary', 'textarea'].includes(tag);
}
const skipLinks = (nodes: Node[]) => nodes.filter((n) => n.tag === 'a' && n.attrs.href === '#main-content');

/** What is wrong with a page's way past the header, in words. Empty when nothing is. */
function skipFaults(html: string): string[] {
  const nodes = readPage(html);
  const [link, ...more] = skipLinks(nodes);
  if (!link || more.length) return [`${more.length + (link ? 1 : 0)} links to the main area`];
  const faults: string[] = [];
  const stops = nodes.filter(isStop);
  if (stops[0] !== link) faults.push(`the keyboard reaches <${stops[0].tag}> first`);
  if (stops.some((n) => Number(n.attrs.tabindex) > 0)) faults.push('a stop with a positive tabindex goes ahead of it');
  const words = nodes.filter((n) => n.tag === '#text' && n.inside.includes(link)).map((n) => n.text).join(' ');
  if (words !== 'Skip to content') faults.push(`the link says "${words}"`);
  return faults;
}

/* ------------------------------------------------------------------ drawing one */

let draw: (one: Case) => Promise<string>;
before(async () => {
  const { createElement } = await import('react');
  type Part = [ElementType, Record<string, unknown>];
  const { prerenderToNodeStream } = await import('react-dom/static');
  const { PathnameContext, SearchParamsContext } = await import('next/dist/shared/lib/hooks-client-context.shared-runtime.js');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime.js');
  const { getSiteResolver } = await import('./lib/hosting/resolver.ts');
  const { defaultBlocksForFormat } = await import('@hillbombcreations/site-renderer');
  const layout = await import(`./app/${SR}/layout.tsx`);
  const router = { push() {}, replace() {}, prefetch() {}, refresh() {}, back() {}, forward() {} };
  mock.method(getSiteResolver(), 'peekParked', () => ({ businessName: 'Shop', accent: null }));
  // The sections a new page of each type is stored with, so every page draws its real body.
  const stored = (pages: Page[] = []) => {
    const all = pages as unknown as PageConfig[];
    return all.map((p) => ({ blocks: defaultBlocksForFormat(p.format, p, all), ...p }));
  };
  draw = async (one) => {
    const site = giveSite(mock, { siteId: one.siteId });
    siteAnswer = {
      siteDetails: { schema: {}, values: { primary: '#335577' } },
      name: 'Shop',
      domainName: 'shop.example',
      businessInfo: { name: 'Shop' },
      pages: stored(one.pages),
      ...one.site,
    };
    const params = Promise.resolve({ site: site.siteId, v: site.version, ...one.params });
    const route = await import(`./app/${one.file}`);
    const drawn = createElement(route.default, { params, searchParams: Promise.resolve({}), error: one.error });
    const parts: Part[] = [
      [AppRouterContext.Provider, { value: router }],
      [PathnameContext.Provider, { value: '/things' }],
      [SearchParamsContext.Provider, { value: new URLSearchParams() }],
      ...(one.alone ? [] : [[layout.default, { params }] as Part]),
    ];
    const tree = parts.reduceRight<ReactElement>((child, [part, props]) => createElement(part, props, child), drawn);
    const failures: unknown[] = [];
    // One huge chunk, so React sends every part of the page in its place.
    const { prelude } = await prerenderToNodeStream(tree, { progressiveChunkSize: Infinity, onError: (e) => void failures.push(e) });
    const html = await text(prelude);
    if (failures.length) throw failures[0];
    return html;
  };
});
after(() => mock.restoreAll());

/** Each page is drawn once, for every check that reads it. */
const drawnPages = new Map<string, Promise<string>>();
const drawnPage = (name: string): Promise<string> => {
  if (!drawnPages.has(name)) drawnPages.set(name, draw(CASES[name]));
  return drawnPages.get(name)!;
};

/* ------------------------------------------------------------------ the checks */

test('[A11Y-1 control] every page file of the app has a page drawn here', () => {
  const files = readdirSync(APP, { recursive: true, encoding: 'utf8' })
    .map((f) => f.split(sep).join('/'))
    .filter((f) => /(^|\/)(page|not-found|error|global-error)\.tsx$/.test(f));
  assert.deepEqual([...new Set(Object.values(CASES).map((c) => c.file))].sort(), files.sort());
  assert.ok(FORMATS.includes('static') && FORMATS.includes('links'), 'the first and the last format were read');
  assert.deepEqual([...WAITS_FOR_ENGINE].filter((name) => !(name in CASES)), []);
});

for (const [name, one] of Object.entries(CASES)) {
  if (one.alone) {
    test(`[A11Y-1 ALLOW] ${name}: one main area, and with no header nothing to skip`, async () => {
      const nodes = readPage(await drawnPage(name));
      assert.equal(mains(nodes).length, 1);
      assert.equal(skipLinks(nodes).length, 0);
    });
  } else {
    test(`[A11Y-1 ALLOW] ${name}: one main area, between the header and the footer`, async () => {
      const html = await drawnPage(name);
      assert.ok(html.includes(one.says ?? ''), 'the case draws its own branch of the route');
      assert.deepEqual(areaFaults(html), WAITS_FOR_ENGINE.has(name) ? ['2 main areas'] : []);
    });
    test(`[A11Y-2 ALLOW] ${name}: "Skip to content" is the first stop`, async () => {
      assert.deepEqual(skipFaults(await drawnPage(name)), []);
    });
  }
}

test('[A11Y-1 REFUSE] the check names each way a page can miss', () => {
  const header = '<header data-chrome="navbar"><a href="/">Shop</a></header><div aria-hidden="true"></div>';
  const footer = '<footer data-chrome="footer">Shop</footer>';
  const main = (inner: string) => `<main id="main-content">${inner}</main>`;
  assert.deepEqual(areaFaults(`${header}${main('<h1>Hi</h1>')}${footer}`), []);
  assert.deepEqual(areaFaults(`${header}<h1>Hi</h1>${footer}`), ['no main area']);
  assert.deepEqual(areaFaults(`${header}${main('<main>Hi</main>')}${footer}`), ['2 main areas']);
  assert.deepEqual(areaFaults(`${header}${main('<div role="main">Hi</div>')}${footer}`), ['2 main areas']);
  assert.deepEqual(areaFaults(`${header}<main>Hi</main>${footer}`), ['the skip link cannot find the main area']);
  assert.deepEqual(areaFaults(`${header}<main id="main-content" tabindex="-1">Hi</main>${footer}`), ['every press on the page focuses the main area']);
  assert.deepEqual(areaFaults(main(`${header}Hi${footer}`)), ['the header or the footer is inside the main area']);
  assert.deepEqual(areaFaults(`${header}<h1>Hi</h1><img src="/x"/>${main('More')}${footer}`), ['outside the main area: Hi, img']);
  assert.deepEqual(areaFaults(`${header}${main('<div></div>')}${footer}`), ['the page draws nothing']);
  assert.deepEqual(areaFaults(`${header}${main('<div aria-busy="true"></div>')}${footer}`), []);
  assert.deepEqual(areaFaults(`${header}${main('Hi')}`), ['no header or no footer']);
});

test('[A11Y-2 REFUSE] the check names each way the skip link can miss', () => {
  const skip = '<a href="#main-content">Skip to content</a>';
  const rest = '<header><a href="/">Shop</a></header><main id="main-content"><button>Buy</button></main>';
  assert.deepEqual(skipFaults(`<div role="region" tabindex="-1"></div>${skip}${rest}`), []);
  assert.deepEqual(skipFaults(`<button disabled="">x</button><div hidden=""><a href="/x">x</a></div>${skip}${rest}`), []);
  assert.deepEqual(skipFaults(rest), ['0 links to the main area']);
  assert.deepEqual(skipFaults(`${skip}${skip}${rest}`), ['2 links to the main area']);
  assert.deepEqual(skipFaults(`<a href="#top">Skip to content</a>${rest}`), ['0 links to the main area']);
  assert.deepEqual(skipFaults(`${rest}${skip}`), ['the keyboard reaches <a> first']);
  assert.deepEqual(skipFaults(`<div tabindex="0"></div>${skip}${rest}`), ['the keyboard reaches <div> first']);
  assert.deepEqual(skipFaults(`${skip}<div tabindex="2"></div>${rest}`), ['a stop with a positive tabindex goes ahead of it']);
  assert.deepEqual(skipFaults(`<a href="#main-content">Skip</a>${rest}`), ['the link says "Skip"']);
});

/** Does `act` over a stand-in page, and tells what it did there, in order. */
function onPage(area: boolean, act: (did: string[]) => void): { did: string[]; leave: () => void } {
  const did: string[] = [];
  let leave = () => {};
  const main = {
    set tabIndex(n: number) { did.push(`tabindex ${n}`); },
    removeAttribute: (name: string) => did.push(`no ${name}`),
    addEventListener: (type: string, then: () => void, options: unknown) => {
      if (type === 'blur' && JSON.stringify(options) === '{"once":true}') leave = then;
    },
    focus: (options: unknown) => did.push(`focus ${JSON.stringify(options)}`),
    scrollIntoView: () => did.push('scroll'),
  };
  Object.assign(globalThis, { document: { getElementById: (id: string) => (area && id === 'main-content' ? main : null) } });
  try {
    act(did);
  } finally {
    Reflect.deleteProperty(globalThis, 'document');
  }
  return { did, leave: () => leave() };
}

/** Presses the real link. */
async function press(area: boolean): Promise<{ did: string[]; leave: () => void }> {
  const { default: SkipLink } = await import('./components/SkipLink.tsx');
  return onPage(area, (did) => SkipLink().props.onClick({ preventDefault: () => did.push('own jump') }));
}

test('[A11Y-2 ALLOW] pressing the link puts the focus in the main area, which lets go of it afterwards', async () => {
  const { did, leave } = await press(true);
  assert.deepEqual(did, ['tabindex -1', 'focus {"preventScroll":true}', 'own jump', 'scroll']);
  leave();
  assert.equal(did.at(-1), 'no tabindex');
});

test('[A11Y-2 REFUSE] with no main area on the page the link stays a plain link', async () => {
  assert.deepEqual((await press(false)).did, []);
});

test('[A11Y ACC-5 ALLOW] a control that goes away hands the focus to the main area by the same step, and the page stays where it is', async () => {
  const { focusMain } = await import('./lib/focusMain.ts');
  const { did, leave } = onPage(true, () => void focusMain());
  assert.deepEqual(did, ['tabindex -1', 'focus {"preventScroll":true}']);
  leave();
  assert.equal(did.at(-1), 'no tabindex');
  assert.match(readFileSync(join(process.cwd(), 'src/components/SkipLink.tsx'), 'utf8'), /const main = focusMain\(\);/, 'one way to do it');
});

test('[A11Y ACC-5 REFUSE] on a page with no main area it does nothing', async () => {
  const { focusMain } = await import('./lib/focusMain.ts');
  assert.deepEqual(onPage(false, () => void focusMain()).did, []);
});

test('[A11Y-2 control] the shared stylesheet hides the link until it has the focus', () => {
  const css = readFileSync(join(process.cwd(), 'src/styles/globals.css'), 'utf8');
  assert.match(css, /\n\.skip-link:not\(:focus\) \{\s*clip-path: inset\(100%\);/);
});
