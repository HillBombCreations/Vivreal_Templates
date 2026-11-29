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
 * `detailRelatedPool.parity.test.ts` runs the engine's compiled function and this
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
