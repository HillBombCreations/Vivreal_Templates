/**
 * D18 (local walk, 2026-12-25): Shift+Tab up a page left 7 to 10 of about 50 controls wholly under the fixed header
 * (WCAG 2.2, 2.4.11). A browser proves the picture; this pins what moves the page, by how much, and what never does.
 */
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import postcss from 'postcss';
import { keepFocusBelowHeader } from './focusBelowHeader.ts';

// ── A page as a browser scrolls it. `top` is a place on the page, or in the window for a box that is `fixed`. ──

interface Box { top: number; height: number; fixed?: boolean; stuckAt?: number; inHeader?: boolean; over?: boolean }
/** `smooth`: the browser's own scroll has only just started when the frame comes. */
const page = { scroll: 1000, window: 844, smooth: false, moves: [] as number[] };
let header: { height: number; pinned: boolean } | null;
let control: Box | null;

const topOf = (b: Box) => (b.fixed ? b.top : Math.max(b.top - page.scroll, b.stuckAt ?? -Infinity));
const rect = (top: number, height: number) => ({ top, height, bottom: top + height, left: 20, width: 100 });
const headerBottom = () => (header ? header.height - (header.pinned ? 0 : page.scroll) : 0);
const body = {};
const controlEl = { getBoundingClientRect: () => rect(topOf(control!), control!.height) };
const headerEl = {
  getBoundingClientRect: () => rect(headerBottom() - header!.height, header!.height),
  contains: (el: unknown) => el === headerEl || (el === controlEl && !!control?.inHeader),
};
function move(to: number, options: { behavior?: string }) {
  assert.equal(options.behavior, 'instant', 'before the page is painted, whatever the page asks of a scroll');
  page.moves.push(to - page.scroll);
  page.scroll = Math.max(0, to);
}

const heard = new Set<(e: unknown) => void>();
let frames: (() => void)[] = [];
const fakes: Record<string, unknown> = {
  document: {
    body,
    get activeElement() { return control ? controlEl : body; },
    querySelector: (selector: string) => {
      assert.equal(selector, 'header[data-chrome]');
      return header && headerEl;
    },
    elementFromPoint: (x: number, y: number) => {
      assert.ok(x >= 0 && y >= 0 && y < page.window, 'a point of the window');
      const on = !!control && y >= topOf(control) && y < topOf(control) + control.height;
      if (on && control?.over) return controlEl;
      return y < headerBottom() ? headerEl : on ? controlEl : body;
    },
  },
  window: {
    get scrollX() { return 0; },
    get scrollY() { return page.scroll; },
    get innerHeight() { return page.window; },
    get innerWidth() { return 390; },
    scrollBy: (o: { top: number; behavior?: string }) => move(page.scroll + o.top, o),
    scrollTo: (o: { top: number; behavior?: string }) => move(o.top, o),
    addEventListener: (type: string, then: (e: unknown) => void, capture: unknown) => {
      assert.deepEqual([type, capture], ['keydown', true], 'a dialog that keeps Tab to itself still counts');
      heard.add(then);
    },
    removeEventListener: (_: string, then: (e: unknown) => void) => heard.delete(then),
  },
  requestAnimationFrame: (then: () => void) => frames.push(then),
  cancelAnimationFrame: () => { frames = []; },
};
const before = Object.keys(fakes).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

let leave: (() => void) | undefined;
beforeEach(() => {
  for (const name of Object.keys(fakes)) Object.defineProperty(globalThis, name, { value: fakes[name], configurable: true, writable: true });
  Object.assign(page, { scroll: 1000, window: 844, smooth: false, moves: [] });
  header = { height: 121, pinned: true };
  control = null;
  heard.clear();
  frames = [];
  leave = keepFocusBelowHeader({} as HTMLElement);
});
after(() => {
  for (const [name, was] of before) {
    if (was) Object.defineProperty(globalThis, name, was);
    else Reflect.deleteProperty(globalThis, name);
  }
});

/** A key goes down, the browser puts the focus on `to` and scrolls only if it starts above the window, a frame comes. */
function press(key: string, to: Box | null, held: { ctrlKey?: boolean; metaKey?: boolean } = {}) {
  page.moves = [];
  for (const then of heard) then({ key, ctrlKey: false, metaKey: false, ...held });
  control = to;
  if (to && !page.smooth && !to.fixed && to.stuckAt === undefined && to.top < page.scroll && to.height < page.window) page.scroll = to.top;
  const now = frames;
  frames = [];
  for (const then of now) then();
}
/** A control on the page, `at` this place in the window. */
const at = (top: number, height: number): Box => ({ top: page.scroll + top, height });

test('D18 ALLOW: going up, a control behind the header comes out 8 px under it, whatever the header measures', () => {
  for (const [size, tall] of [[844, 121], [720, 130], [390, 72], [513, 130]]) {
    for (const top of [-300, 0, 40, tall - 24]) {
      Object.assign(page, { scroll: 1000, window: size });
      header = { height: tall, pinned: true };
      press('Tab', at(top, 24));
      assert.equal(topOf(control!), tall + 8, `${size} high, header ${tall}, focused at ${top}`);
    }
  }
});

