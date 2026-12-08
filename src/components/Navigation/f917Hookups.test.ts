import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { stripComments } from '../../lib/source/stripComments.ts';

/**
 * Release E, F917 hookups (the Fernlowe counselling kit, engine 1.104.0): the engine's header draws a
 * second line under the business name (`brandSubline`, `brandSublineHref`) and the new-client status
 * (`availability`, resolved with `booking`), and its columns footer draws the practice facts (`facts`).
 * The site read carries all of them (`navigation.brand`, `availability`, `booking`, `footer`), but the
 * engine reads them only as props, so Templates' header and footer pass each one. Absent means null,
 * and null draws byte-identical to a site that never set them.
 *
 * The engine's real header and footer are rendered (their dist modules by path, as
 * navbarCurrentPage.test.ts does); Templates' two server components are read as source for the wiring.
 */

const ENGINE = '../../../node_modules/@hillbombcreations/site-renderer/dist';
const NAV = [
  { name: 'Home', slug: '', path: '/' },
  { name: 'Book', slug: 'book', path: '/book' },
];

async function render(module: string, props: Record<string, unknown>): Promise<string> {
  const mod = (await import(`${ENGINE}/chrome/${module}.js`)) as { default: ComponentType<Record<string, unknown>> }; // a dist leaf: its prop types are not resolved by path
  const { SiteRendererProvider } = (await import(`${ENGINE}/context/SiteRendererContext.js`)) as { SiteRendererProvider: ComponentType<{ children?: unknown }> }; // the same
  return renderToStaticMarkup(createElement(SiteRendererProvider, null, createElement(mod.default, props)));
}

const header = (extra: Record<string, unknown>) => render('Navbar', { siteName: 'Fernlowe Practice', navItems: NAV, ...extra });
const footer = (extra: Record<string, unknown>) => render('Footer', { siteName: 'Fernlowe Practice', navItems: NAV, ...extra });

const NAVBAR = stripComments(readFileSync(new URL('./Navbar.tsx', import.meta.url), 'utf8'));
const FOOTER = stripComments(readFileSync(new URL('../Footer/index.tsx', import.meta.url), 'utf8'));

test('F917 ALLOW: the header draws the second line and its link, the footer draws the facts', async () => {
  const html = await header({ brandSubline: 'Licensed counsellor', brandSublineHref: 'tel:+15555550100' });
  assert.match(html, /Licensed counsellor/);
  assert.match(html, /href="tel:\+15555550100"/);
  const foot = await footer({ facts: [{ label: 'Serving', value: 'Portland and online' }] });
  assert.match(foot, /Portland and online/);
});

test('F917 ALLOW: a closed new-client status draws in the header', async () => {
  const base = await header({ availability: null, booking: null });
  const closed = await header({ availability: { state: 'closed' }, booking: { mode: 'request' } });
  assert.notEqual(closed, base, 'the status changes the header');
});

test('F917 REFUSE: null for every hookup draws byte-identical to a site that never set them', async () => {
  assert.equal(
    await header({ brandSubline: null, brandSublineHref: null, availability: null, booking: null }),
    await header({}),
  );
  assert.equal(await footer({ facts: null }), await footer({}));
});

test('F917 REFUSE: an unsafe subline link is never drawn as a link', async () => {
  const html = await header({ brandSubline: 'Call us', brandSublineHref: 'javascript:alert(1)' });
  assert.match(html, /Call us/);
  assert.doesNotMatch(html, /javascript:/);
});

test('F917 wiring: the header and the footer pass each hookup from the site read, null when absent', () => {
  for (const [prop, read] of [
    ['brandSubline', 'siteData?.navigation?.brand?.subline ?? null'],
    ['brandSublineHref', 'siteData?.navigation?.brand?.sublineHref ?? null'],
    ['availability', 'siteData?.availability ?? null'],
    ['booking', 'siteData?.booking ?? null'],
  ]) {
    assert.ok(NAVBAR.includes(`${prop}={${read}}`), `Navbar passes ${prop}`);
  }
  assert.ok(FOOTER.includes('facts={siteData?.footer?.facts ?? null}'), 'Footer passes facts');
});
