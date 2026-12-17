import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { stripComments } from '../../lib/source/stripComments.ts';
import { classifyPopupPath } from '../HomeSections/EmailPopup/popupPolicy.ts';
import {
  ORDERS_PAUSE_SEEN_KEY,
  noteOrdersPauseOpened,
  notePageView,
  openOrdersPause,
  ordersPauseOpenedInThisView,
  ordersPauseSeenValue,
  registerOrdersPauseOpener,
  shouldOpenOrdersPause,
} from './ordersPausePopup.ts';
// The engine's own rule and table (1.107.0), by file path: its entry point loads React components the plain-Node
// runner cannot. The popup passes the same `ordersPauseInEffect` from the package's entry.
import { ORDERS_PAUSE_TRUTH, ORDERS_PAUSED_WORDS, ordersPauseInEffect } from '../../../node_modules/@hillbombcreations/site-renderer/dist/lib/ordersPause.js';

/**
 * Release E, ORDER-PAUSE (plan 4.4, SV-16, SV-17; engine reviews 1 N5 and 2 N7): when the orders paused popup opens by
 * itself, the newsletter popup's one window per page view, the bar's way in, and the engine pieces they drive (the
 * header bar and the window, drawn by the engine's own dist modules).
 */

const ENGINE = '../../../node_modules/@hillbombcreations/site-renderer/dist';
const NOW = Date.parse('2026-12-14T18:00:00.000Z');
const PAUSE = { message: 'Back after the holidays!', backOn: '2027-01-05', until: '2027-01-05T06:00:00.000Z' };
const PAGES = [
  { slug: 'shop', format: 'products' },
  { slug: 'about', format: 'standard' },
  { slug: 'thank-you', format: 'checkout-success' },
];
const open = (over: Partial<Parameters<typeof shouldOpenOrdersPause>[0]> = {}) =>
  shouldOpenOrdersPause({ pause: PAUSE, pathKind: classifyPopupPath(PAGES, '/about'), seen: null, nowMs: NOW, inEffect: ordersPauseInEffect, ...over });

test('SV-2: the engine table the popup decides by is the one the plan fixed (seven rows, by name and answer)', () => {
  const rows = ORDERS_PAUSE_TRUTH.rows.map((row) => [row.name, row.inEffect]);
  assert.deepEqual(rows, [
    ['off', false],
    ['on, no date', true],
    ['on, date ahead', true],
    ['on, until equal to now', false],
    ['on, until past', false],
    ['on, blank message', false],
    ['absent', false],
  ]);
  const now = Date.parse(ORDERS_PAUSE_TRUTH.now);
  for (const row of ORDERS_PAUSE_TRUTH.rows) assert.equal(ordersPauseInEffect(row.value, now), row.inEffect, row.name);
});

test('SV-16: the visit memory key and value', () => {
  assert.equal(ORDERS_PAUSE_SEEN_KEY, 'vivreal_orders_pause_seen');
  assert.equal(ordersPauseSeenValue(PAUSE), '2027-01-05|Back after the holidays!');
  assert.equal(ordersPauseSeenValue({ message: 'Closed', backOn: null }), '|Closed');
});

test('ALLOW: the first page view of a visit opens it, on any page that is not a checkout (a shop page too)', () => {
  assert.equal(open(), true);
  assert.equal(open({ pathKind: classifyPopupPath(PAGES, '/shop') }), true, 'a shop page');
  assert.equal(open({ pathKind: classifyPopupPath(PAGES, '/') }), true, 'home');
});

test('REFUSE: the next page view of the same visit does not open it again', () => {
  assert.equal(open({ seen: ordersPauseSeenValue(PAUSE) }), false);
});

test('ALLOW: a changed message or a changed date opens it again in the same visit', () => {
  const seen = ordersPauseSeenValue(PAUSE);
  assert.equal(open({ seen, pause: { ...PAUSE, message: 'Back on Monday' } }), true);
  assert.equal(open({ seen, pause: { ...PAUSE, backOn: '2027-01-06', until: '2027-01-06T06:00:00.000Z' } }), true);
});

