/**
 * The decision half of `readBotVerdict()` (`./client.ts`), apart so `node --test` runs it under Next's real work
 * stores (`client.ts` imports `server-only`). Release E TPL-HEADERS-GATE (phase 0 fix 3 after part A5, `db683635`; F-SS-13).
 *
 * THE FAILURE IT CLOSES. On the shared server every page under `/sr/` returns no static params (design 6.3), so
 * Next classes the route static and a page's first request is an on-demand prerender. A `headers()` call inside
 * that prerender throws "Page changed from static to dynamic at runtime ... reason: headers" and the page answers
 * 500; a `try` around it cannot stop it, because Next marks the render before it throws. A shop or product page
 * reaches it through the product read (phase 0 part A5: a shop page answered 500 on the function).
 *
 * THE RULE. Read the request only where the render may (`mayReadRequest`, the branch's `mayReadQuery()` gate: a
 * request render, or the build's own prerender, where the read makes the page bail to dynamic as before).
 * Anywhere else answer `'0'` (not a bot) without calling `headers()`. That is also the only right verdict for a
 * shared cached page: one visitor's verdict must not shape the copy every visitor is served.
 *
 * Fails open to `'0'` when the read throws (no request scope), as `readBotVerdict()` always did.
 */
import { BOT_VERDICT_HEADER } from '../botVerdict.ts';

/** The `get` half of Next's `headers()` result. */
export interface VerdictHeaders {
  get(name: string): string | null;
}

export async function readBotVerdictWith(
  mayReadRequest: () => boolean,
  readHeaders: () => Promise<VerdictHeaders>,
): Promise<'0' | '1'> {
  if (!mayReadRequest()) return '0';
  try {
    const h = await readHeaders();
    return h.get(BOT_VERDICT_HEADER) === '1' ? '1' : '0';
  } catch {
    return '0';
  }
}
