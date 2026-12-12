/**
 * TPL-F418 test support: the engine's own cart window and choices, rendered to markup from the props
 * Templates' mapper (src/lib/cart/cartWindow.ts) gives them, and the engine's dist source for the few
 * checks that read how it is written. The engine modules are loaded by their dist path, as
 * src/components/Navigation/f917Hookups.test.ts loads the header (a dist leaf, not the barrel).
 *
 * A cart state is built from one base (`cartState`): a live Stripe shop with no cart settings saved,
 * one line, nothing refused. Every test names only what it changes.
 */
import { readFileSync } from 'node:fs';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CartChoicesProps } from '@hillbombcreations/site-renderer';
import { readCartSettings } from '../lib/cart/cartSettings.ts';
import {
  cartWindowChoices,
  cartWindowProps,
  type CartChoicesInput,
  type CartWindowHandlers,
  type CartWindowProps,
  type CartWindowState,
} from '../lib/cart/cartWindow.ts';

const ENGINE_DIST = new URL('../../node_modules/@hillbombcreations/site-renderer/dist/', import.meta.url);

/*
 * Engine 1.106.0 (CONTRAST-GUARD fix pass 4, engine 4fafe24): the cart's fixed neutrals, made for a white window,
 * take their ink, line and ground from the site's surface tokens. These are the classes the engine now draws where
 * 1.105.2 drew `text-black/55` and `text-black/50` (the muted label and the unpicked time), and `border-black/10`
 * (a day, More and the phone control's line).
 */
/** The cart's muted words: 72% of the site's text over its surface. */
export const CART_MUTED_LABEL = 'text-[color-mix(in_srgb,var(--text-primary,#0b1220)_72%,var(--surface,#fff))]';
/** The cart's quiet line: 14% of the site's text. */
export const CART_LINE = 'border-[color-mix(in_srgb,var(--text-primary,#0b1220)_14%,transparent)]';
/** A text field's line in the cart (the ZIP box, the note, the code box): 62% of the site's text over its surface. */
export const CART_FIELD_LINE = 'border-[color-mix(in_srgb,var(--text-primary,#0b1220)_62%,var(--surface,#fff))]';

/** `text` as a literal inside a regular expression. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

type AnyComponent = ComponentType<Record<string, unknown>>;

async function engineComponent(file: string): Promise<AnyComponent> {
  const mod = (await import(new URL(file, ENGINE_DIST).href)) as { default: AnyComponent }; // a dist leaf: its prop types are not resolved by path
  return mod.default;
}

async function render(file: string, props: Record<string, unknown>): Promise<string> {
  const { SiteRendererProvider } = (await import(new URL('context/SiteRendererContext.js', ENGINE_DIST).href)) as {
    SiteRendererProvider: ComponentType<{ children?: unknown }>;
  }; // the same
  const html = renderToStaticMarkup(createElement(SiteRendererProvider, null, createElement(await engineComponent(file), props)));
  // An apostrophe and an ampersand read as the shopper reads them, so a word compares as written.
  return html.replaceAll('&#x27;', "'").replaceAll('&amp;', '&');
}

/** The engine's cart window, drawn from the mapper's props (plus Checkout and the focus handle, as the dialog passes them). */
export async function renderCartWindow(
  props: CartWindowProps,
  extra: { onCheckout?: () => void; onQuestionBox?: (productId: string, element: HTMLInputElement | null) => void } = {},
): Promise<string> {
  return render('chrome/CartDialog.js', { ...props, onCheckout: extra.onCheckout ?? (() => {}), ...(extra.onQuestionBox ? { onQuestionBox: extra.onQuestionBox } : {}) });
}

/** The engine's cart choices, drawn from the mapper's props. */
export async function renderCartChoices(props: CartChoicesProps): Promise<string> {
  return render('chrome/CartChoices.js', props as unknown as Record<string, unknown>); // the engine's own prop type, passed through
}

