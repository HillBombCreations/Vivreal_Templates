/**
 * Generic collection & integration item fetchers.
 *
 * Converts raw API objects into the unified ContentItem format
 * so any layout component can render them without knowing the source.
 */
import 'server-only';

import { clientFetchCached, SITE_CACHE_TTL_SECONDS } from '../client';
import type { CollectionFloor } from '../floor/storefrontCollections';
import { collectionTags, integrationTags } from '../cacheTags';
import { readOrDegrade } from '../degradedRead';
import { readRichTextImageUrls } from '../richTextImageUrls';
import { toContentItem } from './mapItem';
import { currentSiteId } from '../../site/currentSite';
import { readAllPages } from '../readAllPages';
import { collectionObjectsPath, integrationObjectsPath, type ListReadOpts } from '../readPaths';
import { isSocialPostPlatform, toSocialPostItems } from './socialPost';
import { canonicalIntegrationType } from './socialBand';
import type { ContentItem } from '@/types/ContentItem';


/* ------------------------------------------------------------------ */
/*  Shared types                                                       */
/* ------------------------------------------------------------------ */

interface PaginatedResponse {
  items: Record<string, unknown>[];
  totalCount: number;
  /**
   * H177 - inline rich-text image keys to signed media URLs for the rich text
   * carried by THESE items. Unconditional from VR_Client_API v2.10.16 (`{}`
   * when the items carry no inline images), so no presence check is needed on
   * a live response. Optional here because the legacy bare-array envelope
   * below has no place to put it.
   */
  richTextImageUrls?: Record<string, string>;
}

type FetchOpts = ListReadOpts;

interface FetchResult {
  items: ContentItem[];
  totalCount: number;
  /**
   * How many rows this read returned, BEFORE the mapper that turns a row into
   * a displayable item had a chance to drop one.
   *
   * Equal to `items.length` for every read whose mapper is one-to-one, which
   * is all of them except a social one: `toSocialPostItems` drops any post
   * with no re-hosted picture or no outbound address, so six rows can become
   * zero items.
   *
   * It is NOT `totalCount`. `totalCount` is how many documents matched
   * upstream, which on a paged read is larger than what came back; this is
   * what this window actually returned, which is the only number that answers
   * "did this read find anything".
   *
   * The one consumer is `../composition/pageEmptiness.ts`, whose verdict can
   * end in `notFound()`. See `PageDataRead.sourceCount` there for why counting
   * the mapped items instead turns an owner's picture-less feed into a 404 on
   * a live URL.
   */
  sourceCount: number;
  /**
   * True when VR_Client_API could not be read and `items` is a placeholder
   * rather than an answer.
   *
   * The two states are IDENTICAL in the value (`[]` either way), so a caller
   * that draws a conclusion from emptiness (a "this page does not exist"
   * verdict, most of all) has to read this instead of counting. See
   * `../degradedRead.ts` for why the distinction cannot be recovered from the
   * payload, and `../composition/pageEmptiness.ts` for the one consumer whose
   * verdict depends on it.
   *
   * Always present, never optional: an optional flag reads as `false` on a
   * result built by a caller that has not been updated, which is exactly the
   * fail-open this exists to prevent.
   */
  degraded: boolean;
  /**
   * True when the live read failed and these items are the build-time
   * snapshot of this read. Not degraded (they render), but never grounds for
   * a "this does not exist" verdict. See `../degradedRead.ts`.
   */
  fromFloor: boolean;
  /**
   * H177 - the inline rich-text image map for `items`, key to signed URL.
   * Always an object. A caller merges it with the maps from every other read
   * on the page and hands the result to the renderer's resolver.
   */
  richTextImageUrls: Record<string, string>;
}

/** A fresh, private empty envelope for one read's degraded sentinel. */
const emptyPage = (): PaginatedResponse => ({ items: [], totalCount: 0, richTextImageUrls: {} });

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

/**
 * Handle both envelope shapes the API may return:
 *   { items: [...], totalCount: N }   — paginated
 *   [...]                             — bare array (legacy)
 */
function unwrap(raw: PaginatedResponse | Record<string, unknown>[]): {
  items: Record<string, unknown>[];
  totalCount: number;
  richTextImageUrls: Record<string, string>;
} {
  if (Array.isArray(raw)) {
    // The legacy bare-array shape has nowhere to carry a map. An empty one is
    // the correct answer: it resolves no keys, so inline images stay dropped
    // exactly as they were before H177 rather than half-rendering.
    return { items: raw, totalCount: raw.length, richTextImageUrls: {} };
  }
  return {
    items: raw?.items ?? [],
    totalCount: raw?.totalCount ?? 0,
    // H177. This is the line whose ABSENCE was the whole live-site defect: the
    // map arrived on every response and was discarded here, one layer below
    // everything that could have used it.
    richTextImageUrls: readRichTextImageUrls(raw),
  };
}

/* ------------------------------------------------------------------ */
/*  Public API                                                         */
/* ------------------------------------------------------------------ */

