/**
 * D15 (local walk, 2026-12-24): while the cookie notice was open, the keyboard focus landed on controls wholly
 * behind it (10 footer links at 390x844; WCAG 2.2, 2.4.11). The page now keeps the notice's measured height free:
 * under a focused control, and at the page's end. A browser proves the picture (walk row T-W3); this pins the parts.
 */
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import postcss, { type AtRule, type Rule } from 'postcss';
import { keepNoticeRoom } from './noticeRoom.ts';

const NOTICE = fs.readFileSync(new URL('./index.tsx', import.meta.url), 'utf8');
const CSS = postcss.parse(fs.readFileSync(new URL('../../styles/globals.css', import.meta.url), 'utf8'));
const ROOM = '--cookie-notice-room';

// ── A page that scrolls as a browser's does: its height is its content plus the room, and it cannot scroll past it. ──

const page = { content: 3000, window: 844, scrollTop: 0, vars: new Map<string, string>(), onScroll: new Set<() => void>() };
const room = () => parseFloat(page.vars.get(ROOM) ?? '0');
const longest = () => Math.max(0, page.content + room() - page.window);
const settle = () => { page.scrollTop = Math.min(page.scrollTop, longest()); };
const root = {
  style: {
    setProperty: (name: string, value: string) => { page.vars.set(name, value); settle(); },
    removeProperty: (name: string) => { page.vars.delete(name); settle(); },
  },
  get scrollTop() { return page.scrollTop; },
  get clientHeight() { return page.window; },
  get scrollHeight() { return Math.max(page.window, page.content + room()); },
};
function scrollTo(top: number) {
  page.scrollTop = Math.max(0, Math.min(top, longest()));
  for (const heard of [...page.onScroll]) heard();
}

const observers: { live: boolean; fire: () => void }[] = [];
class FakeResizeObserver {
  own: { live: boolean; fire: () => void };
  constructor(fire: () => void) { this.own = { live: false, fire }; observers.push(this.own); }
  observe() { this.own.live = true; }
  disconnect() { this.own.live = false; }
}
const box = { height: 200, bottom: '0px' };
const notice = { getBoundingClientRect: () => ({ height: box.height }) } as unknown as HTMLElement;
function resize(height: number, bottom = '0px') {
  Object.assign(box, { height, bottom });
  for (const o of observers) if (o.live) o.fire();
}

const NAMES = ['document', 'window', 'getComputedStyle', 'ResizeObserver'] as const;
const before = NAMES.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
const fakes: Record<(typeof NAMES)[number], unknown> = {
  document: { documentElement: root },
  window: {
    addEventListener: (type: string, heard: () => void) => { if (type === 'scroll') page.onScroll.add(heard); },
    removeEventListener: (type: string, heard: () => void) => { if (type === 'scroll') page.onScroll.delete(heard); },
  },
  getComputedStyle: () => ({ bottom: box.bottom }),
  ResizeObserver: FakeResizeObserver,
};
for (const name of NAMES) Object.defineProperty(globalThis, name, { value: fakes[name], configurable: true, writable: true });
after(() => {
  for (const [name, was] of before) {
    if (was) Object.defineProperty(globalThis, name, was);
    else delete (globalThis as Record<string, unknown>)[name];
  }
});
beforeEach(() => {
  scrollTo(0);
  page.vars.clear();
  page.onScroll.clear();
  observers.length = 0;
  Object.assign(page, { content: 3000, window: 844, scrollTop: 0 });
  Object.assign(box, { height: 200, bottom: '0px' });
});

test('D15 ALLOW: an open notice keeps its own height free, with 8 px for the focus ring', () => {
  keepNoticeRoom(notice);
  assert.equal(room(), 208);
  assert.equal(longest(), 3000 - 844 + 208, 'the last footer link can be scrolled clear of the notice');
});

test('D15 ALLOW: the room follows the notice: a turned phone, larger text, the floating card from 640 up', () => {
  keepNoticeRoom(notice);
  resize(94);
  assert.equal(room(), 102, 'shorter, on a turned phone');
  resize(310.4);
  assert.equal(room(), 319, 'taller, with larger text; never a part of a pixel short');
  resize(230, '16px');
  assert.equal(room(), 254, 'the card floats 16 px over the edge, and that counts');
});

