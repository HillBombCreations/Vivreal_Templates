/**
 * A bound collection's page-list reads (SW-13, F257): the read size every
 * composed page uses, which integration bindings go through the product
 * bridge, and the paged reader `buildPageContext` renders with. The build-time
 * fill pass that used to live here went with the build-time snapshot (release
 * E, the shared site server): the floor store keeps each read as the server
 * makes it (`./siteFloor.ts`), so there is no list of reads to make ahead.
 *
 * Plain module, so `node --test` drives it.
 */
import { createHash } from 'node:crypto';
import { isPaymentsProvider } from '../../payments.ts';
import { readAllPages } from '../readAllPages.ts';
import { collectionObjectsPath, type ListReadOpts } from '../readPaths.ts';

/** The page-list read size every composed page uses (`buildPageContext`). */
export const PAGE_LIST_LIMIT = 100;
/**
 * SW-13 (hotfix 2026-11-13, F257): the most rows one bound collection on a
 * page reads, `PAGE_LIST_LIMIT` at a time, so at most 10 reads. A page used to
 * read one window of 100, and the help site's 101st article was on no page.
 * Past this the read answers `truncated: true` and logs `list.truncated`
 * (`readCollectionPageList`); it never stops silently.
 */
export const PAGE_LIST_MAX_ITEMS = 1_000;
/** The product detail page's supplemental feed size (`[slug]/[itemId]/page.tsx`). */
export const SUPPLEMENTAL_FEED_LIMIT = 10;

/**
 * True when a page's integration binding is read through the product bridge
 * (`getProductsAsContentItems`, never floored) rather than as a plain
 * `integrationObjects` list (`buildPageContext`).
 */
export function usesProductBridge(type: string, pageFormat: string | undefined): boolean {
  return isPaymentsProvider(type) || pageFormat === 'products';
}


const keyHash = (key: string) => createHash('sha256').update(key).digest('hex').slice(0, 12);
const stripQuery = (key: string) => key.split('?')[0];

/**
 * The read options of the bound-list page that starts at `skip`. The first
 * page carries no `skip`, so its key is byte-identical to the one-read key
 * every data cache entry and floor held before F257: a list of 100 or fewer
 * costs exactly the one read it always did.
 */
export function pageListReadOpts(skip: number, limit: number): ListReadOpts {
  return skip === 0 ? { limit } : { limit, skip };
}

/** Every page key a bound list of `totalCount` rows is read under, up to `PAGE_LIST_MAX_ITEMS`. */
export function pageListKeys(collectionId: string, totalCount: number): string[] {
  const rows = Math.min(Number.isFinite(totalCount) ? totalCount : 0, PAGE_LIST_MAX_ITEMS);
  const keys = [collectionObjectsPath(collectionId, pageListReadOpts(0, PAGE_LIST_LIMIT))];
  for (let skip = PAGE_LIST_LIMIT; skip < rows; skip += PAGE_LIST_LIMIT) {
    keys.push(collectionObjectsPath(collectionId, pageListReadOpts(skip, PAGE_LIST_LIMIT)));
  }
  return keys;
}

/** One page of a bound collection, as `getCollectionItems` answers it. */
export interface BoundListPage<T> {
  readonly items: T[];
  readonly totalCount: number;
  readonly sourceCount: number;
  readonly degraded: boolean;
  readonly fromFloor: boolean;
  readonly richTextImageUrls: Record<string, string>;
}

/**
 * A bound collection, every page of it (SW-13, F257): `readAllPages` at
 * `PAGE_LIST_LIMIT` a read up to `PAGE_LIST_MAX_ITEMS`. `buildPageContext`
 * renders with it; the first page's key is the one-read key (`pageListReadOpts`).
 *
 * The per-page fields combine the way one read's did: `sourceCount` sums the
 * rows every page returned, a degraded page makes the list degraded (a list
 * missing a page is not one a verdict may be drawn from, `../readAllPages.ts`),
 * any page from the floor marks it `fromFloor`, and the rich-text maps merge.
 * A list past the ceiling logs `list.truncated` by query-free path and key
 * hash (no collection id in a log line).
 */
export async function readCollectionPageList<T>(
  collectionId: string,
  readPage: (collectionId: string, opts: ListReadOpts) => Promise<BoundListPage<T>>,
  log: (line: string) => void,
): Promise<BoundListPage<T> & { readonly truncated: boolean }> {
  const richTextImageUrls: Record<string, string> = {};
  let sourceCount = 0;
  let fromFloor = false;
  const all = await readAllPages<T>(
    async (skip, limit) => {
      const page = await readPage(collectionId, pageListReadOpts(skip, limit));
      Object.assign(richTextImageUrls, page.richTextImageUrls);
      sourceCount += page.sourceCount;
      fromFloor ||= page.fromFloor;
      return { items: page.items, totalCount: page.totalCount, degraded: page.degraded };
    },
    { pageSize: PAGE_LIST_LIMIT, maxItems: PAGE_LIST_MAX_ITEMS },
  );
  if (all.truncated) {
    const firstKey = collectionObjectsPath(collectionId, pageListReadOpts(0, PAGE_LIST_LIMIT));
    log(
      JSON.stringify({
        event: 'list.truncated',
        path: stripQuery(firstKey),
        key: keyHash(firstKey),
        totalCount: all.totalCount,
        items: all.items.length,
        maxItems: PAGE_LIST_MAX_ITEMS,
      }),
    );
  }
  return {
    items: all.items,
    totalCount: all.totalCount,
    sourceCount,
    degraded: all.degraded,
    fromFloor,
    richTextImageUrls,
    truncated: all.truncated,
  };
}

