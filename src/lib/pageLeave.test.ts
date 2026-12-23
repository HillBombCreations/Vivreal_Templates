import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { pageOf, watchPageLeaves } from './pageLeave.ts';

/**
 * The loading bar starts for a move to another page only. A browser fires `popstate` for every move
 * inside a page too (a pressed `#` link, then Back over it), and nothing takes the bar down after one.
 */

const HOME = 'https://shop.example/things?tag=new';
let address: URL;
let started: number;
let stopped: number;
let shown: string;
let stop: () => void;

class Press extends Event {
  readonly button = 0;
  readonly metaKey = false;
  readonly ctrlKey = false;
  readonly shiftKey = false;
  readonly altKey = false;
  private readonly href: string;
  constructor(href: string) {
    super('click', { cancelable: true });
    this.href = href;
  }
  override get target(): EventTarget {
    const { href } = this;
    const link = { href: new URL(href, address).href, hasAttribute: () => false, getAttribute: (n: string) => (n === 'href' ? href : null) };
    return { closest: () => link } as unknown as EventTarget; // the four reads the watcher makes of a pressed link
  }
}

const saved = { window: globalThis.window, document: globalThis.document };
beforeEach(() => {
  address = new URL(HOME);
  shown = pageOf(address);
  started = 0;
  stopped = 0;
  const win = Object.defineProperty(new EventTarget(), 'location', { get: () => address });
  Object.assign(globalThis, { window: win, document: new EventTarget() });
  stop = watchPageLeaves(() => shown, () => (started += 1), () => (stopped += 1));
});
afterEach(() => {
  stop();
  Object.assign(globalThis, saved);
});

/** A plain link pressed, as a browser does it: the press, then, for a place on this page, the address and `popstate`. */
function press(href: string): void {
  document.dispatchEvent(new Press(href));
  const next = new URL(href, address);
  if (pageOf(next) === pageOf(address)) travel(next.href);
}
/** Back or Forward: the address moves first, then `popstate`. */
function travel(to: string): void {
  address = new URL(to, address);
  window.dispatchEvent(new Event('popstate'));
}

for (const href of ['#x', '#', '/things?tag=new#x']) {
  test(`[BAR REFUSE] a link to ${href} on this page starts nothing, and neither does Back over it`, () => {
    press(href);
    assert.equal(started, 0, 'the press');
    travel(HOME);
    assert.equal(started, 0, 'Back');
  });
}

test('[BAR ALLOW] a link to another page starts it, with a hash, a query of its own, or neither', () => {
  for (const href of ['/about', '/about#team', '/things', '/things?tag=old#x']) {
    started = 0;
    press(href);
    assert.equal(started, 1, href);
  }
});

test('[BAR ALLOW] Back and Forward to another page start it, with a hash or without', () => {
  for (const to of ['/about', '/about#team', '/things', '/things?tag=old']) {
    started = 0;
    travel(HOME);
    travel(to);
    assert.equal(started, 1, to);
  }
});

test('[BAR REFUSE] once the other page is on screen, a place on it starts nothing', () => {
  press('/about');
  address = new URL('/about', address);
  shown = pageOf(address);
  started = 0;
  press('#team');
  assert.equal(started, 0);
});

test('[BAR REFUSE] Back, then Forward before the other page came: the page on screen never left, so the bar goes', () => {
  travel('/about');
  assert.equal(started, 1);
  travel(HOME);
  assert.deepEqual({ started, stopped }, { started: 1, stopped: 1 });
});

test('[BAR REFUSE] a page the browser kept whole and brings back has no bar; a first showing touches nothing', () => {
  press('/about');
  const showing = (persisted: boolean): Event => Object.assign(new Event('pageshow'), { persisted });
  window.dispatchEvent(showing(false));
  assert.equal(stopped, 0);
  window.dispatchEvent(showing(true));
  assert.equal(stopped, 1);
});