test('D15 REFUSE: a closed notice keeps no room, and the page stays where it was scrolled', () => {
  const close = keepNoticeRoom(notice);
  assert.equal(room(), 208, 'control: open, there is room');
  scrollTo(1000);
  close?.();
  assert.equal(page.vars.has(ROOM), false);
  assert.equal(page.scrollTop, 1000);
  assert.equal(page.onScroll.size, 0, 'nothing is left listening');
  assert.ok(observers.every((o) => !o.live), 'nothing is left measuring');
});

test('D15 REFUSE: closed at the very end, the page does not jump; the room goes as the visitor scrolls up', () => {
  const close = keepNoticeRoom(notice);
  scrollTo(Infinity);
  const end = page.scrollTop;
  assert.equal(end, 2364, 'control: scrolled into the room');
  close?.();
  assert.equal(page.scrollTop, end, 'no jump');
  scrollTo(end - 50);
  assert.equal(page.scrollTop, end - 50);
  assert.equal(room(), 158, 'only what is on the screen is kept');
  scrollTo(Infinity);
  assert.equal(page.scrollTop, end - 50, 'what went does not come back');
  scrollTo(1500);
  assert.equal(page.vars.has(ROOM), false);
  assert.equal(page.onScroll.size, 0, 'nothing is left listening');
});

test('D15 ALLOW: closed at the end of a short window, where the room is more than half of what is seen, all of it goes at once', () => {
  page.window = 390;
  Object.assign(box, { height: 234, bottom: '16px' });
  const close = keepNoticeRoom(notice);
  scrollTo(Infinity);
  assert.equal(page.scrollTop, 3000 + 258 - 390, 'control: scrolled into the room, 258 of the 390 on the screen');
  close?.();
  assert.equal(page.vars.has(ROOM), false);
  assert.equal(page.scrollTop, 3000 - 390, 'the page rests at its own end');
  assert.equal(page.onScroll.size, 0, 'nothing is left listening');
});

test('D15 REFUSE: up to half the window, what is on the screen still stays, however tall the notice was', () => {
  page.window = 390;
  Object.assign(box, { height: 234, bottom: '16px' });
  const close = keepNoticeRoom(notice);
  scrollTo(3000 + 195 - 390);
  const at = page.scrollTop;
  close?.();
  assert.equal(room(), 195, 'exactly half');
  assert.equal(page.scrollTop, at, 'no jump');
});

test('D15 REFUSE: a page that was not scrolled keeps nothing, though it is shorter than the window', () => {
  page.content = 700;
  const close = keepNoticeRoom(notice);
  assert.equal(room(), 208, 'control');
  close?.();
  assert.equal(page.vars.has(ROOM), false);
});

test('D15: a notice that opens again is not trimmed by the one before it', () => {
  const close = keepNoticeRoom(notice);
  scrollTo(Infinity);
  close?.();
  keepNoticeRoom(notice);
  scrollTo(500);
  assert.equal(room(), 208);
});

// ── The stylesheet and the notice's markup. ──

/** `prop` of the one rule with this selector, outside every @layer: a layered rule loses to the engine's own styles. */
function declared(selector: string, prop: string, media?: string): string | undefined {
  const found: string[] = [];
  CSS.walkRules((rule: Rule) => {
    if (rule.selector.replace(/\s+/g, ' ') !== selector) return;
    const parent = rule.parent as AtRule;
    if (media ? parent.type !== 'atrule' || parent.params !== media : rule.parent !== CSS) return;
    rule.walkDecls(prop, (d) => { found.push(d.value); });
  });
  assert.ok(found.length < 2, `${selector} sets ${prop} once`);
  return found[0];
}
const OPEN = 'html:has([data-cookie-notice])';

test('D15 ALLOW: the notice measures itself, and the page uses the room under a focused control and at its end', () => {
  const at = NOTICE.indexOf('if (state.showBanner) {');
  const wrapper = NOTICE.slice(at, NOTICE.indexOf('className="relative border', at));
  assert.match(wrapper, /ref=\{keepNoticeRoom\}\s+data-cookie-notice(?:=""|\s)/);
  assert.equal(declared(OPEN, 'scroll-padding-bottom'), `min(var(${ROOM}, 0px), 100dvh - var(--vr-header-h, 72px) - 60px)`);
  assert.equal(declared(OPEN, 'scroll-padding-top', '(height < 36rem)'), 'var(--vr-header-h, 72px)', 'a short window: under the header is behind it too');
  assert.equal(declared('body', 'padding-bottom'), `var(${ROOM}, 0px)`);
});

