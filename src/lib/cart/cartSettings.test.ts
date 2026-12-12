/**
 * Owner ideas 2026-10-29, T13 and T15 (plan 3.9, 3.10): the cart's settings,
 * its delivery words, and what checkout sends.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  CART_DEFAULTS,
  cartNeedsChoices,
  checkoutChoice,
  checkoutExtras,
  choiceBlock,
  currentKind,
  FULFILMENT_LABELS,
  NO_PICKUP_TIMES,
  cleanNote,
  deliveryTotalLine,
  forwardedCheckoutExtras,
  fulfilmentChoices,
  minimumLine,
  readCartSettings,
  readDeliveryQuote,
} from './cartSettings.ts';
import { CHECKOUT_SHOP_RULE, checkoutRefusal } from '../checkoutRequest.ts';
import * as cartSettingsModule from './cartSettings.ts';
import { cartWindowChoices } from './cartWindow.ts';
import { buttonTagBefore, choicesInput, drawCart, renderCartChoices } from '../../testSupport/cartWindowRender.ts';
// The renderer's REAL pickup rule, by relative path: the package entry imports next/link.
import { pickupWindows } from '../../../node_modules/@hillbombcreations/site-renderer/dist/lib/pickupWindows.js';

const dialog = fs.readFileSync(new URL('../../components/Navigation/CartDialog.tsx', import.meta.url), 'utf8');
// TPL-F418: the drawing is the engine's window; Templates' mapper decides each part's props.
const cartWindow = fs.readFileSync(new URL('./cartWindow.ts', import.meta.url), 'utf8');

test('REFUSE: absent settings are today\'s cart, word for word', async () => {
  const s = readCartSettings(undefined);
  assert.deepEqual(
    { title: s.title, emptyText: s.emptyText, checkoutLabel: s.checkoutLabel },
    { title: 'Your cart', emptyText: 'Your cart is empty', checkoutLabel: 'Proceed to checkout' },
  );
  assert.equal(s.note.on, false);
  assert.equal(s.pickup.on, false);
  assert.equal(s.minimumOrder, null);
  assert.equal(s.showPromo, true);
  assert.deepEqual(checkoutExtras({ note: '', zip: '' }), {}, 'no choice sends nothing: today\'s checkout body');
  assert.equal(cartNeedsChoices(s, { deliveryOn: true, ships: true }), false, 'the quick card and Buy now check out as before');
  assert.equal(s.saved, false);
  // The dialog draws those values, nowhere a second literal.
  for (const word of [CART_DEFAULTS.title, CART_DEFAULTS.emptyText, CART_DEFAULTS.checkoutLabel]) {
    assert.ok(!dialog.includes(`>${word}<`), `"${word}" is no longer hard-coded in the dialog`);
  }
  assert.match(cartWindow, /title: state\.settings\.title,/);
  assert.match(cartWindow, /emptyText: state\.settings\.emptyText,/);
  assert.match(cartWindow, /checkoutLabel: state\.settings\.checkoutLabel,/);
  // The engine's window draws them: the defaults, and an owner's own words in their place.
  const html = await drawCart();
  assert.ok(html.includes('>Your cart<') && html.includes('>Proceed to checkout<'));
  assert.ok((await drawCart({ lines: [] })).includes('>Your cart is empty<'));
  const own = await drawCart({ settings: readCartSettings({ title: 'Your bag', emptyText: 'Nothing here yet', checkoutLabel: 'Pay now' }) });
  assert.ok(own.includes('>Your bag<') && own.includes('>Pay now<'));
  assert.ok(!own.includes('>Your cart<') && !own.includes('>Proceed to checkout<'), 'no default beside the owner\'s words');
});

test('ALLOW: custom words are read; REFUSE: an empty or over-long word falls back', () => {
  const s = readCartSettings({ title: ' Your bag ', emptyText: 'Nothing here yet', checkoutLabel: 'Pay now', note: { on: true, label: 'Allergies?' } });
  assert.deepEqual([s.title, s.emptyText, s.checkoutLabel, s.note.label], ['Your bag', 'Nothing here yet', 'Pay now', 'Allergies?']);
  const bad = readCartSettings({ title: 'x'.repeat(41), emptyText: '', checkoutLabel: 7, note: { on: 'yes' }, pickup: { on: true, noticeMinutes: 7, daysAhead: 99 }, minimumOrder: -5 });
  assert.equal(bad.title, 'Your cart');
  assert.equal(bad.emptyText, 'Your cart is empty');
  assert.equal(bad.checkoutLabel, 'Proceed to checkout');
  assert.equal(bad.note.on, false, 'only a real true switches the note on');
  assert.deepEqual(bad.pickup, { on: true, noticeMinutes: 120, daysAhead: 7 });
  assert.equal(bad.minimumOrder, null);
  assert.equal(readCartSettings('junk').title, 'Your cart');
});

test('REFUSE: under the minimum the button stays disabled; ALLOW: exactly at it', async () => {
  assert.equal(minimumLine(15, 20), 'Minimum order $20. Add $5 more.');
  assert.equal(minimumLine(19.99, 20), 'Minimum order $20. Add $0.01 more.');
  assert.equal(minimumLine(20, 20), null);
  assert.equal(minimumLine(0.1 + 0.2, 0.3), null, 'compared in cents, not floats');
  assert.equal(minimumLine(5, null), null);
  assert.match(dialog, /const belowMinimum = minimumLine\(total, settings\.minimumOrder\);/, 'on the total after the code');
  assert.match(dialog, /belowMinimum,\n/, 'the dialog hands its minimum line to the window');
  assert.match(cartWindow, /belowMinimum: state\.belowMinimum,/);
  const below = await drawCart({ belowMinimum: minimumLine(15, 20) });
  assert.match(buttonTagBefore(below, '>Proceed to checkout<'), /\bdisabled=""/, 'Checkout is off below the minimum');
  assert.ok(below.includes('Minimum order $20. Add $5 more.'));
  assert.doesNotMatch(buttonTagBefore(await drawCart({ belowMinimum: minimumLine(20, 20) }), '>Proceed to checkout<'), /\bdisabled=""/, 'on at it');
});

test('ALLOW: the promo box hides when switched off', async () => {
  assert.equal(readCartSettings({ showPromo: false }).showPromo, false);
  // F426 D4 (release C): the dialog asks one rule, the switch AND the plan.
  assert.match(dialog, /showsPromo: showsPromoBox\(settings, siteData\?\.tier\),/);
  assert.match(cartWindow, /\.\.\.\(state\.showsPromo \? \{ onApplyCode: on\.onApplyCode, onRemoveCode: on\.onRemoveCode \} : \{\}\)/);
  assert.ok(!(await drawCart({ showsPromo: false })).includes('Promo code'), 'no box when the rule says no');
  assert.ok((await drawCart({ showsPromo: true })).includes('Promo code'), 'control: the box when it says yes');
});

test('ALLOW: a pickup time and a note ride checkout; the note is cleaned and capped', () => {
  assert.deepEqual(checkoutExtras({ note: '  Ring twice ', kind: 'pickup', pickupAt: '2026-11-04T21:00:00.000Z' }), {
    note: 'Ring twice',
    fulfilment: { kind: 'pickup', pickupAt: '2026-11-04T21:00:00.000Z' },
  });
  assert.equal(cleanNote(`a${String.fromCharCode(0)}b${String.fromCharCode(7)}c\nd`), 'abc\nd');
  assert.equal(cleanNote('x'.repeat(300)).length, 250);
  assert.deepEqual(checkoutExtras({ kind: 'delivery', zip: '6061' }), {}, 'a delivery with no valid ZIP sends nothing');
});

test('REFUSE: checkout never forwards a fee, and nothing without a site id', () => {
  const browser = { note: 'hi', fulfilment: { kind: 'delivery', zip: '60614', fee: 1, feeCents: 0 }, fee: 5, deliveryFee: 2, products: [] };
  const out = forwardedCheckoutExtras(browser, true);
  assert.deepEqual(out, { note: 'hi', fulfilment: { kind: 'delivery', zip: '60614' } });
  assert.ok(!/fee/i.test(JSON.stringify(out)));
  assert.deepEqual(forwardedCheckoutExtras(browser, false), {});
  // Review B3: ship is a real choice now; an unknown kind is still dropped.
  assert.deepEqual(forwardedCheckoutExtras({ fulfilment: { kind: 'ship' } }, true), { fulfilment: { kind: 'ship' } });
  assert.deepEqual(forwardedCheckoutExtras({ fulfilment: { kind: 'drone' } }, true), {});
  const route = fs.readFileSync(new URL('../../app/api/checkout/route.ts', import.meta.url), 'utf8');
  assert.match(route, /const extras = forwardedCheckoutExtras\(body, Boolean\(siteId\)\);/);
  assert.match(route, /\.\.\.extras,/);
});

test('ALLOW: the cart shows the server\'s delivery words and total line; REFUSE: malformed answers show nothing', async () => {
  const inArea = readDeliveryQuote({ lines: [], delivery: { inArea: true, feeCents: 500, freeOverCents: 4000, minimumCents: null, waived: false, words: 'We deliver to 60614. Delivery $5.' } });
  assert.equal(inArea?.words, 'We deliver to 60614. Delivery $5.');
  assert.equal(deliveryTotalLine(inArea), 'Delivery $5');
  assert.equal(deliveryTotalLine(readDeliveryQuote({ delivery: { inArea: true, feeCents: 500, waived: true, words: 'Free delivery.' } })), 'Delivery free');
  const out = readDeliveryQuote({ delivery: { inArea: false, feeCents: null, waived: false, words: "We don't deliver to 60614 yet." } });
  assert.equal(deliveryTotalLine(out), null);
  assert.equal(readDeliveryQuote({ delivery: { inArea: 'yes', words: 'x' } }), null);
  assert.equal(readDeliveryQuote({ lines: [] }), null);
  // F54 L-10 D6 moved the "Pickup is available." rule into deliveryAnswerLine (f54Cart.test.ts pins it).
  assert.match(cartWindow, /deliveryAnswer: input\.delivery \? deliveryAnswerLine\(input\.delivery, input\.choices\.includes\("pickup"\)\) : null,/);
  const drawn = await renderCartChoices(cartWindowChoices(choicesInput({ choices: ['delivery'], kind: 'delivery', zip: '60614', delivery: inArea })));
  assert.ok(drawn.includes('We deliver to 60614. Delivery $5.'), 'the server\'s words, drawn');
  assert.ok(!(await renderCartChoices(cartWindowChoices(choicesInput({ choices: ['delivery'], kind: 'delivery', zip: '60614', delivery: null })))).includes('We deliver to'));
});

test('ALLOW: once saved, pickup and delivery are offered together only when Local delivery is on and shown', () => {
  const s = readCartSettings({});
  assert.deepEqual(fulfilmentChoices(s, { deliveryOn: true, ships: false }), ['pickup', 'delivery']);
  assert.deepEqual(fulfilmentChoices(s, { deliveryOn: false, ships: false }), ['pickup']);
  assert.deepEqual(fulfilmentChoices(readCartSettings({ showDelivery: false }), { deliveryOn: true, ships: false }), ['pickup']);
  assert.equal(cartNeedsChoices(s, { deliveryOn: true, ships: false }), true, 'the quick card opens the cart to choose');
});

/* ── review B3 (owner decision 2026-10-29: opt-in, plus Ship) ──────────── */