/** The engine's cart words module (`cartWords.ts`), the one copy every cart part draws. */
export async function engineCartWords(): Promise<Record<string, unknown>> {
  return (await import(new URL('chrome/cartWords.js', ENGINE_DIST).href)) as Record<string, unknown>; // a dist leaf
}

/** A dist file's source text, for a check of how the engine is written. */
export function engineSource(file: string): string {
  return readFileSync(new URL(file, ENGINE_DIST), 'utf8');
}

const noop = () => {};

/** Handlers that do nothing, for a drawing. */
export const NO_HANDLERS: CartWindowHandlers = Object.freeze({
  onClose: noop,
  onSetQty: noop,
  onApplyCode: async () => {},
  onRemoveCode: noop,
  onAnswer: noop,
  onJoin: noop,
});

/** The choices of a cart with no settings saved: no way to pick, nothing asked. */
export function choicesInput(over: Partial<CartChoicesInput> = {}): CartChoicesInput {
  return {
    settings: readCartSettings(undefined),
    choices: [],
    kind: null,
    onKind: noop,
    shipping: { show: 'none' },
    shipRateId: null,
    onShipRateId: noop,
    radiusMiles: null,
    zip: '',
    onZip: noop,
    onCheckZip: noop,
    checkingZip: false,
    delivery: null,
    deliveryOn: null,
    onDeliveryOn: noop,
    pickupDays: [],
    pickupAt: null,
    onPickupAt: noop,
    timeZone: 'America/Chicago',
    zoneNote: null,
    noPickupTimes: false,
    note: '',
    onNote: noop,
    disabled: false,
    ...over,
  };
}

/** One line, a sourdough loaf at $9.00. */
export const ONE_LINE = Object.freeze([
  { id: 'loaf', name: 'Sourdough loaf', priceEach: 9, quantity: 1, priceWas: null, atCap: false, shippingNote: 'Shipping calculated at checkout' },
]);

/** The base cart state, with `over` applied. */
export function cartState(over: Partial<CartWindowState> = {}): CartWindowState {
  const settings = over.settings ?? readCartSettings(undefined);
  return {
    open: true,
    loading: false,
    settings,
    logoUrl: '/logo.png',
    siteName: 'Sample Bakery',
    favicon: undefined,
    lines: ONE_LINE.map((l) => ({ ...l })),
    questions: [],
    answers: {},
    answerNeeded: null,
    showsPromo: false,
    appliedCode: null,
    discount: 0,
    codeError: null,
    applyingCode: false,
    choices: cartWindowChoices(choicesInput({ settings })),
    ruleNotice: null,
    deliveryLine: null,
    noWayToGetOrder: false,
    stockNotice: null,
    refused: null,
    saleEnded: false,
    subtotal: 9,
    total: 9,
    salesTax: false,
    totalLeavesOut: null,
    shippingLine: null,
    belowMinimum: null,
    joinBusinessName: null,
    joinTicked: false,
    checkoutError: null,
    choiceMissing: false,
    ...over,
  };
}

/** The opening tag of the last `<button` before `text` in `html` (the button whose words or label it is). */
export function buttonTagBefore(html: string, text: string): string {
  const at = html.indexOf(text);
  if (at < 0) throw new Error(`no ${text} in the drawing`);
  const start = html.lastIndexOf('<button', at);
  if (start < 0) throw new Error(`no button before ${text}`);
  return html.slice(start, html.indexOf('>', start) + 1);
}

/** The class tokens of a tag. */
export function classTokens(tag: string): string[] {
  return (/\bclass="([^"]*)"/.exec(tag)?.[1] ?? '').split(/\s+/).filter(Boolean);
}

/** The window drawn for `over`. */
export async function drawCart(over: Partial<CartWindowState> = {}, handlers: CartWindowHandlers = NO_HANDLERS): Promise<string> {
  return renderCartWindow(cartWindowProps(cartState(over), handlers));
}