test('REFUSE: never on a checkout page, stored or built in (the order confirmation and the cancel page)', () => {
  for (const path of ['/thank-you', '/checkoutsuccess', '/checkoutcancel']) {
    assert.equal(classifyPopupPath(PAGES, path), 'checkout', `control: ${path} is a checkout page`);
    assert.equal(open({ pathKind: classifyPopupPath(PAGES, path) }), false, path);
  }
});

test('REFUSE (plan B3): a pause whose end has passed at the moment it would open never opens it', () => {
  assert.equal(open({ pause: { ...PAUSE, until: '2026-12-14T17:59:59.000Z' } }), false, 'one second past');
  assert.equal(open({ pause: { ...PAUSE, until: '2026-12-14T18:00:00.000Z' } }), false, 'exactly at the end');
  assert.equal(open({ pause: null }), false, 'no pause');
  assert.equal(open({ pause: { message: '  ', backOn: null, until: null } }), false, 'a blank message');
});

test('ALLOW (plan B3): a pause ending later, or with no end, opens it', () => {
  assert.equal(open({ pause: { ...PAUSE, until: '2026-12-14T18:00:01.000Z' } }), true);
  assert.equal(open({ pause: { message: 'Closed for now', backOn: null, until: null } }), true);
});

test('REFUSE (4.4): in the page view where it opened, the newsletter popup stays shut', () => {
  notePageView('/about');
  noteOrdersPauseOpened('/about');
  assert.equal(ordersPauseOpenedInThisView('/about'), true);
});

test('ALLOW (4.4, B8): on a later page view the newsletter popup may open, and with no pause it is never held', () => {
  notePageView('/about');
  noteOrdersPauseOpened('/about');
  notePageView('/shop');
  assert.equal(ordersPauseOpenedInThisView('/shop'), false, 'a later page view');
  notePageView('/about');
  assert.equal(ordersPauseOpenedInThisView('/about'), false, 'back on the first path is a new page view');
  assert.equal(ordersPauseOpenedInThisView('/contact'), false, 'nothing opened: the newsletter popup runs as today');
});

test('N7: the bar hands its button to the popup, which keeps it to return focus; nothing registered, nothing happens', () => {
  const button = { tagName: 'BUTTON' } as unknown as HTMLElement; // a stand-in element: only its identity is read
  const got: Array<HTMLElement | null> = [];
  const unregister = registerOrdersPauseOpener((from) => got.push(from));
  openOrdersPause(button);
  assert.deepEqual(got, [button]);
  unregister();
  openOrdersPause(button);
  assert.equal(got.length, 1, 'unregistered: the bar opens nothing');
});

/* The wiring, read from the client components' source with comments blanked (the `.tsx` files this runner cannot load). */
const read = (path: string) => stripComments(readFileSync(new URL(path, import.meta.url), 'utf8'));

test('wiring: the popup reads the engine provider\'s pause, decides by the rule above, and keeps the bar\'s button', () => {
  const popup = read('./index.tsx');
  assert.match(popup, /const pause = useSiteRenderer\(\)\.commerce\?\.ordersPause;/, 'the provider\'s pause (it follows the engine clock)');
  assert.doesNotMatch(popup, /siteData\??\.ordersPause/, 'never the site data\'s pause alone');
  assert.match(popup, /shouldOpenOrdersPause\(\{[^}]*inEffect: ordersPauseInEffect \}\)/, 'decided at open time by the engine rule');
  assert.ok(popup.indexOf('shouldOpenOrdersPause(') < popup.indexOf('writeSeen(ordersPauseSeenValue('), 'the visit memory is written only when it opens');
  assert.match(popup, /returnFocus\.current = from;/);
  assert.match(popup, /returnFocus=\{returnFocus\}/);
});

