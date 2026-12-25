import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { drawnRatio, mixOklab, parseColor, toHex, type Rgb } from '@hillbombcreations/site-renderer/contrast';
import { themeVarStyle } from './lib/theme/themeVarStyle.ts';
import { componentFiles, everyTag, jsxTags, type JsxTag } from './testSupport/jsxSweep.ts';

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

/* Words on a fill, on a fixed ground and in a shared style (ACC-2). The customer's colour is never changed: the words on it are picked. */

const WHITE_WORDS = /(?:^|[\s"`])text-white(?![\w/-])/;
const WHITE_STYLE = /\bcolor: *["'](?:white|#fff(?:fff)?)["']/i;
const DARK_FILL = /(?:^|[\s"`])bg-(?:black|(?:gray|slate|zinc|neutral|stone)-(?:8|9)00)(?![\w/-])/;
/** White words with no fixed dark ground of their own: on a pale brand colour they vanish. */
const whiteOnBrand = (t: JsxTag): boolean =>
  (WHITE_WORDS.test(t.attrs.className ?? '') || WHITE_STYLE.test(t.attrs.style ?? '')) && !DARK_FILL.test(t.attrs.className ?? '');

test('[A11Y ACC-2 ALLOW] no words are white on a customer\'s colour', () => {
  assert.ok(TAGS.some((t) => WHITE_WORDS.test(t.attrs.className ?? '')), 'control: white words on a fixed dark button were read');
  assert.deepEqual(TAGS.filter(whiteOnBrand).map(where), []);
});

test('[A11Y ACC-2 REFUSE] the check sees white words by class and by style, and lets a dark button and a picked colour through', () => {
  const seen = (source: string): number => jsxTags(source).filter(whiteOnBrand).length;
  assert.equal(seen('<a className="bg-[var(--primary,#365b99)] px-6 text-white">x</a>'), 1);
  assert.equal(seen('<button className="text-white" style={{ backgroundColor: accent }}>x</button>'), 1);
  assert.equal(seen('<button style={{ background: primary, color: "white" }}>x</button>'), 1);
  assert.equal(seen('<button className="bg-gray-900 text-white">x</button>'), 0);
  assert.equal(seen('<button style={{ background: primary, color: labelInkOnFill(primary) }}>x</button>'), 0);
});

/** The brand colour as words, straight from the site: `--accent-readable` is the shade of it that reads. */
const RAW_BRAND_WORDS = /\bcolor: *["'`]var\(--(?:primary|secondary)\b|(?:^|[\s"`])text-\[(?:color:)?var\(--(?:primary|secondary)\b/;
/** The site's own light words on its brand colour: `--inverse-readable` steps in where the two do not go together. */
const RAW_INVERSE = /(?<!--inverse-readable, ?)var\(--text-inverse\b/;
const styled = (t: JsxTag): string => `${t.attrs.className ?? ''} ${t.attrs.style ?? ''}`;

test('[A11Y ACC-2 ALLOW] words in the brand colour, and words on it, go through the tokens that read', () => {
  assert.ok(TAGS.some((t) => /var\(--inverse-readable/.test(styled(t))), 'control: words on the brand colour were read');
  assert.deepEqual(TAGS.filter((t) => RAW_BRAND_WORDS.test(t.attrs.style ?? '') || RAW_BRAND_WORDS.test(t.attrs.className ?? '')).map(where), []);
  assert.deepEqual(TAGS.filter((t) => RAW_INVERSE.test(styled(t))).map(where), []);
});

test('[A11Y ACC-2 REFUSE] the check sees the raw brand as words and the raw light words on it', () => {
  assert.match("{ color: 'var(--primary, inherit)' }", RAW_BRAND_WORDS);
  assert.match('"px-4 text-[var(--primary)]"', RAW_BRAND_WORDS);
  assert.doesNotMatch("{ background: 'var(--primary, #111111)', borderColor: 'var(--primary)' }", RAW_BRAND_WORDS);
  assert.match("{ color: 'var(--text-inverse, #ffffff)' }", RAW_INVERSE);
  assert.doesNotMatch("{ color: 'var(--inverse-readable, var(--text-inverse, #ffffff))' }", RAW_INVERSE);
});

/** `styleVariant: 'compact'` turns the first screen's sign-up button white and its words the brand colour. */
const capOnWhite = (css: string): number => {
  const own = css.lastIndexOf('color: var(--primary, #365b99) !important');
  const capped = /color: oklch\(from var\(--primary, #365b99\) min\(l, (0\.\d+)\) c h\) !important/.exec(css.slice(own));
  return own >= 0 && capped ? Number(capped[1]) : 1;
};

test('[A11Y ACC-2 ALLOW] the brand colour as words on a white button is never lighter than reads on white', () => {
  assert.ok(capOnWhite(readFileSync('src/styles/globals.css', 'utf8')) <= 0.51);
});

test('[A11Y ACC-2 REFUSE] the check sees the brand colour with no cap, and a cap that is too light', () => {
  const rule = 'button { color: var(--primary, #365b99) !important; }';
  assert.equal(capOnWhite(rule), 1);
  assert.equal(capOnWhite(`${rule} button { color: oklch(from var(--primary, #365b99) min(l, 0.7) c h) !important; }`), 0.7);
});

/** An opaque white ground, not one a hover brings. */
const WHITE_GROUND = /(?:^|[\s"`])bg-white(?![\w/-])/;
const whiteGround = (t: JsxTag): boolean => WHITE_GROUND.test(t.attrs.className ?? '');

test('[A11Y ACC-2 ALLOW] only a screen that brings its own words paints a white ground: anywhere else the site\'s light words land on it', () => {
  const white = TAGS.filter(whiteGround);
  assert.ok(white.some((t) => t.file === CARD), 'control: the card\'s white ground was read');
  assert.deepEqual(white.filter((t) => !(t.file in OWN_GROUND)).map(where), []);
});

test('[A11Y ACC-2 REFUSE] the check sees a white box, and lets the site\'s own ground and a hover through', () => {
  const seen = (source: string): number => jsxTags(source).filter(whiteGround).length;
  assert.equal(seen('<input className="rounded-xl border bg-white px-4" />'), 1);
  assert.equal(seen('<input className="rounded-xl border bg-[var(--surface,#ffffff)] px-4" />'), 0);
  assert.equal(seen('<button className="hover:bg-white md:bg-white/90" />'), 0);
});

/** A share of black kept as the colour to fall back on: `siteData?.["text-secondary"] || "rgba(0,0,0,0.6)"`. */
const BLACK_FALLBACK = /(?:\|\||\?\?)\s*["'`]rgba\(0, ?0, ?0/;

test('[A11Y ACC-2 ALLOW] no component falls back to a share of black: `--text-secondary` always holds a colour that reads', () => {
  const files = componentFiles();
  assert.ok(files.length > 30, 'control: the components were read');
  assert.deepEqual(files.filter((f) => BLACK_FALLBACK.test(readFileSync(f, 'utf8'))), []);
});

test('[A11Y ACC-2 REFUSE] the check sees the fallback, and lets a shadow through', () => {
  assert.match('siteData?.["text-secondary"] || "rgba(0,0,0,0.6)"', BLACK_FALLBACK);
  assert.match("muted ?? 'rgba(0, 0, 0, 0.4)'", BLACK_FALLBACK);
  assert.doesNotMatch("boxShadow: '0 4px 24px rgba(0,0,0,0.12)'", BLACK_FALLBACK);
});

/** Too pale for words on white, the lightest ground there is: 400 reads 2.6 to 1. */
const PALE_GREY = /(?:^|[\s"`])text-(?:gray|slate|zinc|neutral|stone)-(?:50|[1-4]00)(?![\w/-])/;
const paleGrey = (t: JsxTag): boolean => PALE_GREY.test(t.attrs.className ?? '');

test('[A11Y ACC-2 ALLOW] no words on a screen\'s own light ground are a pale grey', () => {
  assert.deepEqual(TAGS.filter(paleGrey).map(where), []);
});

test('[A11Y ACC-2 REFUSE] the check sees a pale grey, and lets a darker one through', () => {
  const seen = (source: string): number => jsxTags(source).filter(paleGrey).length;
  assert.equal(seen('<p className="text-sm text-gray-400">x</p>'), 1);
  assert.equal(seen('<p className="text-sm text-gray-600 hover:text-gray-300">x</p>'), 0);
});

/* A field says what it is (ACC-4): a label tied to it in the same file, or a name of its own. */

const FIELD = /^(?:input|select|textarea)$/;
const named = (t: JsxTag, beside: readonly JsxTag[]): boolean =>
  'aria-label' in t.attrs ||
  'aria-labelledby' in t.attrs ||
  t.attrs.type === '"hidden"' ||
  (!!t.attrs.id && beside.some((b) => b.tag === 'label' && b.attrs.htmlFor === t.attrs.id));

test('[A11Y ACC-4 ALLOW] every field has a name', () => {
  const fields = TAGS.filter((t) => FIELD.test(t.tag));
  assert.ok(fields.length >= 3, 'control: the fields were read');
  assert.deepEqual(fields.filter((t) => !named(t, TAGS.filter((b) => b.file === t.file))).map(where), []);
});

test('[A11Y ACC-4 REFUSE] the check sees a field whose only words are its hint, and lets a tied label through', () => {
  const nameless = (source: string): number => {
    const tags = jsxTags(source);
    return tags.filter((t) => FIELD.test(t.tag) && !named(t, tags)).length;
  };
  assert.equal(nameless('<form><input type="email" placeholder="Enter your email" /></form>'), 1);
  assert.equal(nameless('<form><label htmlFor={otherId}>Email</label><input id={emailId} /></form>'), 1, 'a label tied to something else');
  assert.equal(nameless('<form><label htmlFor={emailId}>Email</label><input id={emailId} /></form>'), 0);
});

/* A phone zooms the page into a box whose words are under 16px, and the rest of the page is then off screen. A
   box says its own size, because the size it would inherit is its parent's. The holding page has no Tailwind:
   its `.field` takes the page's 16px. A box out of the Tab order is the spam trap, which no finger reaches. */

const typedIn = (t: JsxTag): boolean => FIELD.test(t.tag) && t.attrs.tabIndex !== '{-1}' && !/^"(?:checkbox|radio|hidden)"$/.test(t.attrs.type ?? '');
const readsAt16 = (t: JsxTag): boolean => /(?:^|[\s"'`])(?:text-(?:base|lg|xl|\dxl)|field)(?=[\s"'`]|$)/.test(t.attrs.className ?? '');

test('[A11Y ALLOW] the words in every box are 16px on a phone', () => {
  const boxes = TAGS.filter(typedIn);
  assert.deepEqual([...new Set(boxes.map((t) => t.file))].sort(), [
    'src/components/DomainSearch/index.tsx',
    'src/components/PageTemplates/SubscribeClient.tsx',
    'src/components/Parked/SignupForm.tsx',
  ], 'control: the boxes were read');
  assert.deepEqual(boxes.filter((t) => !readsAt16(t)).map(where), []);
  const parked = readFileSync('src/app/pk/[host]/parked.css', 'utf8');
  assert.match(parked, /\nbody \{[^}]*\bfont-size: 16px;/);
  assert.match(parked, /\n\.field \{[^}]*\bfont: inherit;/);
});

test('[A11Y REFUSE] the check fails a small box, one small only from a phone up, and one that says no size', () => {
  const small = (source: string): number => jsxTags(source).filter((t) => typedIn(t) && !readsAt16(t)).length;
  assert.equal(small('<input type="email" className="px-4 text-sm" />'), 1);
  assert.equal(small('<select className="text-xs md:text-base" />'), 1);
  assert.equal(small('<textarea className="px-4" />'), 1);
  assert.equal(small('<input type="email" className="px-4 text-base md:text-sm" />'), 0);
  assert.equal(small('<input type="checkbox" className="h-5 w-5" />'), 0);
});

/* A control switched off under the focus drops it, and the next Tab starts at the top of the page (ACC-5).
   While it works it stays reachable: `aria-disabled`, a handler that does nothing, `readOnly` on a box. */

const CONTROL = /^(?:button|input|select|textarea)$/;
const switchedOff = (t: JsxTag): boolean => CONTROL.test(t.tag) && 'disabled' in t.attrs;

test('[A11Y ACC-5 ALLOW] no control is switched off while it works', () => {
  assert.ok(TAGS.filter((t) => 'aria-disabled' in t.attrs).length >= 4, 'control: the controls that say they are busy were read');
  assert.deepEqual(TAGS.filter(switchedOff).map(where), []);
});

test('[A11Y ACC-5 REFUSE] the check sees a switched-off button, and lets one that only says so through', () => {
  const seen = (source: string): number => jsxTags(source).filter(switchedOff).length;
  assert.equal(seen('<button type="submit" disabled={sending}>Send</button>'), 1);
  assert.equal(seen('<button type="submit" aria-disabled={sending}>Send</button>'), 0);
});

/* The cookie notice's buttons: an edge that reads (ACC-2) and a 44px box (ACC-10). */

const NOTICE = 'src/components/SiteConsent/index.tsx';
const press = (handler: string): JsxTag => TAGS.find((t) => t.file === NOTICE && t.attrs.onClick === handler)!;
const lightest = (percent: number): number =>
  Math.min(...Object.values(PALETTES).map((site) => drawnRatio(site['text-primary'] ?? '#111111', site.surface ?? '#ffffff', percent / 100) ?? 0));

test('[A11Y ACC-2 ALLOW] the edge of "Reject" is the site\'s own words at a strength that reads on every ground', () => {
  const edge = /borderColor: 'color-mix\(in srgb, var\(--text-primary, #111111\) (\d+)%, transparent\)'/.exec(press('{onReject}').attrs.style ?? '');
  assert.ok(edge, 'it names its own edge');
  assert.ok(lightest(Number(edge[1])) >= 3, `${lightest(Number(edge[1]))}`);
});

test('[A11Y ACC-2 REFUSE] the same measure fails the site\'s hairline', () => {
  assert.ok(lightest(15) < 3, `${lightest(15)}`);
});

test('[A11Y ACC-10 ALLOW] every button in the cookie notice is 44px to the finger', () => {
  assert.match(press('{onClose}').attrs.className, /\bh-11 w-11\b/);
  for (const handler of ['{onReject}', '{onAccept}']) assert.match(press(handler).attrs.className, /\brelative\b.*\bafter:absolute after:-inset-y-1 after:inset-x-0\b/, handler);
  // 16px of words: 16 above and 12 below, and nothing past the foot of the page.
  assert.match(press('{onWithdraw}').attrs.className, /\brelative\b.*\bafter:absolute after:-inset-x-3 after:-top-4 after:-bottom-3(?![.\w])/);
});

test('[A11Y ACC-5 ALLOW] an answer takes the cookie notice away, and "Cookie settings", which took its place, takes the focus', () => {
  // "Cookie settings" itself reloads the page (`withdrawConsent`), so nothing here can hold a focus for it.
  assert.deepEqual(TAGS.filter((t) => t.file === NOTICE && t.attrs.ref === '{landing}').map((t) => t.attrs.onClick), ['{onWithdraw}']);
});

/** What the X does with the focus, read from the handler it names. */
const closes = (source: string): string => /const onClose = useCallback\(\(\) => \{([\s\S]*?)\n {2}\}, \[\]\);/.exec(source)?.[1] ?? '';

test('[A11Y ACC-5 ALLOW] the X takes the cookie notice away and leaves nothing in its place, so the main area takes the focus', () => {
  const does = closes(readFileSync(NOTICE, 'utf8'));
  assert.match(does, /\bfocusMain\(\);/);
  assert.match(does, /\bsetDismissed\(true\);/);
});

test('[A11Y ACC-5 REFUSE] the check fails an X that only takes the notice away', () => {
  assert.doesNotMatch(closes('  const onClose = useCallback(() => {\n    setDismissed(true);\n  }, []);'), /focusMain/);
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
