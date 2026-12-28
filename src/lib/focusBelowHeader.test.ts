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

interface Box { top: number; height: number; fixed?: boolean; stuckAt?: number; inHeader?: boolean; over?: boolean; unreachable?: boolean }
/** `late`: the browser has not scrolled to the control yet when the first frame comes (WebKit, or a smooth scroll). */
const page = { scroll: 1000, window: 844, late: false, moves: [] as number[] };
let header: { height: number; pinned: boolean } | null;
let control: Box | null;
let movedOn = false;

const topOf = (b: Box) => (b.fixed ? b.top : Math.max(b.top - page.scroll, b.stuckAt ?? -Infinity));
const rect = (top: number, height: number) => ({ top, height, bottom: top + height, left: 20, width: 100 });
const headerBottom = () => (header ? header.height - (header.pinned ? 0 : page.scroll) : 0);
const body = { tabIndex: -1 };
const place = () => rect(topOf(control!), control!.height);
const controlEl = { getBoundingClientRect: place, get tabIndex() { return control?.unreachable ? -1 : 0; } };
const otherEl = { getBoundingClientRect: place, tabIndex: 0 };
const headerEl = {
  getBoundingClientRect: () => rect(headerBottom() - header!.height, header!.height),
  contains: (el: unknown) => el === headerEl || (el === controlEl && !!control?.inHeader),
};
function move(to: number, options: { behavior?: string }) {
  assert.equal(options.behavior, 'instant', 'before the page is painted, whatever the page asks of a scroll');
  page.moves.push(to - page.scroll);
  page.scroll = Math.max(0, to);
}

let heard: { type: string; then: (e: unknown) => void; capture: boolean }[] = [];
const captures = (o: unknown) => (typeof o === 'object' ? !!(o as { capture?: boolean })?.capture : !!o);
let clock = 0;
let frames: ((now: number) => void)[] = [];
const fakes: Record<string, unknown> = {
  document: {
    body,
    get activeElement() { return !control ? body : movedOn ? otherEl : controlEl; },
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
    addEventListener: (type: string, then: (e: unknown) => void, how: unknown) => {
      assert.ok(captures(how), 'a dialog that keeps Tab to itself still counts');
      if (type === 'wheel') assert.equal((how as { passive?: boolean }).passive, true, 'no scroll waits for it');
      heard.push({ type, then, capture: true });
    },
    removeEventListener: (type: string, then: (e: unknown) => void, how: unknown) => {
      heard = heard.filter((h) => h.type !== type || h.then !== then || h.capture !== captures(how));
    },
  },
  requestAnimationFrame: (then: (now: number) => void) => frames.push(then),
  cancelAnimationFrame: () => { frames = []; },
};
const before = Object.keys(fakes).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