test('D18: enough of a control shows when half of it does, or 24 px of a tall one', () => {
  press('Tab', at(108, 24));
  assert.equal(topOf(control!), 129, 'ALLOW: 11 of 24 px');
  press('Tab', at(109, 24));
  assert.deepEqual(page.moves, [], 'REFUSE: 12 of 24 px');
  press('Tab', at(0, 144));
  assert.equal(topOf(control!), 129, 'ALLOW: 23 of 144 px');
  press('Tab', at(0, 145));
  assert.deepEqual(page.moves, [], 'REFUSE: 24 of 145 px');
});

test('D18 REFUSE: a control that shows is left where the browser put it, going down or up', () => {
  for (const [top, height] of [[121, 24], [500, 44], [830, 24]]) {
    press('Tab', at(top, height));
    assert.deepEqual(page.moves, [], `at ${top}`);
  }
});

test('D18: a control taller than the window comes down by half a window, not to its start', () => {
  press('Tab', { top: 1000 - 2000, height: 2130 });
  assert.deepEqual(page.moves, [-422], 'its last 9 px showed');
});

test('D18 REFUSE: only Tab is heard, so no press, tap, typing or jump of the page is ever moved', () => {
  const box = at(20, 24);
  for (const key of ['Enter', ' ', 'a', 'ArrowUp', 'Escape', 'Home']) {
    press(key, box);
    assert.deepEqual(page.moves, [], key);
  }
  press('Tab', box, { ctrlKey: true });
  assert.deepEqual(page.moves, [], 'another tab of the browser');
  press('Tab', box, { metaKey: true });
  assert.deepEqual(page.moves, []);
  press('Tab', box);
  assert.deepEqual(page.moves, [-109], 'control: the same box after Tab');
});

test('D18 REFUSE: a header that leaves with the page, or none, keeps no room', () => {
  header = { height: 121, pinned: false };
  press('Tab', at(20, 24));
  assert.deepEqual(page.moves, []);
  header = null;
  press('Tab', at(20, 24));
  assert.deepEqual(page.moves, []);
});

test('D18 REFUSE: what is in the header or over it stays, and so does the page: a menu link, "Skip to content", a window', () => {
  press('Tab', { top: 40, height: 24, fixed: true, inHeader: true });
  assert.deepEqual(page.moves, []);
  press('Tab', { top: 8, height: 44, fixed: true, over: true });
  assert.deepEqual(page.moves, []);
  press('Tab', null);
  assert.deepEqual(page.moves, [], 'the focus left the page');
});

test('D18 REFUSE: where no scroll brings the control out, the page is put back', () => {
  press('Tab', { top: 50, height: 24, fixed: true });
  assert.equal(page.moves.length, 2, 'control: it was tried');
  assert.equal(page.scroll, 1000);
  press('Tab', { top: 200, height: 24, stuckAt: 64 });
  assert.equal(page.scroll, 1000);
});

test('D18 N1: on a page that scrolls smoothly, a control still above the window is left to the browser', () => {
  page.smooth = true;
  for (const top of [-800, -24]) {
    press('Tab', at(top, 24));
    assert.deepEqual(page.moves, [], `REFUSE: at ${top}, the browser is on its way to it`);
  }
  for (const top of [-23, 108]) {
    press('Tab', at(top, 24));
    assert.equal(topOf(control!), 129, `ALLOW: at ${top}, its bottom is inside the window`);
  }
});

test('D18: it goes with the link that holds it', () => {
  assert.equal(heard.size, 1, 'one listener');
  leave?.();
  assert.equal(heard.size, 0);
});

test("D18 REFUSE: the page keeps no room at its top, so a jump lands once, by its target's own scroll-margin-top", () => {
  const css = postcss.parse(fs.readFileSync(new URL('../styles/globals.css', import.meta.url), 'utf8'));
  const kept: string[] = [];
  let main = '';
  css.walkDecls((d) => {
    if (/^scroll-padding(-top|-block|-block-start)?$/.test(d.prop)) kept.push(String(d.parent));
    if (d.prop === 'scroll-margin-top') main = d.value;
  });
  assert.deepEqual(kept, []);
  assert.equal(main, 'var(--vr-header-h, 72px)', 'control: "Skip to content" still clears the header');
});

test('D18: every page with a header listens, and the engine still draws each header by that name', () => {
  const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
  assert.match(read('../components/SkipLink.tsx'), /<a ref=\{keepFocusBelowHeader\} href="#main-content"/);
  const engine = (file: string) => read(`../../node_modules/@hillbombcreations/site-renderer/dist/chrome/${file}.js`);
  assert.match(engine('Navbar'), /"header", \{[^}]*"data-chrome": "navbar"/);
  assert.match(engine('ReferenceNav'), /"header", \{[^}]*"data-chrome": "reference-nav"/);
});
