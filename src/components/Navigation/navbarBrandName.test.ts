import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { stripComments } from '../../lib/source/stripComments.ts';

/**
 * Release D SEO fold, B2 (vivreal-hq `audits/ai-search-universal-design.md`
 * (b) Templates; the engine's A5, 1.103.3): on a logo-only header (the
 * printed name deliberately empty, as on vivreal.io and Doug's Kitchen) the
 * header logo's alt is the business name, never "Logo"; a printed name keeps
 * its alt exactly. Walk row W-SEO-4b.
 *
 * The engine's real header is rendered (its dist module by path: the package
 * entry imports `next/link`, which plain Node cannot load) with the props
 * Templates' `Navbar` hands it; the `.tsx` server shell itself is read as
 * source (the chromeProps.test.ts pattern) for the one wiring line.
 */

const ENGINE = '../../../node_modules/@hillbombcreations/site-renderer/dist';
const BUSINESS = "Doug's Kitchen";
const LOGO = 'https://media.example/logo.png';

async function headerHtml(props: Record<string, unknown>): Promise<string> {
  const navbar = (await import(`${ENGINE}/chrome/Navbar.js`)) as { default: ComponentType<Record<string, unknown>> }; // a dist leaf: its prop types are not resolved by path
  const { SiteRendererProvider } = (await import(`${ENGINE}/context/SiteRendererContext.js`)) as { SiteRendererProvider: ComponentType<{ children?: unknown }> }; // the same
  return renderToStaticMarkup(createElement(SiteRendererProvider, null, createElement(navbar.default, { navItems: [], logoUrl: LOGO, ...props })));
}

/** Every alt the header draws on its logo image. */
const logoAlts = (html: string): string[] => [...html.matchAll(/<img\b[^>]*\bsrc="[^"]*logo\.png[^"]*"[^>]*>/g)].map((m) => /\balt="([^"]*)"/.exec(m[0])?.[1] ?? '');

test('B2 ALLOW: a logo-only header names its logo with the business name Templates passes', async () => {
  const alts = logoAlts(await headerHtml({ siteName: '', brandName: BUSINESS }));
  assert.ok(alts.length > 0, 'control: the header draws the logo');
  assert.ok(alts.every((alt) => alt === 'Doug&#x27;s Kitchen'), JSON.stringify(alts));
});

test('B2 REFUSE: a printed name keeps its alt exactly; with no brand name the logo-only header says Logo, as before', async () => {
  const printed = logoAlts(await headerHtml({ siteName: 'Waves of Grain', brandName: BUSINESS }));
  assert.ok(printed.length > 0 && printed.every((alt) => alt === 'Waves of Grain'), JSON.stringify(printed));
  const unnamed = logoAlts(await headerHtml({ siteName: '' }));
  assert.ok(unnamed.length > 0 && unnamed.every((alt) => alt === 'Logo'), JSON.stringify(unnamed));
});

test('B2: Templates\' header passes the business name as brandName, and the client shell spreads every prop into the engine', () => {
  const shell = stripComments(readFileSync(new URL('./Navbar.tsx', import.meta.url), 'utf8'));
  assert.match(shell, /const businessName = siteData\?\.businessInfo\?\.name \|\| siteData\?\.name \|\| '';/);
  assert.match(shell, /<NavbarChrome\s+siteName=\{siteName\}\s+brandName=\{businessName\}/);
  const chrome = stripComments(readFileSync(new URL('./NavbarChrome.tsx', import.meta.url), 'utf8'));
  assert.match(chrome, /<RendererNavbar\s+\{\.\.\.props\}/);
});