let leave: (() => void) | undefined;
beforeEach(() => {
  for (const name of Object.keys(fakes)) Object.defineProperty(globalThis, name, { value: fakes[name], configurable: true, writable: true });
  Object.assign(page, { scroll: 1000, window: 844, late: false, moves: [] });
  header = { height: 121, pinned: true };
  control = null;
  movedOn = false;
  heard = [];
  frames = [];
  leave = keepFocusBelowHeader({} as HTMLElement);
});
after(() => {
  for (const [name, was] of before) {
    if (was) Object.defineProperty(globalThis, name, was);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const fire = (type: string, event: object = {}) => heard.filter((h) => h.type === type).forEach((h) => h.then(event));
function nextFrame() {
  const now = frames;
  frames = [];
  for (const then of now) then(clock);
}
/** Time goes by, a frame each 10 ms. `at[90]` is what happens 90 ms from now, before that frame. */
function pass(ms: number, at: Record<number, () => void> = {}) {
  for (let t = 10; t <= ms; t += 10) {
    clock += 10;
    at[t]?.();
    nextFrame();
  }
}
/** The browser's own scroll: the control is now `top` px down the window. */
const arrive = (top: number) => () => { page.scroll = control!.top - top; };

/** A key goes down, the browser puts the focus on `to` and scrolls only if it starts above the window, a frame comes. */
function press(key: string, to: Box | null, held: { ctrlKey?: boolean; metaKey?: boolean } = {}) {
  page.moves = [];
  fire('keydown', { key, ctrlKey: false, metaKey: false, ...held });
  control = to;
  if (to && !page.late && !to.fixed && to.stuckAt === undefined && to.top < page.scroll && to.height < page.window) page.scroll = to.top;
  nextFrame();
}
/** A press on a button. Its script puts the focus on `to` and scrolls there itself, or leaves both alone (null). */
function click(to: Box | null) {
  page.moves = [];
  fire('pointerdown');
  control ??= at(300, 44);
  movedOn = true; // the button has the focus
  fire('click');
  if (to) {
    control = to;
    movedOn = false;
  }
  nextFrame();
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

test('D18 REFUSE: of the keys only Tab is heard, so no typing or jump of the page is ever moved', () => {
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
  page.late = true;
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
  page.late = true;
  press('Tab', at(-114, 44));
  assert.deepEqual([heard.length, frames.length], [4, 1], 'control: it listens, and a look is to come');
  leave?.();
  assert.deepEqual([heard, frames], [[], []]);
});

// ── D19 (the same walk): WebKit moves the focus at once and the page 18 to 93 ms later, in one step. ──

/** The shop's search box, focused going up: 114 px above the window until the browser scrolls. */
function pressLate(top = -114) {
  Object.assign(page, { scroll: 1000, late: true });
  movedOn = false;
  press('Tab', at(top, 44));
  assert.deepEqual(page.moves, [], 'nothing before the browser has scrolled');
}

test('D19: a control the browser scrolls to later is brought out when it has arrived under the header, once', () => {
  for (const ms of [20, 90, 480]) {
    pressLate();
    pass(ms + 10, { [ms]: arrive(-10) });
    assert.equal(topOf(control!), 129, `ALLOW: after ${ms} ms`);
    assert.equal(frames.length, 0, 'and no look after that');
    pass(300, { 50: arrive(-10) });
    assert.equal(page.moves.length, 1, 'REFUSE: a second time');
  }
  pressLate();
  pass(600, { 90: arrive(400) });
  assert.deepEqual(page.moves, [], 'REFUSE: it arrived where it shows');
});

test('D19: going down a short window too, from below it or from behind the cookie notice', () => {
  page.window = 390;
  header = { height: 130, pinned: true };
  for (const top of [900, 250]) {
    pressLate(top);
    pass(100, { 90: arrive(73) });
    assert.equal(topOf(control!), 138, `ALLOW: from ${top}`);
    pressLate(top);
    pass(600, { 90: arrive(131) });
    assert.deepEqual(page.moves, [], `REFUSE: from ${top}, it shows`);
  }
});

test('D19: a page that scrolls smoothly finishes its own scroll first', () => {
  const smooth = (from: number, to: number) =>
    Object.fromEntries(Array.from({ length: 30 }, (_, i) => [(i + 1) * 10, arrive(from + ((to - from) * (i + 1)) / 30)]));
  pressLate(-300);
  pass(300, smooth(-300, 30));
  assert.deepEqual(page.moves, [], 'REFUSE: on its way, already under the header');
  pass(10);
  assert.deepEqual(page.moves, [-99], 'ALLOW: it stands still at 30');
  pressLate(-300);
  pass(600, smooth(-300, 400));
  assert.deepEqual(page.moves, [], 'REFUSE: it only went by');
});

test('D19 REFUSE: any other input ends it for good, so a visitor who scrolls is never pulled back', () => {
  const inputs: [string, object][] = [['wheel', {}], ['pointerdown', {}], ['keydown', { key: 'PageUp' }], ['keydown', { key: 'Tab', ctrlKey: true }], ['click', {}]];
  for (const [type, event] of inputs) {
    pressLate();
    pass(600, { 50: () => fire(type, event), 90: arrive(-10) });
    assert.deepEqual(page.moves, [], type);
  }
  pressLate();
  pass(600, { 50: () => fire('pointermove'), 90: arrive(-10) });
  assert.equal(page.moves.length, 1, 'control: a mouse that only moves');
  page.moves = [];
  control = at(20, 24);
  for (const type of ['wheel', 'pointerdown', 'click']) {
    fire(type);
    pass(600);
  }
  assert.deepEqual([page.moves, frames], [[], []], 'and none of them starts it');
});

test('D19 REFUSE: the focus moved on, so the page is left where it is', () => {
  pressLate();
  pass(600, { 50: () => { movedOn = true; }, 90: arrive(-10) });
  assert.deepEqual(page.moves, [], 'to another control, in the same place');
  pressLate();
  pass(600, { 50: () => { control = null; } });
  assert.deepEqual([page.moves, frames], [[], []], 'off the page');
});

test('D19 REFUSE: nothing arrives in half a second, so it gives up', () => {
  pressLate();
  pass(500);
  assert.equal(frames.length, 1, 'control: still looking');
  pass(10);
  assert.equal(frames.length, 0);
  pressLate();
  pass(700, { 510: arrive(-10) });
  assert.deepEqual(page.moves, []);
});

// ── A press whose own script moves the focus and scrolls there: a form to its first wrong field, "Choose options" to the
// choices. Both ask for the middle of the window, which is under a tall header in a short one with the cookie notice open. ──

test('SHORT-WINDOW ALLOW: the field Send goes to comes out from under the header', () => {
  page.window = 390;
  header = { height: 115, pinned: true };
  click(at(65, 44));
  assert.equal(topOf(control!), 123, 'wholly behind it');
  click(at(79, 44));
  assert.equal(topOf(control!), 123, '8 of its 44 px showed');
  click(at(173, 44));
  assert.deepEqual(page.moves, [], 'REFUSE: it shows');
});

test('SHORT-WINDOW REFUSE: a press that leaves the focus where it was moves nothing, whatever is behind the header', () => {
  control = at(20, 24);
  click(null);
  pass(600);
  assert.deepEqual([page.moves, frames], [[], []]);
  click(at(20, 24));
  assert.equal(page.moves.length, 1, 'control: the same place, and the focus went there');
});

test('SHORT-WINDOW REFUSE: what Tab cannot reach is no control: the main area after the notice is answered, a heading', () => {
  click({ ...at(-2000, 2050), unreachable: true });
  pass(600);
  assert.deepEqual([page.moves, frames], [[], []]);
});

test('SHORT-WINDOW: a smooth scroll may take longer than half a second, and it is seen to its end', () => {
  const glide = (ms: number, from: number, to: number) =>
    Object.fromEntries(Array.from({ length: ms / 10 }, (_, i) => [(i + 1) * 10, arrive(from + ((to - from) * (i + 1)) / (ms / 10))]));
  page.scroll = 4000;
  click(at(-1800, 44));
  pass(900, glide(900, -1800, 65));
  assert.deepEqual(page.moves, [], 'REFUSE: on its way');
  pass(10);
  assert.equal(topOf(control!), 129, 'ALLOW: it stands still under the header');
  click(at(-1800, 44));
  pass(900, glide(900, -1800, 300));
  pass(500);
  assert.equal(frames.length, 1, 'control: still looking, half a second after it stopped');
  pass(10);
  assert.deepEqual([page.moves, frames], [[], []], 'REFUSE: it shows, and the looking ends');
});

// The engine's page keeps the header's room itself since its commit 45945c9f (G49, 1.112.0), and a browser adds a target's
// own `scroll-margin-top` to it. Before that the main part's own margin was the only room, and this test held it there.
const ROOM_AT_TOP = /^scroll-(padding|margin)(-top|-block|-block-start)?$/;
const kept = (path: string) => {
  const found: string[][] = [];
  postcss.parse(fs.readFileSync(new URL(path, import.meta.url), 'utf8')).walkDecls(ROOM_AT_TOP, (d) => {
    found.push([(d.parent as postcss.Rule).selector, d.prop, d.value]);
  });
  return found;
};

test("D18 REFUSE: no rule of this app keeps the header's room a second time, on the page or on a jump's target", () => {
  assert.deepEqual(kept('../styles/globals.css'), []);
});

test("D18 ALLOW: the page still keeps it once, under both of the engine's headers and only while one stays on the screen", () => {
  const engine = '../../node_modules/@hillbombcreations/site-renderer/';
  assert.deepEqual(kept(`${engine}styles/content-grid.css`), [
    [':root:has(header[data-chrome="navbar"]:not([data-header-pinned="false"]))', 'scroll-padding-top', 'var(--vr-scroll-room)'],
  ]);
  const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
  assert.match(read('../app/sr/[site]/[v]/layout.tsx'), /^import '@hillbombcreations\/site-renderer\/styles\/content-grid\.css';$/m);
  assert.match(read(`${engine}dist/chrome/ReferenceNav.js`), /scroll-padding-top: var\(--vr-scroll-room\)/);
});

test('D18: every page with a header listens, and the engine still draws each header by that name', () => {
  const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
  assert.match(read('../components/SkipLink.tsx'), /<a ref=\{keepFocusBelowHeader\} href="#main-content"/);
  const engine = (file: string) => read(`../../node_modules/@hillbombcreations/site-renderer/dist/chrome/${file}.js`);
  assert.match(engine('Navbar'), /"header", \{[^}]*"data-chrome": "navbar"/);
  assert.match(engine('ReferenceNav'), /"header", \{[^}]*"data-chrome": "reference-nav"/);
});
