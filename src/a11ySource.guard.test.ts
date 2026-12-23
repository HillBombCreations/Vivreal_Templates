import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawnRatio, mixOklab, parseColor, toHex, type Rgb } from '@hillbombcreations/site-renderer/contrast';
import { themeVarStyle } from './lib/theme/themeVarStyle.ts';
import { everyTag, jsxTags, type JsxTag } from './testSupport/jsxSweep.ts';

/** The accessibility rules a source line can break with no sign on screen. Each check has its REFUSE beside it. */

const TAGS = everyTag();
const where = (t: JsxTag & { file: string }): string => `${t.file}:${t.line} <${t.tag}>`;

/* A box that scrolls is one a keyboard can reach, with a name that says what it is (ACC-11). */

const SCROLL_BOX = /overflow-(?:[xy]-)?(?:auto|scroll)\b|overflow[XY]?: *['"](?:auto|scroll)/;
const scrolls = (t: JsxTag): boolean => SCROLL_BOX.test(`${t.attrs.className ?? ''} ${t.attrs.style ?? ''}`);

/** A tag that scrolls by its own class or style and is no named keyboard stop. A spread hides nothing here: write the attributes. */
function silentScroller(t: JsxTag): boolean {
  const named = 'role' in t.attrs && ('aria-label' in t.attrs || 'aria-labelledby' in t.attrs);
  return scrolls(t) && !(t.attrs.tabIndex === '{0}' && named);
}

test('[A11Y-9 ALLOW] every box that scrolls is a named keyboard stop', () => {
  assert.ok(TAGS.filter(scrolls).length >= 3, 'control: the boxes that scroll were read');
  assert.deepEqual(TAGS.filter(silentScroller).map(where), []);
});

test('[A11Y-9 REFUSE] the check sees a box of words that scrolls, and lets a named stop and a plain box through', () => {
  const silent = (source: string): number => jsxTags(source).filter(silentScroller).length;
  assert.equal(silent('<div className="mt-6 overflow-x-auto"><table /></div>'), 1);
  assert.equal(silent("<div style={{ overflowY: 'auto' }} />"), 1);
  assert.equal(silent('<div tabIndex={-1} role="region" aria-label="Story" className="overflow-y-auto" />'), 1, 'a script can focus it, a keyboard cannot');
  assert.equal(silent('<div tabIndex={0} className="overflow-y-auto" />'), 1, 'a stop with no name');
  assert.equal(silent('<div tabIndex={0} role="region" aria-label="Story" className="overflow-y-auto" />'), 0);
  assert.equal(silent('<div className="overflow-hidden rounded-xl" />'), 0);
});

/* Quiet words on the site's own ground take the site's quiet colour (ACC-2). A share of black is a colour for white only. */

const FIXED_GREY = /\btext-(?:black\/\d+|(?:gray|slate|zinc|neutral|stone)-\d+)/;
/** Each paints its own light ground, so a fixed grey is right there: the error screens (`bg-gray-50`), the added-to-cart card (`bg-white`), the toast. */
const OWN_GROUND: Readonly<Record<string, RegExp>> = {
  'src/app/error.tsx': /\bbg-gray-50\b/,
  'src/app/global-error.tsx': /\bbg-gray-50\b/,
  'src/components/QuotaExceeded/index.tsx': /\bbg-gray-50\b/,
  'src/components/PageTemplates/ProductDetailClient/FloatingCartDialog.tsx': /\bbg-white\b/,
};
const fixedGrey = (t: JsxTag): boolean => FIXED_GREY.test(t.attrs.className ?? '');

test('[A11Y ACC-2 ALLOW] no quiet line on a site\'s own ground is a fixed grey', () => {
  const grey = TAGS.filter(fixedGrey);
  assert.ok(grey.length >= 5, 'control: the greys on their own light grounds were read');
  assert.deepEqual(grey.filter((t) => !(t.file in OWN_GROUND)).map(where), []);
  for (const [file, ground] of Object.entries(OWN_GROUND)) {
    assert.ok(TAGS.some((t) => t.file === file && ground.test(t.attrs.className ?? '')), `${file} still paints its own ground`);
  }
});

/** Dark (the shape of the site the line was unreadable on), light, a stored quiet colour too faint for its ground, and none. */
const PALETTES: Readonly<Record<string, Record<string, string>>> = {
  dark: { surface: '#0b0b0d', 'text-primary': '#f5f2ec', primary: '#d8b26a' },
  light: { surface: '#fffaf2', 'text-primary': '#221a10', primary: '#365b99' },
  faint: { surface: '#0b0b0d', 'text-primary': '#f5f2ec', 'text-secondary': '#333333' },
  none: {},
};

/** The quiet colour the page's root carries, as the browser works it out (`color-mix` in oklab, or a plain colour). */
function quietInk(site: Record<string, string>): string {
  const value = String((themeVarStyle(site) as Record<string, string>)['--text-secondary']);
  const mix = /^color-mix\(in oklab, (#\w{6}) (\d+)%, (#\w{6})\)$/.exec(value);
  if (!mix) return value;
  const rgb = (hex: string): Rgb => parseColor(hex)!.slice(0, 3) as Rgb;
  return toHex(mixOklab(rgb(mix[1]), rgb(mix[3]), Number(mix[2]) / 100));
}

test('[A11Y ACC-2 ALLOW] the site\'s quiet colour reads on a dark site, a light one, a faint one and one with no palette', () => {
  for (const [name, site] of Object.entries(PALETTES)) {
    const ratio = drawnRatio(quietInk(site), site.surface ?? '#ffffff');
    assert.ok(ratio !== undefined && ratio >= 4.5, `${name}: ${ratio}`);
  }
});

test('[A11Y ACC-2 REFUSE] the same measure fails half black on the dark site, and the check sees each fixed grey', () => {
  const half = drawnRatio('#000000', PALETTES.dark.surface, 0.5);
  assert.ok(half !== undefined && half < 1.1, `half black on the dark site: ${half}`);
  const seen = (source: string): number => jsxTags(source).filter(fixedGrey).length;
  assert.equal(seen('<p className="mt-4 text-lg text-black/50">x</p>'), 1);
  assert.equal(seen('<p className="text-gray-400">x</p>'), 1);
  assert.equal(seen('<p className="text-lg text-[var(--text-secondary)] bg-black/5">x</p>'), 0);
});

/* The added-to-cart card paints its own white ground, so it brings its own words: the site's are light on a dark shop (ACC-2). */

const CARD = 'src/components/PageTemplates/ProductDetailClient/FloatingCartDialog.tsx';
/** The card's ground as drawn: plain white on a phone, white at 90% over the shop on a computer (the darkest shop there is). */
const CARD_GROUNDS = ['#ffffff', '#e6e6e6'];
/** What each class the card may use paints, as Tailwind defines it. */
const CARD_INKS: Readonly<Record<string, readonly [ink: string, opacity: number]>> = {
  'text-[#111111]': ['#111111', 1],
  'text-black/60': ['#000000', 0.6],
  'text-green-700': ['#008236', 1],
  'border-black/50': ['#000000', 0.5],
};
const worstOnCard = ([ink, opacity]: readonly [string, number]): number =>
  Math.min(...CARD_GROUNDS.map((ground) => drawnRatio(ink, ground, opacity) ?? 0));
const cardTag = (find: (t: JsxTag) => boolean): string => TAGS.filter((t) => t.file === CARD).find(find)?.attrs.className ?? '';
/** The first of the card's known colours a tag carries, or 0 when it carries none and so inherits the shop's. */
const cardRatio = (className: string): number => {
  const name = Object.keys(CARD_INKS).find((c) => className.split(/[\s"]+/).includes(c));
  return name ? worstOnCard(CARD_INKS[name]) : 0;
};

test('[A11Y ACC-2 ALLOW] the added-to-cart card draws its own words, tick and button edge, and each reads on its ground', () => {
  const frame = cardTag((t) => t.tag === 'Dialog.Content');
  assert.match(frame, /\bbg-white\b/, 'control: the card still paints its own ground');
  assert.ok(cardRatio(frame) >= 4.5, 'the words every line of the card inherits');
  assert.ok(cardRatio(cardTag((t) => t.tag === 'CheckCircle2')) >= 3, 'the tick');
  assert.ok(cardRatio(cardTag((t) => t.attrs.onClick === '{handleOpenCart}')) >= 3, 'the edge of "View cart"');
  const checkout = TAGS.find((t) => t.file === CARD && t.attrs.onClick === '{onCheckout}')?.attrs.style ?? '';
  assert.match(checkout, /background: primary\b/, 'control: "Checkout" keeps the shop\'s colour');
  assert.match(checkout, /color: labelInkOnFill\(/, 'and its words are picked for that colour');
});

test('[A11Y ACC-2 REFUSE] the same measure fails the shop\'s own light words, the old tick and the old edge', () => {
  assert.ok(worstOnCard([PALETTES.dark['text-primary'], 1]) < 1.2, 'a dark shop\'s words on the card');
  assert.ok(worstOnCard(['#00c950', 1]) < 3, 'the old tick, green-500');
  assert.ok(worstOnCard(['#000000', 0.1]) < 3, 'the old edge, black at 10%');
  assert.equal(cardRatio('"fixed bg-white p-4"'), 0, 'a card that names no colour of its own');
});

/* One main area per page (ACC-9). `PageMain` draws it on a page with a header; a screen that stands alone draws its own.
   A main area anywhere else sits inside the page's, in a state no render may reach (an order check, a sent form). */

const MAIN_AREAS = [
  'src/app/error.tsx',
  'src/app/global-error.tsx',
  'src/app/not-found.tsx',
  'src/app/pk/[host]/page.tsx',
  'src/components/PageMain.tsx',
  'src/components/QuotaExceeded/index.tsx',
];
const isMain = (t: JsxTag): boolean => t.tag === 'main' || t.attrs.role === '"main"';

test('[A11Y-1 ALLOW] a main area is drawn by the shared one and by each screen that stands alone, nowhere else', () => {
  assert.deepEqual(TAGS.filter(isMain).map((t) => t.file).sort(), MAIN_AREAS);
});

test('[A11Y-1 REFUSE] the check sees a main area by its tag and by its role, and lets a plain box through', () => {
  const seen = (source: string): number => jsxTags(source).filter(isMain).length;
  assert.equal(seen('<main className="px-4"><p>x</p></main>'), 1);
  assert.equal(seen('<div role="main" />'), 1);
  assert.equal(seen('<div className="px-4"><PageMain /></div>'), 0);
});
