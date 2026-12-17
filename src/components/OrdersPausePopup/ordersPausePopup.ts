/**
 * Release E, ORDER-PAUSE (plan `order-pause-plan.md` 4.4; owner answer "Popup once, then banner"): when the orders
 * paused popup opens by itself, and the page view mark the newsletter popup reads.
 *
 * The engine's `OrdersPausedDialog` is presentational (engine review 1 N5): this app owns when it opens.
 *  - Once per visit (SV-16): `sessionStorage` key `vivreal_orders_pause_seen`, value `<backOn or ''>|<message>`, so a
 *    changed message or date opens it again in the same visit. Written only when it opens.
 *  - Never on a checkout page (`classifyPopupPath`'s `checkout`): a shopper who just paid, or backed out of paying.
 *  - Only while the pause is still in effect at the moment it opens (plan revision 1, B3). A child effect runs before
 *    the engine provider's own, so on a page served after `until` the context still holds the pause at that moment;
 *    `inEffect` is the engine's `ordersPauseInEffect`, run on the value the site data carried (never on stored data).
 *  - At most one window per page view (4.4): the newsletter popup does not open in a page view where this one opened.
 *
 * Pure and free of React and `@/` imports, so it runs under `node --test`; `./index.tsx` is the thin call site.
 */
import type { PopupPathKind } from '../HomeSections/EmailPopup/popupPolicy.ts';

/** SV-16, the popup's memory for one visit (one tab). */
export const ORDERS_PAUSE_SEEN_KEY = 'vivreal_orders_pause_seen';

/** The pause as the site data and the engine context carry it (SV-10). */
export interface PopupPause {
  message: string;
  backOn?: string | null;
  until?: string | null;
}

/** SV-16's value: `<backOn or ''>|<message>`. */
export function ordersPauseSeenValue(pause: PopupPause): string {
  return `${pause.backOn ?? ''}|${pause.message}`;
}

/** Whether the popup opens by itself on this page view. */
export function shouldOpenOrdersPause({
  pause,
  pathKind,
  seen,
  nowMs,
  inEffect,
}: {
  pause: PopupPause | null | undefined;
  pathKind: PopupPathKind;
  /** What `ORDERS_PAUSE_SEEN_KEY` holds for this visit, or null. */
  seen: string | null;
  nowMs: number;
  inEffect: (pause: PopupPause, nowMs: number) => boolean;
}): boolean {
  if (!pause) return false;
  if (pathKind === 'checkout') return false;
  if (!inEffect(pause, nowMs)) return false;
  return seen !== ordersPauseSeenValue(pause);
}

/*
 * The page view mark and the bar's way in. Module scope on purpose: the popup, the header bar and the newsletter
 * popup are separate client components of one page, and none is mounted inside another.
 */
let openedOnPath: string | null = null;
let opener: ((from: HTMLElement | null) => void) | null = null;

/** The orders paused popup opened on this page view (`path`, the visitor's path). */
export function noteOrdersPauseOpened(path: string): void {
  openedOnPath = path;
}

/** A page view of `path` began: a mark left by another page view is cleared. */
export function notePageView(path: string): void {
  if (openedOnPath !== null && openedOnPath !== path) openedOnPath = null;
}

/** Whether the orders paused popup opened in this page view of `path`; the newsletter popup then stays shut. */
export function ordersPauseOpenedInThisView(path: string): boolean {
  return openedOnPath === path;
}

/** The popup registers how it opens; the answer unregisters it (only if it is still the one registered). */
export function registerOrdersPauseOpener(open: (from: HTMLElement | null) => void): () => void {
  opener = open;
  return () => {
    if (opener === open) opener = null;
  };
}

/** The header bar's button: open the popup, returning focus to `from` when it closes (engine review 2 N7). */
export function openOrdersPause(from: HTMLElement | null): void {
  opener?.(from);
}
