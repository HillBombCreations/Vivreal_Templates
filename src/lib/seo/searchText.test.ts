/**
 * Release E, SEO-E's Templates half and TPL-WORDS (VP-E-4a): every default
 * title and summary comes from the engine's one builder, word for word as the
 * voice pass approved, and Templates keeps no second copy of the words.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SEARCH_TEXT_WORDS } from '@hillbombcreations/site-renderer/bindings';
import { CHECKOUT_RESULT_PAGES } from '../pages/builtInPages.ts';
import { homeSearchText, pageSearchText, siteSearchFacts } from './searchText.ts';
import { stripComments } from '../source/stripComments.ts';

const BUSINESS = { contactInfo: {}, name: 'Cobalt & Crumb', address: { city: 'Knoxville', state: 'TN' } };
const SRC = new URL('../../', import.meta.url);

test('TPL-WORDS ALLOW: the checkout pages are named as the voice pass approved, the same words as the engine titles them', () => {
  const names = Object.fromEntries(CHECKOUT_RESULT_PAGES.map((p) => [p.format, p.name]));
  assert.deepEqual(names, { 'checkout-success': 'Order confirmed', 'checkout-cancel': 'Checkout canceled' });
  for (const [format, name] of Object.entries(names)) assert.equal(SEARCH_TEXT_WORDS.formatTitles[format], name, format);
  const facts = siteSearchFacts(BUSINESS, undefined);
  assert.equal(pageSearchText({ name: 'checkoutcancel', format: 'checkout-cancel', labels: {} }, 'checkoutcancel', facts).title, 'Checkout canceled | Cobalt & Crumb');
  assert.equal(pageSearchText({ name: 'checkoutsuccess', format: 'checkout-success', labels: {} }, 'checkoutsuccess', facts).title, 'Order confirmed | Cobalt & Crumb');
});

test('TPL-WORDS REFUSE: any other wording of a checkout page name fails the parity (control on the old words)', () => {
  for (const old of ['Checkout cancelled', 'Thanks for your order']) {
    assert.ok(!Object.values(SEARCH_TEXT_WORDS.formatTitles).includes(old), old);
  }
});

test('SEO-E ALLOW: the approved patterns, with and without a business kind', () => {
  const facts = siteSearchFacts(BUSINESS, undefined);
  assert.equal(pageSearchText({ name: 'Menu', format: 'menu', labels: {} }, 'menu', facts).description, 'Menu: Cobalt & Crumb in Knoxville, TN.');
  assert.equal(homeSearchText(undefined, facts).title, 'Cobalt & Crumb | Knoxville, TN');
  assert.equal(homeSearchText(undefined, facts).description, 'Cobalt & Crumb in Knoxville, TN.', 'no comma before "in"');
  const bakery = siteSearchFacts({ ...BUSINESS, businessType: 'bakery' }, undefined);
  assert.equal(pageSearchText({ name: 'Menu', format: 'menu', labels: {} }, 'menu', bakery).description, 'Menu: Cobalt & Crumb, a bakery in Knoxville, TN.');
  assert.equal(homeSearchText(undefined, bakery).description, 'Cobalt & Crumb, a bakery in Knoxville, TN.');
  const industry = siteSearchFacts(BUSINESS, undefined, { template: { industry: 'bakery' } });
  assert.equal(homeSearchText(undefined, industry).description, 'Cobalt & Crumb, a bakery in Knoxville, TN.', 'design 3.6: the template industry names the kind');
  const serving = siteSearchFacts({ contactInfo: {}, name: 'Cobalt & Crumb', serviceArea: ['Alcoa', 'Maryville', 'Knoxville'] }, undefined);
  assert.equal(pageSearchText({ name: 'Menu', format: 'menu', labels: {} }, 'menu', serving).description, 'Menu: Cobalt & Crumb, serving Alcoa, Maryville and Knoxville.');
  const about = pageSearchText({ name: "About Cobalt & Crumb", format: 'about', labels: {} }, 'about', facts);
  assert.equal(about.title, 'About Cobalt & Crumb', 'no repeated business name');
});

test('SEO-E REFUSE: the owner words win, utility pages get no generated summary, and no filler stands in for missing facts', () => {
  const facts = siteSearchFacts(BUSINESS, undefined);
  const own = pageSearchText({ name: 'Menu', format: 'menu', labels: {}, seo: { metaTitle: 'Our menu', metaDescription: 'Bread daily.' } }, 'menu', facts);
  assert.deepEqual(own, { title: 'Our menu', description: 'Bread daily.' });
  for (const slug of ['privacy', 'terms-of-service']) {
    assert.equal(pageSearchText({ name: 'Privacy', format: 'static', labels: {} }, slug, facts).description, undefined, slug);
  }
  const nowhere = siteSearchFacts({ contactInfo: {}, name: 'Cobalt & Crumb' }, undefined);
  assert.equal(homeSearchText(undefined, nowhere).description, undefined, 'the old "Welcome to ..." line is gone');
  assert.equal(pageSearchText({ name: 'Menu', format: 'menu', labels: {} }, 'menu', nowhere).description, undefined, 'never the title repeated');
  assert.equal('kind' in facts, false, 'no type and no industry: no kind');
});

const RETIRED = /pageMetaText|FORMAT_DEFAULT_TITLES|`Welcome to \$\{/;

/** Every .ts and .tsx file under src. */
function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sources(full);
    return /\.tsx?$/.test(e.name) ? [full] : [];
  });
}

test('SEO-E REFUSE: pageMetaText is retired; no source keeps its own copy of the words or imports it', () => {
  const files = sources(SRC.pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  assert.ok(files.length > 100, 'control: the scan reads the tree');
  const self = path.basename(new URL(import.meta.url).pathname);
  // Code only (comments may name the retired module): an import, the old title table, or the welcome filler.
  const hits = files.filter((f) => path.basename(f) !== self && RETIRED.test(stripComments(fs.readFileSync(f, 'utf8'))));
  assert.deepEqual(hits, []);
  assert.equal(fs.existsSync(new URL('./pageMetaText.ts', import.meta.url)), false);
  assert.ok(RETIRED.test('const d = `Welcome to ${name}. Discover`;') && RETIRED.test("import { pageMetaText } from './x';"), 'control: the pattern matches the retired code');
});