test('wiring: mounted before the newsletter popup; the newsletter popup checks the page view before it opens; the header gets the bar\'s way in', () => {
  const layout = read('../../app/sr/[site]/[v]/layout.tsx');
  const at = layout.indexOf('<OrdersPausePopup />');
  assert.ok(at > 0 && at < layout.indexOf('<EmailPopup'), 'before <EmailPopup>');
  const email = read('../HomeSections/EmailPopup/index.tsx');
  const fire = email.slice(email.indexOf('const fire = () => {'), email.indexOf('setOpen(true);', email.indexOf('const fire = () => {')));
  assert.ok(fire.indexOf('if (ordersPauseOpenedInThisView(pathname)) return;') > -1, 'the check is in fire');
  assert.ok(fire.indexOf('ordersPauseOpenedInThisView') < fire.indexOf('firedRef.current = true'), 'before it marks itself fired');
  const bridge = read('../Navigation/NavbarChrome.tsx');
  const navbar = bridge.slice(bridge.indexOf('<RendererNavbar'), bridge.indexOf('/>', bridge.indexOf('<RendererNavbar')));
  assert.match(navbar, /onOrdersPauseOpen=\{openOrdersPause\}/);
  assert.ok(navbar.indexOf('{...props}') < navbar.indexOf('onOrdersPauseOpen='), 'after the spread');
});

/* The engine pieces, drawn by the engine's own dist modules. */
type Any = ComponentType<Record<string, unknown>>;
async function engine(file: string): Promise<Any> {
  return ((await import(`${ENGINE}/${file}`)) as { default: Any }).default; // a dist leaf: its prop types are not resolved by path
}
async function inProvider(child: ReturnType<typeof createElement>, commerce?: Record<string, unknown>): Promise<string> {
  const { SiteRendererProvider } = (await import(`${ENGINE}/context/SiteRendererContext.js`)) as { SiteRendererProvider: ComponentType<Record<string, unknown>> }; // the same
  const html = renderToStaticMarkup(createElement(SiteRendererProvider, commerce ? { commerce } : null, child));
  return html.replaceAll('&#x27;', "'").replaceAll('&amp;', '&');
}
const NAV = [{ name: 'Home', slug: '', path: '/' }, { name: 'Shop', slug: 'shop', path: '/shop' }];

test('ALLOW: paused, the header draws the bar first, as one button, with the owner\'s message', async () => {
  const Navbar = await engine('chrome/Navbar.js');
  const html = await inProvider(createElement(Navbar, { siteName: 'Sample Bakery', navItems: NAV, onOrdersPauseOpen: openOrdersPause }), { paymentsProvider: 'stripe', ordersPause: PAUSE });
  const bar = html.indexOf('data-vivreal-role="orders-paused-bar"');
  assert.ok(bar > -1, 'the bar is drawn');
  assert.ok(html.indexOf('Back after the holidays!', bar) > bar, 'with the message');
  assert.match(html.slice(bar), /<button type="button" class="vr-opb-inner" aria-haspopup="dialog">/, 'one button, because the header was given the way in');
});

test('REFUSE (fleet safety): with no pause the header is byte-identical whether or not it is given the way in', async () => {
  const Navbar = await engine('chrome/Navbar.js');
  const commerce = { paymentsProvider: 'stripe' };
  const before = await inProvider(createElement(Navbar, { siteName: 'Sample Bakery', navItems: NAV }), commerce);
  const after = await inProvider(createElement(Navbar, { siteName: 'Sample Bakery', navItems: NAV, onOrdersPauseOpen: openOrdersPause }), commerce);
  assert.equal(after, before);
  assert.ok(!after.includes('orders-paused'), 'no bar');
});

test('ALLOW: the window carries the heading, the message, the date line and the one button, in the approved words', async () => {
  const Dialog = await engine('chrome/OrdersPausedDialog.js');
  const html = await inProvider(createElement(Dialog, { open: true, onClose: () => {}, message: PAUSE.message, backOn: PAUSE.backOn, timezone: 'America/Chicago', returnFocus: { current: null } }));
  assert.ok(html.includes('data-vivreal-role="orders-paused-dialog"'));
  for (const words of ["We're not taking orders right now", PAUSE.message, 'Orders open again on Tuesday, January 5, 2027.', 'Keep browsing']) {
    assert.ok(html.includes(words), words);
  }
  assert.equal(ORDERS_PAUSED_WORDS.heading, "We're not taking orders right now", 'W-S1 as passed by VP-OP');
  assert.equal(ORDERS_PAUSED_WORDS.button, 'Keep browsing', 'W-S3');
  const closed = await inProvider(createElement(Dialog, { open: false, onClose: () => {}, message: PAUSE.message }));
  assert.equal(closed, '', 'REFUSE: closed, nothing is in the page');
});
