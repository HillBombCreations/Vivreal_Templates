/**
 * F749 (release D, design-f749-seasonal-products.md 4, 5.4; SV-25): a product
 * out of season, as VR_Client_API #146 sends it beside `purchasable: false`
 * (`seasonOut`, on the list and in a checkout 409's `items[]`), and the cart's
 * words for it (VP-03 W-749-B1 with its FIX line, W-749-B2, W-749-B3 as
 * settled by S-1, "cart").
 *
 * Plain Node (no imports): the product mapper and the checkout reader run under
 * `node --test`. The shopper's day label ("Back on Sep 1", "Coming Dec 20",
 * "Season over") is the engine's `seasonOutLabel`, which the cart passes in, so
 * the card, the product page and the cart say the same words.
 */

export type SeasonOut = { kind: 'back' | 'coming'; day: string } | { kind: 'over' };

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A well-formed `seasonOut`, or `undefined`: a malformed one reads as none (the item keeps today's words). */
export function readSeasonOut(value: unknown): SeasonOut | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const { kind, day } = value as { kind?: unknown; day?: unknown };
  if (kind === 'over') return { kind: 'over' };
  if ((kind === 'back' || kind === 'coming') && typeof day === 'string' && DAY_KEY.test(day)) return { kind, day };
  return undefined;
}

/** W-749-B3 (S-1): the cart's headline when EVERY refused line is out of season. */
export const SEASON_ONLY_HEADLINE = 'Something in your cart is out of season. Remove it, then check out again.';

/**
 * W-749-B1: one refused line out of season, on a line of its own. `label` is the
 * engine's `seasonOutLabel` for it ("Back on Sep 1", "Coming Dec 20"). The "over"
 * form is the auditor's FIX: "The season for {product} is over."
 */
export function seasonLineWords(name: string, seasonOut: SeasonOut, label: string | undefined): string {
  if (seasonOut.kind === 'over' || !label) return `The season for ${name} is over.`;
  return `${name} is out of season. ${label}.`;
}

function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}

/**
 * W-749-B2: the total line naming each line it leaves out, with its reason.
 * "Without Peach galette, which is out of season." / "Without Peach galette and
 * Lemon bars, which are out of season." / "Without Peach galette, which is out of
 * season, and Rye loaf, which is no longer available." With no season line it is
 * exactly today's line (`withoutRefusedLine`); with nothing left out, null.
 */
export function withoutRefusedLineWithReasons(lines: ReadonlyArray<{ name: string; season: boolean }>): string | null {
  if (lines.length === 0) return null;
  const season = lines.filter((l) => l.season).map((l) => l.name);
  const gone = lines.filter((l) => !l.season).map((l) => l.name);
  const clause = (names: string[], what: string) => `${listNames(names)}, which ${names.length === 1 ? 'is' : 'are'} ${what}`;
  if (season.length === 0) return `Without ${clause(gone, 'no longer available')}.`;
  if (gone.length === 0) return `Without ${clause(season, 'out of season')}.`;
  return `Without ${clause(season, 'out of season')}, and ${clause(gone, 'no longer available')}.`;
}