test('D15: in a short, wide window the card stops 8 px under the strip the page leaves for a control', () => {
  const strip = /- var\(--vr-header-h, 72px\) - (\d+)px\)$/.exec(declared(OPEN, 'scroll-padding-bottom') ?? '');
  const card = /sm:max-h-\[max\(11rem,calc\(100dvh-var\(--vr-header-h,72px\)-(\d+)px\)\)\]/.exec(NOTICE);
  assert.ok(strip && card, 'both take the header and a number off the window');
  assert.equal(Number(card[1]), Number(strip[1]) + 16 + 8, 'the strip, the 16 px under the card, the 8 px ring');
});

test('D15 REFUSE: with no notice open nothing here applies: each rule needs the notice, or falls back to 0', () => {
  let rules = 0;
  CSS.walkDecls((d) => {
    if (!d.value.includes(ROOM)) return;
    rules += 1;
    const { selector } = d.parent as Rule;
    assert.ok(selector.startsWith(OPEN) || selector === 'body', selector);
    assert.ok(d.value.includes(`var(${ROOM}, 0px)`), d.value);
  });
  assert.ok(rules >= 4, `control: ${rules} rules read the room`);
});

const engine = (file: string) => fs.readFileSync(new URL(`../../../node_modules/@hillbombcreations/site-renderer/dist/${file}`, import.meta.url), 'utf8');

test('D15 ALLOW: a bar fixed to the bottom steps over the notice while the keyboard is on it, and the engine still draws each by that name', () => {
  const lifted = `var(${ROOM}, 0px)`;
  assert.equal(declared(`${OPEN} :is(.vr-contact-buttons, .vr-buy-bar, [data-utility-dock], .fixed.z-40.bottom-4.left-1\\/2):has(:focus-visible)`, 'bottom'), lifted);
  assert.equal(declared(`${OPEN} .fixed.z-40.bottom-4:has(:focus-visible)`, 'bottom', '(width < 40rem)'), lifted, 'the floating button at a side: under the notice on a phone only');
  assert.match(engine('chrome/ContactButtons.js'), /\.vr-contact-buttons\b/);
  assert.match(engine('DetailPage/DetailBuyBar.js'), /\.vr-buy-bar\b/);
  assert.match(engine('chrome/UtilityDock.js'), /"data-utility-dock": true/);
  assert.match(engine('chrome/FulfillmentStrip.js'), /className: "fixed bottom-4 left-1\/2 z-40 /);
  assert.match(engine('components/FloatingCta.js'), /'fixed z-40'/);
  assert.match(engine('components/FloatingCta.js'), /'bottom-center': 'left-1\/2 -translate-x-1\/2 bottom-4 /);
  assert.match(engine('components/FloatingCta.js'), /'bottom-right': 'right-4 sm:right-6 bottom-4 /);
});

test('D15 ALLOW: the help pages\' "Still looking?" bar, stuck to the bottom of a phone, steps over the notice too', () => {
  const bar = `${OPEN} [data-vr-block="ask-again"]:has(:focus-visible)`;
  assert.equal(declared(bar, 'bottom', '(width < 40rem)'), `var(${ROOM}, 0px)`);
  CSS.walkRules(bar, (rule) => rule.walkDecls('bottom', (d) => assert.equal(d.important, true, 'its own bottom is inline')));
  assert.match(engine('components/AskAgainBar.js'), /"data-vr-block": "ask-again"/);
  assert.match(engine('components/AskAgainBar.js'), /position: 'sticky',\s+bottom: 0,/);
});

test('D15 ALLOW: a window over the whole page comes over the notice while the keyboard is on one of its buttons or links', () => {
  assert.equal(declared(`${OPEN} .fixed.inset-0.z-50:has(:focus-visible:not(input))`, 'z-index'), '60');
  assert.match(engine('chrome/SubscribeDialog.js'), /className: "fixed inset-0 z-50 /);
  assert.match(engine('primitives/FilterSheet.js'), /className: 'fixed inset-0 z-50'/);
  assert.match(engine('HomeSections/PhotoGallery.js'), /className: "fixed inset-0 z-50 /);
  assert.match(engine('layouts/GalleryLayout.js'), /className: "fixed inset-0 z-50 /);
});
