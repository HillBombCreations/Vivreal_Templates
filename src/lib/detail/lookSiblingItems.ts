/**
 * The sibling items a storefront look's own product page reads, and nothing more (release E walk,
 * TPL-7, D-W2-31; the owners' TPL7-PER-LOOK answer, "Send each style only what it uses").
 *
 * F916 sent the collection to the browser only when a look draws the product page, but then whole:
 * every sibling with its media keys and fields rode the HTML and the RSC payload (19 of 19 on the
 * walked shop), while most looks read none of them. Each look now gets exactly what it reads:
 *   - `none`: the look's product page reads no sibling (Marquee, Plainsong and every other look but
 *     the four below), so nothing is sent.
 *   - `venue-seasons`: the three venue looks read the Seasons shelf through the engine's
 *     `seasonsFromItems` (venueBehaviour.ts): each Seasons item's title and the season fields
 *     `readSeason` and `venueName` read, with no id and no other field.
 *   - `categories`: Butter & Bloom reads each item's `category` for its tint order
 *     (`tintCategoryOrder`), so each item crosses as its category alone, with no id.
 *
 * The table is keyed by the engine's own look ids: `satisfies Record<ProductPageShellId, ...>`
 * fails the type check when an engine bump adds a look this table does not name, and
 * lookSiblingItems.test.ts holds the runtime list and the engine pages that read siblings to it.
 * An unknown shell gets nothing (the standard product page reads none). Server-only data shaping,
 * no engine runtime import, so a server component may call it (D-W2-15).
 */
import type { ContentItem, hasLookProductPage } from '@hillbombcreations/site-renderer';

/** The engine's look ids, read off its server-safe type guard (the id type is not a root export). */
type ProductPageShellId = typeof hasLookProductPage extends (shell: unknown) => shell is infer S ? S : never;

export type LookSiblingNeed = 'none' | 'venue-seasons' | 'categories';

export const LOOK_SIBLING_NEEDS = Object.freeze({
  'cobalt-crumb-storefront': 'none',
  'old-mill-storefront': 'none',
  'butter-bloom-storefront': 'categories',
  'vesper-storefront': 'none',
  'meridian-storefront': 'none',
  'salt-sage-storefront': 'none',
  'motel-saturn-storefront': 'none',
  'roosevelt-mercantile-storefront': 'venue-seasons',
  'fernbrook-gardens-storefront': 'venue-seasons',
  'windward-house-storefront': 'venue-seasons',
  'night-parade-storefront': 'none',
  'rowdy-wren-storefront': 'none',
  'plainsong-storefront': 'none',
  'tenth-chair-storefront': 'none',
  'copper-comb-storefront': 'none',
  'brightside-storefront': 'none',
  'marquee-storefront': 'none',
  'pigment-storefront': 'none',
  'almond-ash-storefront': 'none',
  'chalkboard-storefront': 'none',
} as const satisfies Record<ProductPageShellId, LookSiblingNeed>);

/** What `shell` reads from its siblings; exact literal, own keys only, anything else `none`. */
export function lookSiblingNeed(shell: unknown): LookSiblingNeed {
  if (typeof shell !== 'string' || !Object.hasOwn(LOOK_SIBLING_NEEDS, shell)) return 'none';
  return LOOK_SIBLING_NEEDS[shell as keyof typeof LOOK_SIBLING_NEEDS]; // own key, checked above
}

/**
 * The venue season fields: what `venueShelf` needs to keep the item on the Seasons shelf (`shelf`,
 * `rates`) and what `readSeason` and `venueName` read (engine venueBehaviour.ts).
 */
const SEASON_FIELDS = ['shelf', 'rates', 'name', 'title', 'period', 'months', 'minimum', 'minimumGuests', 'minimumDay', 'highlighted', 'note'] as const;

const VENUE_SHELF_WORDS = ['seasons', 'spaces', 'menus', 'stay', 'add-ons'];

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function hasText(value: unknown): boolean {
  return (Array.isArray(value) ? value : [value]).some((entry) => text(entry) !== undefined);
}

/**
 * True when the engine's `venueShelf` puts the item on the Seasons shelf: a named shelf wins, else
 * any rate line. The order is the engine's (venueBehaviour.ts); the test runs the engine's own
 * `seasonsFromItems` over the full list and over this one and compares.
 */
function onSeasonsShelf(raw: Record<string, unknown>): boolean {
  const said = text(raw.shelf)?.toLowerCase();
  if (said !== undefined && VENUE_SHELF_WORDS.includes(said)) return said === 'seasons';
  return hasText(raw.rates);
}

function pick(raw: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (Object.hasOwn(raw, key)) out[key] = raw[key];
  return out;
}

/** The siblings `shell`'s product page reads, trimmed to what it reads; undefined when it reads none. */
export function lookSiblingItems(shell: unknown, items: readonly ContentItem[]): ContentItem[] | undefined {
  const need = lookSiblingNeed(shell);
  if (need === 'none') return undefined;
  if (need === 'venue-seasons') {
    return items
      .filter((item) => onSeasonsShelf(item.raw ?? {}))
      .map((item) => ({ id: '', title: item.title, source: item.source, raw: pick(item.raw ?? {}, SEASON_FIELDS) }));
  }
  return items
    .filter((item) => hasText(item.raw?.category))
    .map((item) => ({ id: '', title: '', source: item.source, raw: { category: item.raw?.category } }));
}