/**
 * Fetch collection objects and return them as ContentItems.
 *
 * @param collectionId - The MongoDB _id of the collection group
 * @param opts         - Pagination, sort, search, and filter options
 * @param read         - The floor decision, required so no caller can forget
 *                       it: `collectionFloorFor(pages, id)` (owner decision 2)
 */
export async function getCollectionItems(
  collectionId: string,
  opts: FetchOpts | undefined,
  read: CollectionFloor
): Promise<FetchResult> {
  // The path comes from the one builder the build's fill pass also uses, so
  // the snapshot key and the runtime key cannot differ (../readPaths.ts).
  // T1: the current site, from the one site context.
  const siteId = await currentSiteId();
  const { value: raw, degraded, fromFloor } = await readOrDegrade<PaginatedResponse>(
    emptyPage,
    (fallback) =>
      clientFetchCached<PaginatedResponse>(
        collectionObjectsPath(collectionId, opts),
        fallback,
        SITE_CACHE_TTL_SECONDS,
        undefined,
        collectionTags(siteId, collectionId),
        // Owner decision 2: a storefront's collection (a resale shop's list and
        // prices) is never kept on the floor nor answered from it. The caller
        // decides from the site's pages (../floor/storefrontRead.ts, F-TPL-5).
        { floor: read.floor }
      )
  );

  const { items, totalCount, richTextImageUrls } = unwrap(raw);
  return {
    items: items.map((item) => toContentItem(item, 'collection')),
    totalCount,
    sourceCount: items.length,
    degraded,
    fromFloor,
    richTextImageUrls,
  };
}

/**
 * Every item of a collection, paged past VR_Client_API's 100-row read (v5
 * search R4). The detail route and the page list both read through this, so
 * an item the page list names is an item its address resolves, however long
 * the list. See `../readAllPages.ts`.
 */
export async function getAllCollectionItems(
  collectionId: string,
  read: CollectionFloor
): Promise<FetchResult & { truncated: boolean }> {
  const richTextImageUrls: Record<string, string> = {};
  let sourceCount = 0;
  let fromFloor = false;
  const all = await readAllPages<ContentItem>(async (skip, limit) => {
    const page = await getCollectionItems(collectionId, { limit, skip }, read);
    Object.assign(richTextImageUrls, page.richTextImageUrls);
    sourceCount += page.sourceCount;
    fromFloor ||= page.fromFloor;
    return { items: page.items, totalCount: page.totalCount, degraded: page.degraded };
  });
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

/**
 * Fetch integration objects and return them as ContentItems.
 *
 * This is the ONE tagged, cached read a social band uses. It was already both
 * before this pass; `src/lib/api/socialReadsAreTagged.test.ts` (B1.6) is the
 * tripwire that keeps any new social read off an untagged path.
 *
 * B1.5: for the four social platforms the items go through
 * `toSocialPostItems` instead of the generic mapper, which drops any post with
 * no usable picture or no outbound address. So for a social read `items` can
 * be SHORTER than `totalCount`: `totalCount` is what the upstream window held,
 * `items` is what is displayable. No caller paginates an integration read
 * today, and a social band is a single window by construction.
 *
 * THE WIRE VALUE IS CANONICALISED AND THE ARGUMENT IS NOT. Callers reach this
 * with a lower-cased type, because that is how a page's bindings carry it and
 * how `itemsByIntegration` is keyed. `platform` is stored camelCase for
 * LinkedIn and matched EXACTLY upstream, with no normalisation at either end,
 * so `type=linkedin` on the query string matches no document, forever, and
 * nothing goes red: the owner's band renders empty. `canonicalIntegrationType`
 * is identity for every other provider. See `./socialBand.ts` for the two
 * refs that were read to establish that.
 *
 * The cache tag is built from the SAME canonical value, so a read and the
 * `integration:<type>` tag the (release E: removed) revalidate webhook computed
 * from a stored type agree on one spelling. Two spellings would not fail either: the edit
 * would simply stay invisible until the TTL expired, which is the drift
 * `./cacheTags.ts` exists to make impossible.
 *
 * @param type - Integration type (e.g. "stripe", "tiktok"), in any casing
 * @param opts - Pagination, sort, search, and filter options
 */
export async function getIntegrationItems(
  type: string,
  opts?: FetchOpts
): Promise<FetchResult> {
  const storedType = canonicalIntegrationType(type);
  // T1: the current site, from the one site context.
  const siteId = await currentSiteId();

  const { value: raw, degraded, fromFloor } = await readOrDegrade<PaginatedResponse>(
    emptyPage,
    (fallback) =>
      clientFetchCached<PaginatedResponse>(
        integrationObjectsPath(storedType, opts),
        fallback,
        SITE_CACHE_TTL_SECONDS,
        undefined,
        integrationTags(siteId, storedType)
      )
  );

  const { items, totalCount, richTextImageUrls } = unwrap(raw);
  return {
    items: isSocialPostPlatform(type)
      ? toSocialPostItems(items, type)
      : items.map((item) => toContentItem(item, 'integration', type)),
    totalCount,
    sourceCount: items.length,
    degraded,
    fromFloor,
    richTextImageUrls,
  };
}
