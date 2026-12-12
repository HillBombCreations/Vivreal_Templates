import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { stripComments } from '../../lib/source/stripComments.ts';
import { publicPathname } from '../../lib/publicPath.ts';

/**
 * Release E, F937 (plan row 28), Templates' half: the site menu marks the page
 * the visitor is on. Engine 1.104.0 marks the menu link whose address is
 * `currentPath` (`aria-current="page"` and a visible mark, every layout) and
 * marks nothing for a path under `/sr/` or `/pk/`. So Templates hands the
 * header the PUBLIC path (`usePublicPathname()`), never the shared server's
 * internal path, which would mark nothing.
 *
 * The engine's real header is rendered (its dist module by path, as
 * navbarBrandName.test.ts does); the `.tsx` client bridge is read as source for
 * the one wiring line.
 */

const ENGINE = '../../../node_modules/@hillbombcreations/site-renderer/dist';
/** A made-up site id: the shared server's path carries a 24-hex id. */
const SITE = 'a'.repeat(24);
const NAV = [
  { name: 'Home', slug: '', path: '/' },
  { name: 'Book', slug: 'book', path: '/book' },
  { name: 'About', slug: 'about', path: '/about' },
];

async function headerHtml(currentPath: string | null): Promise<string> {
  const navbar = (await import(`${ENGINE}/chrome/Navbar.js`)) as { default: ComponentType<Record<string, unknown>> }; // a dist leaf: its prop types are not resolved by path
  const { SiteRendererProvider } = (await import(`${ENGINE}/context/SiteRendererContext.js`)) as { SiteRendererProvider: ComponentType<{ children?: unknown }> }; // the same
  return renderToStaticMarkup(createElement(SiteRendererProvider, null, createElement(navbar.default, { siteName: 'Shop', navItems: NAV, currentPath })));
}

/** Every href the header marks as the current page. */
const currentHrefs = (html: string): string[] =>
  [...html.matchAll(/<a\b[^>]*\baria-current="page"[^>]*>/g)].map((m) => /\bhref="([^"]*)"/.exec(m[0])?.[1] ?? '');

const BRIDGE = stripComments(readFileSync(new URL('./NavbarChrome.tsx', import.meta.url), 'utf8'));

test('F937 ALLOW: the public path of a page served under /sr/ marks its menu link, and only that one', async () => {
  const visitorPath = publicPathname(`/sr/${SITE}/42/book`);
  assert.equal(visitorPath, '/book', 'control: the helper takes the internal prefix off');
  const marked = currentHrefs(await headerHtml(visitorPath));
  assert.ok(marked.length > 0, 'the Book link is marked');
  assert.ok(marked.every((href) => href === '/book'), JSON.stringify(marked));
});

test('F937 REFUSE: the internal /sr/ path marks nothing, and no path marks nothing', async () => {
  assert.deepEqual(currentHrefs(await headerHtml(`/sr/${SITE}/42/book`)), []);
  assert.deepEqual(currentHrefs(await headerHtml(null)), []);
});

test('F937 REFUSE: the client bridge hands the header the public path, never the router path', () => {
  assert.match(BRIDGE, /const pathname = usePublicPathname\(\);/, 'the path is the visitor path');
  const element = BRIDGE.slice(BRIDGE.indexOf('<RendererNavbar'), BRIDGE.indexOf('/>', BRIDGE.indexOf('<RendererNavbar')));
  assert.match(element, /\bcurrentPath=\{pathname\}/, '<RendererNavbar> is given currentPath');
  assert.ok(element.indexOf('{...props}') < element.indexOf('currentPath='), 'passed after the spread, so no prop overrides it');
  assert.doesNotMatch(BRIDGE, /\busePathname\(/, 'no router path read here');
});
