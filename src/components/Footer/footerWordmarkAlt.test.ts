/**
 * FOOTER-PHOTO-WORDS-PASSED-ON: the words an owner stores for the big picture at the foot of the page
 * reach the page (engine 1.112.0, `wordmarkAlt`). The wrapper is a server component that `node --test`
 * cannot load, so its own `wordmarkAlt={...}` expression is read out of the file and run, and what it
 * gives is drawn by the engine's real footer.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const NM = new URL('../../../node_modules/', import.meta.url);
const DIST = new URL('@hillbombcreations/site-renderer/dist/', NM);
// Casts: plain-JS modules loaded by file URL have no types; these are the signatures used.
const { createElement } = (await import(new URL('react/index.js', NM).href)) as { createElement: (type: unknown, props: Record<string, unknown> | null) => unknown };
const { renderToStaticMarkup } = (await import(new URL('react-dom/server.node.js', NM).href)) as { renderToStaticMarkup: (el: unknown) => string };
const Footer = ((await import(new URL('chrome/Footer.js', DIST).href)) as { default: unknown }).default;
const { SiteRendererProvider } = (await import(new URL('context/SiteRendererContext.js', DIST).href)) as { SiteRendererProvider: unknown };

const wrapper = fs.readFileSync(new URL('./index.tsx', import.meta.url), 'utf8');

/** What the wrapper passes as `wordmarkAlt` for this stored wordmark; no prop at all when it passes none. */
function passed(footerWordmark: unknown): Record<string, unknown> {
  const expression = /\bwordmarkAlt=\{([^{}]+)\}/.exec(wrapper)?.[1];
  // Cast: a function built from the wrapper's own text has no type of its own.
  return expression ? { wordmarkAlt: (new Function('footerWordmark', `return ${expression};`) as (w: unknown) => unknown)(footerWordmark) } : {};
}

const PICTURE = 'https://media.example.test/mark.png';
const draw = (more: Record<string, unknown>, url: string | null = PICTURE): string => renderToStaticMarkup(createElement(SiteRendererProvider, {
  children: createElement(Footer, { siteName: '', legalName: 'Bluebird Bakery', navItems: [], variant: 'wordmark-crown', wordmarkText: 'Bluebird Bakery', wordmarkUrl: url, ...more }),
}));
const altOf = (html: string): string | undefined => {
  const tag = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]).find((t) => t.includes('mark.png'));
  return tag && /\balt="([^"]*)"/.exec(tag)?.[1];
};

test("REFUSE: the owner's stored words are not dropped, the picture says them", () => {
  assert.equal(altOf(draw(passed({ imageKey: 'k', imageAlt: 'A blue bird on a branch' }))), 'A blue bird on a branch');
});

test('ALLOW: with no words stored, or blank ones, the footer is as it was, byte for byte', () => {
  const before = draw({});
  assert.equal(altOf(before), 'Bluebird Bakery');
  for (const stored of [undefined, {}, { imageKey: 'k' }, { imageKey: 'k', imageAlt: null }, { imageKey: 'k', imageAlt: '' }, { imageKey: 'k', imageAlt: '   ' }]) {
    assert.equal(draw(passed(stored)), before, JSON.stringify(stored));
  }
});

test('ALLOW: words with no picture change nothing, the text mark keeps the business name', () => {
  assert.equal(draw(passed({ imageAlt: 'A blue bird on a branch' }), null), draw({}, null));
});
