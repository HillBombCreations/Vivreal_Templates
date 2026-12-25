/**
 * Release E, ORDER-PAUSE (plan `order-pause-plan.md` 4.4, SV-9 and SV-10): the business is not taking orders.
 *
 * VR_Client_API serves `ordersPause: { message, backOn, until }` at the top level of the site details ONLY while the
 * pause is in effect at its read (absent otherwise), so a site whose business never paused keeps exactly today's data.
 * This is the boundary: the value is handed to the site engine's own `readOrdersPause` (engine review 1 N2), which
 * collapses and clamps the message (SV-3), reads a bad date as none, and answers absent for anything without a usable
 * message. So no blank or raw message ever reaches the bar, the popup, the cart or a product's buy button.
 *
 * The engine's reader is passed in, not imported: the package's main entry pulls `next/link`, which plain Node cannot
 * load (the `darkRenderedHero.ts` precedent). Returned as a spread so an absent pause adds no key at all.
 *
 * NO `server-only` import, so this runs under `node --experimental-strip-types --test`.
 */
import type { OrdersPause, readOrdersPause } from '@hillbombcreations/site-renderer';

export function readSiteOrdersPause(raw: unknown, clean: typeof readOrdersPause): { ordersPause?: OrdersPause } {
  if (typeof raw !== 'object' || raw === null) return {};
  const pause = clean((raw as { ordersPause?: unknown }).ordersPause); // read as unknown; the engine's reader checks it
  return pause ? { ordersPause: pause } : {};
}
