/**
 * Items as they enter a detail page, the way the renderer's composition
 * enters a binding's items (`withBindingItems`, renderer 1.85.1): SYSTEM
 * values readable by name first (F-C16R, `withSystemValues`, the stored
 * top-level value winning), then the binding's field map (F-C28,
 * `applyFieldMap`).
 *
 * WHY TEMPLATES NEEDS THIS. Composed pages already get both from the renderer.
 * The detail route reads its pool itself (`lookupDetailItem`, the menu arm),
 * so without this an owner's list mapped as "Dish Name is the title" would
 * show the title on the list and an empty heading on the item's own page,
 * and a scope on a `_system`-only `section` would admit an item on the list
 * that the detail page 404s.
 *
 * WHICH MAP. The page's own binding to that collection: a page template's
 * first, then a layout's, as `pageDetailCollectionId` prefers them. No map
 * (every page today) returns the same items, so the page is byte-identical.
 *
 * Pure (the renderer's `/bindings` subpath imports no React), so it runs
 * under `node --test`.
 */
import { applyFieldMap, readFieldMap, withSystemValues, type FieldMap } from '@hillbombcreations/site-renderer/bindings';
import { allBlocks, itemBinding, type LinkPage } from './linkedItems.ts';

/** The field map the page's own binding to `collectionId` carries, if any. */
export function detailFieldMap(page: LinkPage, collectionId: string): FieldMap | undefined {
  const blocks = allBlocks(page.blocks);
  const ordered = [
    ...blocks.filter((b) => b.type?.kind === 'page-template'),
    ...blocks.filter((b) => b.type?.kind !== 'page-template'),
  ];
  for (const block of ordered) {
    const binding = itemBinding(block);
    if (binding?.collectionId !== collectionId) continue;
    const map = readFieldMap(binding.sectionConfig?.fieldMap);
    if (map) return map;
  }
  return undefined;
}

/** `items` with SYSTEM values readable and `fieldMap` applied; the same array when nothing changed. */
export function enterDetailItems<T extends { id: string; raw?: Record<string, unknown> }>(
  items: T[],
  fieldMap: FieldMap | undefined,
): T[] {
  let changed = false;
  const out = items.map((item) => {
    const lifted = withSystemValues(item);
    // Cast: `applyFieldMap` is typed over the renderer's ContentItem; it
    // spreads the item it is given, so this repo's extra fields survive.
    const mapped = applyFieldMap(lifted as never, fieldMap) as unknown as T;
    if (mapped !== item) changed = true;
    return mapped;
  });
  return changed ? out : items;
}

type RelatedEntry = { id: string; raw?: Record<string, unknown> };

/**
 * F771 A3 (release D, DS24-OQ (3)): the one rule for a related row's pool, a
 * LOCAL MIRROR of the engine's `relatedPool` (`DetailPage/DetailRelated`, 1.103.0),
 * which the package barrel does not export. The list as the page scopes it,
 * without the item itself, and only the same `category` when the item has one.
 * `detailRelatedItems.test.ts` runs the engine's compiled function and this
 * one over one table, so a change in the engine that is not mirrored fails here.
 */
export function relatedPoolOf<T extends RelatedEntry>(list: readonly T[] | null | undefined, item: RelatedEntry | null | undefined): T[] {
  if (!Array.isArray(list)) return [];
  const own = typeof item?.raw?.category === 'string' ? item.raw.category.trim() : '';
  return list.filter((entry) => {
    if (!entry || entry.id === item?.id) return false;
    if (!own) return true;
    const theirs = typeof entry.raw?.category === 'string' ? entry.raw.category.trim() : '';
    return theirs === own;
  });
}

/**
 * F771 A3: the related row every detail arm passes (products from a list, other
 * collection items, team, shows, menu and provider products). Each entry links to
 * its own page on this site, `/<slug>/<segment>`, never to an item-authored link.
 * The engine draws it only where the page lists `related` with its switch on.
 */
export function detailRelatedItems<T extends RelatedEntry>(
  list: readonly T[] | null | undefined,
  item: RelatedEntry | null | undefined,
  slug: string,
  segmentOf: (entry: T) => string,
): Array<T & { href: string }> {
  return relatedPoolOf(list, item).map((entry) => ({ ...entry, href: `/${slug}/${segmentOf(entry)}` }));
}