const ON = { deliveryOn: true, ships: true };

test('REFUSE (B3): no values.cart, delivery on, ships: the checkout body is today\'s and nothing else', () => {
  const settings = readCartSettings(undefined);
  const choices = fulfilmentChoices(settings, ON);
  assert.deepEqual(choices, [], 'no choice radio at all');
  const kind = currentKind(choices, null);
  assert.equal(kind, null);
  // Whatever the shopper's state holds, nothing new is sent.
  const extras = checkoutExtras(checkoutChoice({ settings, choices, kind, note: 'typed anyway', pickupAt: '2026-11-04T21:00:00.000Z', zip: '60614' }));
  assert.deepEqual(extras, {});
  assert.equal(cartNeedsChoices(settings, ON), false, 'Buy now checks out as today');
  assert.equal(choiceBlock({ settings, kind, pickupOffered: false, pickupAt: null, deliveryInArea: false }), null, 'nothing blocks checkout');
  // F58 and F59 add the picked delivery day and shipping rate to the same call; checkoutChoice drops each
  // for another way or with no setting (deliveryDay.test.ts, shipping.test.ts).
  // Release C (F642): the extras gain the Square answers beside these, sent
  // only when a question was answered (cartAsks.questions.test.ts), so this
  // cart's body is still exactly these.
  assert.match(dialog, /extras: \{\s*\.\.\.checkoutExtras\(checkoutChoice\(\{ settings, choices, kind, note, pickupAt, zip, deliveryOn: deliveryDay, shipRateId \}\)\),/, 'the dialog sends exactly this');
  assert.match(dialog, /const kind = currentKind\(choices, pickedKind\);/);
});

test('ALLOW (B3): saved settings and a shop that ships default to "Ship it to me", which sends kind ship', () => {
  const settings = readCartSettings({ title: 'Your bag' });
  const choices = fulfilmentChoices(settings, ON);
  assert.deepEqual(choices, ['ship', 'pickup', 'delivery']);
  const kind = currentKind(choices, null);
  assert.equal(kind, 'ship');
  assert.equal(FULFILMENT_LABELS.ship, 'Ship it to me');
  assert.deepEqual(checkoutExtras(checkoutChoice({ settings, choices, kind, note: '', pickupAt: null, zip: '' })), { fulfilment: { kind: 'ship' } });
  assert.equal(choiceBlock({ settings, kind, pickupOffered: false, pickupAt: null, deliveryInArea: false }), null);
  assert.deepEqual(forwardedCheckoutExtras({ fulfilment: { kind: 'ship', fee: 9 } }, true), { fulfilment: { kind: 'ship' } }, 'the route forwards ship, never a fee');
});

test('ALLOW (B3): Pickup works when chosen, with a time when pickup times are on', () => {
  const settings = readCartSettings({ pickup: { on: true, noticeMinutes: 60, daysAhead: 3 } });
  const choices = fulfilmentChoices(settings, ON);
  const kind = currentKind(choices, 'pickup');
  assert.equal(kind, 'pickup');
  assert.equal(choiceBlock({ settings, kind, pickupOffered: true, pickupAt: null, deliveryInArea: false }), 'pick-a-time');
  const extras = checkoutExtras(checkoutChoice({ settings, choices, kind, note: '', pickupAt: '2026-11-04T21:00:00.000Z', zip: '' }));
  assert.deepEqual(extras, { fulfilment: { kind: 'pickup', pickupAt: '2026-11-04T21:00:00.000Z' } });
  assert.equal(currentKind(['pickup'], 'delivery'), 'pickup', 'a pick no longer offered falls back to the default');
});

test('REFUSE (review note 2): pickup times on with none offered says so and blocks, never a doomed checkout', async () => {
  const settings = readCartSettings({ pickup: { on: true } });
  assert.equal(choiceBlock({ settings, kind: 'pickup', pickupOffered: false, pickupAt: null, deliveryInArea: false }), 'no-pickup-times');
  assert.equal(NO_PICKUP_TIMES, 'No pickup times right now.');
  assert.ok((await renderCartChoices(cartWindowChoices(choicesInput({ noPickupTimes: true })))).includes(NO_PICKUP_TIMES));
  assert.ok(!(await renderCartChoices(cartWindowChoices(choicesInput({ noPickupTimes: false })))).includes(NO_PICKUP_TIMES), 'control');
  assert.match(dialog, /noPickupTimes: blocked === "no-pickup-times",/);
  assert.match(cartWindow, /checkoutDisabled: state\.choiceMissing,/, 'the block keeps Checkout off');
});

test('REFUSE: a shop rule keeps the cart open with its own words; an unknown code does not pass', () => {
  for (const code of ['BELOW_MINIMUM', 'BELOW_DELIVERY_MINIMUM', 'OUT_OF_AREA', 'PICKUP_UNAVAILABLE']) {
    const r = checkoutRefusal(409, 'upstream text', { errorCode: code, ownerSafe: true });
    assert.equal(r.reason, CHECKOUT_SHOP_RULE, code);
    assert.ok(!r.error.includes('upstream text'));
  }
  assert.equal(checkoutRefusal(409, 'x', { errorCode: 'PICKUP_UNAVAILABLE' }).error, 'This pickup time is no longer available. Pick another.');
  assert.equal(checkoutRefusal(409, 'x', { errorCode: 'constructor' }).reason, undefined, 'never resolved through the prototype');
  // The notice now drops a pickup suggestion when Pickup is off (f54Cart.test.ts); still set, still returns.
  // F58 and F59 add one line each between them: a day or a rate checkout no longer takes is asked again
  // (deliveryDay.test.ts, shipping.test.ts); nothing else is cleared.
  assert.match(dialog, /if \(err instanceof CheckoutShopRuleError\) \{\s*setRuleNotice\(shopRuleWords\(err\.code, err\.message, cartOffersPickup, zip\)\);\s*\/\/[^\n]*\n\s*if \(err\.code === "DELIVERY_DAY_UNAVAILABLE"\) void onCheckZip\(\);\s*\/\/[^\n]*\n\s*if \(err\.code === "SHIPPING_RATE_UNAVAILABLE"\) setPickedRate\(null\);\s*return;/, 'the code and choices are kept');
});

test('REFUSE: the two shortcuts past the cart (Added to bag, Buy now) open it when a choice is needed', () => {
  for (const rel of ['../../components/PageTemplates/ProductDetailClient/FloatingCartDialog.tsx', '../cartAdapter.ts']) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    // Release C (SQP-T3): both doors read the settings and ways once, then ask
    // `cartNeedsChoices` (with the Square question, cartAsks.doors.test.ts).
    assert.ok(
      src.includes('const ways = { deliveryOn: deliveryConfigOf(siteData?.pageConfigs)?.enabled === true, ships: shipsOrders(siteData?.businessInfo) };'),
      `${rel} reads the shop's ways`,
    );
    const ask = src.indexOf('cartNeedsChoices(settings, ways)');
    assert.ok(ask > 0, `${rel} asks first`);
    assert.ok(ask < src.indexOf('await handleCheckout('), `${rel} asks before checking out`);
  }
});

test('REFUSE: the cart quote forwards only a cleaned ZIP and this site\'s id, never a fee', () => {
  const route = fs.readFileSync(new URL('../../app/api/cart-quote/route.ts', import.meta.url), 'utf8');
  assert.match(route, /cleanZip\(rawFulfilment\.zip\)/);
  assert.match(route, /zip && siteId \? \{ siteId, fulfilment: \{ kind: "delivery", zip \} \} : \{\}/);
  assert.ok(!/fee/i.test(route.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')), 'no fee anywhere in the code');
});

// F426 D4, the tier half (release C): Free and Basic shops cannot make promo
// codes (tier-quotas couponsEnabled false), so their carts draw no code box.
// Read through the module namespace, so at a base without the rule each row
// fails on its own assertion rather than the file failing to load.

function promoRule(): { showsPromoBox: (s: ReturnType<typeof readCartSettings>, tier: unknown) => boolean } {
  const ns = cartSettingsModule as unknown as Record<string, unknown>; // named exports, checked below
  assert.equal(typeof ns.showsPromoBox, 'function', 'cartSettings exports showsPromoBox');
  return ns as unknown as { showsPromoBox: (s: ReturnType<typeof readCartSettings>, tier: unknown) => boolean }; // checked above
}

test('ALLOW (F426 D4): a Pro or Enterprise shop with the switch on draws the promo code box', () => {
  const { showsPromoBox } = promoRule();
  for (const tier of ['pro', 'enterprise', ' Pro ', 'ENTERPRISE']) {
    assert.equal(showsPromoBox(readCartSettings(undefined), tier), true, `tier ${JSON.stringify(tier)}`);
  }
});

test('REFUSE (F426 D4): a Free or Basic shop, or one with no known plan, draws no promo code box', () => {
  const { showsPromoBox } = promoRule();
  for (const tier of ['free', 'basic', 'Basic', undefined, null, '', 'starter', 'pro-legacy', 3]) {
    assert.equal(showsPromoBox(readCartSettings(undefined), tier), false, `tier ${JSON.stringify(tier)}`);
  }
  assert.equal(showsPromoBox(readCartSettings({ showPromo: false }), 'pro'), false, 'the owner switch still hides it');
  assert.doesNotMatch(dialog, /&& settings\.showPromo \? \(/, 'the dialog never draws the box on the switch alone');
});

// F429 part 2 (release C; QR-18 2b; walk D-12): the pickup day row offers only
// days with a time left, read off the renderer's real `pickupWindows`.
// TPL-F418: the days are read in the dialog now (CartChoices moved whole into the engine).
const choices = dialog;

function offeredDays(): <T extends { times: readonly unknown[] }>(days: readonly T[]) => T[] {
  const ns = cartSettingsModule as unknown as Record<string, unknown>; // named exports, checked below
  assert.equal(typeof ns.pickupDaysOffered, 'function', 'cartSettings exports pickupDaysOffered');
  return ns.pickupDaysOffered as <T extends { times: readonly unknown[] }>(days: readonly T[]) => T[]; // checked above
}

/** Open daily 9am to 5pm in Chicago; 5:30pm there on Friday 20 November 2026, past today's last time. */
const LATE_TODAY = pickupWindows({
  hours: { weekly: ['Daily: 9am to 5pm'] },
  timeZone: 'America/Chicago',
  now: new Date('2026-11-20T23:30:00.000Z'),
  noticeMinutes: 120,
  daysAhead: 2,
});

test('REFUSE (F429 part 2): today with no times left is not offered', () => {
  assert.equal(LATE_TODAY[0]?.date, '2026-11-20', 'control: the renderer still returns today');
  assert.equal(LATE_TODAY[0]?.times.length, 0, 'control: with no times left');
  const offered = offeredDays()(LATE_TODAY);
  assert.equal(offered.some((d) => d.date === '2026-11-20'), false, 'a day with no time is not a button');
  assert.doesNotMatch(choices, /No pickup times this day/, 'the cart never draws an empty day to explain');
});

test('ALLOW (F429 part 2): a day with times left is offered, in order, with its times', () => {
  const offered = offeredDays()(LATE_TODAY);
  assert.deepEqual(offered.map((d) => d.date), ['2026-11-21', '2026-11-22']);
  assert.ok(offered.every((d) => d.times.length > 0));
  assert.match(choices, /pickupDaysOffered\(\s*pickupWindows\(/, 'the cart offers the filtered days');
});