/**
 * Review pass 2 B3: the fields the related row's two engine layouts read
 * (`DetailRelated` draws through `ContentRenderer` as `cards`, or `offer-tiles`
 * on a Vitrine shop), taken from engine 1.103.0's own code: `layouts/CardsLayout.js`
 * with `lib/sale.js`, `lib/cardExcerpt.js`, `lib/itemSegment.js`, and
 * `layouts/OfferTilesLayout.js`. The layouts' other raw reads (`eyebrowField`,
 * `metaField`, `groupField`, facets) are named by a section config the related row
 * never passes. 1.103.1 changes only the shop pager (`ProductsStorefront`), not
 * these layouts. `relatedRowParity.test.ts` renders `DetailRelated` from a trimmed
 * entry and from the whole entry, in both layouts, and requires identical markup,
 * so an engine that reads a new field fails there, not on a live page.
 */
export const RELATED_TOP_FIELDS = Object.freeze([
  // both layouts
  'id', 'title', 'name', 'description', 'href', 'price', 'stock', 'raw',
  // CardsLayout
  'imageUrl', 'imageSrcSet', 'imageSizes', 'artDirectedSources', 'tags',
  // carried for the engine's item shape (seed filter, links, provider tiles)
  'image', 'date', 'time', 'location', 'category', 'role', 'source', 'integrationType', 'lowStockThreshold',
] as const);
export const RELATED_RAW_FIELDS = Object.freeze([
  // CardsLayout: the card image knobs, location facts, and (lib/cardExcerpt.js) the
  // authored excerpt or summary; name, role and bio feed its team variant, kept
  // so the entry stays whole for it although the related row passes no knob
  'name', 'title', 'role', 'bio', 'excerpt', 'summary', 'address', 'phone', 'hours', 'imageAspect', 'imageFit', 'imageFocus',
  // lib/sale.js (both layouts' sale marks)
  'price', 'salePercent', 'saleAmount', 'saleStart', 'saleEnd', 'saleName',
  // OfferTilesLayout (the tile's photo, hover photo, maker line, badge, state, price and action)
  'image', 'images', 'productImage', 'imageHover', 'brand', 'maker', 'vendor', 'badge', 'status', 'statusFlag',
  'availability', 'available', 'eyebrow', 'actionLabel', 'buttonLabel', 'link', 'url', 'comparePrice',
  'referencePrice', 'stock',
  // lib/itemSegment.js reads raw._system; the sold and season states and the category the pool reads
  '_system', 'category', 'purchasable', 'seasonOut', 'lowStockThreshold',
] as const);

function pick(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
  return out;
}

/**
 * Review pass 1 B1 (Templates #233): one related entry as the row draws it, and
 * nothing else. The entry crosses to the browser inside the page's flight
 * payload, so a whole stored document (galleries, variant maps, signed media of
 * every size, body text) must never ride along.
 */
export function trimRelatedEntry(entry: Record<string, unknown>): Record<string, unknown> {
  const out = pick(entry, RELATED_TOP_FIELDS.filter((k) => k !== 'raw'));
  const raw = entry.raw;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) out.raw = pick(raw as Record<string, unknown>, RELATED_RAW_FIELDS);
  return out;
}

type RelatedSwitch = { relatedItems?: { enabled?: unknown; limit?: unknown } | null } | null | undefined;

/**
 * Review pass 1 B1: the related row a detail page sends, or `undefined` when the
 * page does not draw one. Built ONLY when the page lists the row with its switch
 * on (`detailPage.relatedItems.enabled` truthy, the engine's own `!row?.enabled` test), so
 * a page with the row off sends nothing; the engine's seed filter runs first
 * (`dropSeed`, the engine's `withoutSeedCopyItems`, passed in so this module
 * stays plain), then the page's `limit` is applied on the server, then each
 * entry is trimmed to the fields the row draws. `list` is a thunk so a list that
 * costs a map to build is built only when the row is on.
 */
export function relatedRowFor<T extends RelatedEntry>(
  detailPage: RelatedSwitch,
  list: () => readonly T[] | null | undefined,
  item: RelatedEntry | null | undefined,
  slug: string,
  segmentOf: (entry: T) => string,
  // `never` so the engine's ContentItem-typed filter is accepted for any entry shape.
  dropSeed: (items: never) => readonly unknown[],
): Array<Record<string, unknown>> | undefined {
  const row = detailPage?.relatedItems;
  // Review N6: the engine draws the row on any truthy value (`DetailPageTemplate`), so this does too.
  if (!row?.enabled) return undefined;
  // Casts: the engine filter keeps or drops whole entries, never reshapes them.
  const pool = dropSeed(detailRelatedItems(list(), item, slug, segmentOf) as never) as Array<T & { href: string }>;
  const limit = typeof row.limit === 'number' && Number.isFinite(row.limit) && row.limit >= 0 ? Math.floor(row.limit) : undefined;
  const kept = limit === undefined ? pool : pool.slice(0, limit);
  return kept.map((entry) => trimRelatedEntry(entry as unknown as Record<string, unknown>));
}
