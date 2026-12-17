import 'server-only';

import type {
  ComposePageInput,
  PageDataContextValue,
  ContentItem,
  SiteData as RendererSiteData,
  PageConfig as RendererPageConfig,
} from '@hillbombcreations/site-renderer';
import { pageDrawsContent } from '@hillbombcreations/site-renderer';
import type { PageConfig, SiteData } from '@/types/SiteData';
import { getCollectionItems, getIntegrationItems } from '@/lib/api/collections';
import { getProductsAsContentItems } from './productBridge';
import { collectBindingTargets } from './bindings';
import { applySocialBands } from '@/lib/api/collections/socialBand';
import { decidePageEmptiness, pageDataReads, someListReadFailed } from './pageEmptiness';
import { mergeRichTextImageUrls } from '@/lib/api/richTextImageUrls';
import { getShowsRead } from '@/lib/api/shows';
import { getTeamMembersRead } from '@/lib/api/team';
import { readableSegments } from '@/lib/detail/readableSegment';
import { applyReadableLinks, readableLinkCollections, type ReadablePage } from '@/lib/detail/readableListLinks';
import { PAGE_LIST_LIMIT, readCollectionPageList, usesProductBridge } from '@/lib/api/floor/pageList';
import { collectionFloor } from '@/lib/api/floor/storefrontCollections';
import { storefrontCollectionsOf } from '@/lib/api/floor/storefrontRead';
import { toRendererSiteData } from './rendererSiteData';
import { SITE_BASE_PATH } from '@/lib/sitePath';
import { isDemoSite } from '@/lib/seo/demoSafety';

export interface PageContextResult {
  /** Ready to hand straight to `composePage(input)`. */
  input: ComposePageInput;
  /**
   * True when the composed body resolves to no content ON DATA THAT WAS READ.
   * The caller decides `notFound()` (generic formats only). Mirrors the live
   * generic-page guard in `app/[slug]/page.tsx`.
   */
  isEmpty: boolean;
  /**
   * True when the page's whole body would have been collection items and at
   * least one of those reads FAILED, so emptiness is not knowable.
   *
   * Never true at the same time as `isEmpty`. A caller that would have answered
   * `notFound()` must refuse instead: `[]` from a failed read used to be
   * indistinguishable from `[]` from an empty collection, which is how an
   * upstream wobble took real published pages off the site with a 404. See
   * `../degradedRead.ts` and `./pageEmptiness.ts`.
   */
  emptinessUnknown: boolean;
  /** F815: at least one list was answered from the build-time floor. */
  listReadFromFloor: boolean;
  /**
   * RW4-6: true when ANY list read on this page failed, including on a page
   * whose other content means it is neither empty nor unknown. The caller must
   * render `ListLoadFailedNotice` (src/components/ListLoadFailedNotice.tsx),
   * which keeps this render out of every cache and tells the shopper the
   * missing part could not load. See `someListReadFailed` in ./pageEmptiness.
   */
  listReadFailed: boolean;
  /**
   * H177 - every inline rich-text image key this page can render, mapped to a
   * freshly signed media URL.
   *
   * MERGED from three sources, because one page's rich text comes from three
   * endpoints: the site shell (`siteDetails`, via `siteData.richTextImageUrls`),
   * each bound collection (`collectionObjects`), and each bound integration or
   * storefront (`integrationObjects`). Mounting a provider with only one of
   * them renders some images and silently drops the rest, which is a worse
   * failure than dropping all of them because it looks like a content problem.
   *
   * Keys are storage paths and are globally unique, so a flat merge cannot
   * collide meaningfully: two sources carrying the same key carry the same
   * image, signed within the same read window.
   */
  richTextImageUrls: Record<string, string>;
}

interface BuildArgs {
  siteData: SiteData;
  /** The active page config (for home, pass `siteData.homePageConfig`). */
  page: PageConfig;
  /** The consumer marks home explicitly — never inferred (live home may lack format:'home'). */
  isHome: boolean;
  /** Live products controlled query (only meaningful for `format === 'products'`). */
  productQuery?: { filters?: Record<string, string>; search?: string; sort?: string };
}

/**
 * Server-side data-context builder — the live analog of the Studio preview's
 * `buildPreviewRenderMessage` (`SiteEditor/buildPreviewContext.ts`) +
 * `usePreviewData`, collapsed into one async server function.
 *
 * It scans the page's bindings for the data it needs, fetches everything in a
 * single parallel `Promise.all` against already-signed VR_Client_API data, then
 * exposes the results through SYNC getters closing over the prefetched maps —
 * exactly the shape `composePage` consumes.
 *
 * Key differences from the preview builder (and why):
 *  - Execution: server, eager `Promise.all` (preview is a client hook with lazy
 *    per-binding effects).
 *  - Media: NONE signed here — VR_Client_API pre-signs `currentFile.source`
 *    (the preview round-trips `/api/proxy/get-media` for unsigned data).
 *  - `getSignedUrl` is omitted: the ecommerce banner falls back to
 *    `siteData.logo` and reads hero media off `page.labels`.
 *  - `mode: 'live'`, `emitSectionAnchors: false`: the live DOM never carried
 *    `data-section-id` anchors — keeping it false preserves byte-parity.
 */
export async function buildPageContext(args: BuildArgs): Promise<PageContextResult> {
  const { siteData, page, isHome, productQuery } = args;

  // 1. Determine the page's data needs from its bindings (+ products filter collection).
  const { collectionIds, integrationTypes } = collectBindingTargets(page);
  // Owner decision 2 (F-TPL-5): a storefront's collection is read with the
  // floor off on every page that reads it, from the site's own pages.
  const storefront = storefrontCollectionsOf(siteData.pageConfigs);
  // Plan row T5 (4): the show and team lists whose links land on a readable
  // detail route (`readableListLinks.ts`). Casts: the site's page type is the
  // structural shape that module reads.
  const readableCollections = readableLinkCollections(
    page as ReadablePage,
    (siteData.pageConfigs ?? []) as readonly ReadablePage[],
  );

  // 2. Fetch everything in parallel — server-side, already-signed.
  //
  // Every entry carries `degraded` alongside its items. That flag is the whole
  // fix: the fetch helpers swallow an upstream failure and hand back an empty
  // envelope, so by the time these arrays exist a failed read and an empty
  // collection are the same value and no amount of inspecting them can tell
  // the two apart. Step 5 must not try; it reads the flag instead.
  //
  // Each entry is an OBJECT and not a tuple. It spreads the whole fetch
  // result, and the field step 5 must not confuse with `items.length` is
  // `sourceCount`: reading the wrong slot of a wide positional tuple is
  // exactly how that confusion gets written by accident, and the two counts
  // differ only on a social read, which is the read nobody is looking at.
  const [collectionEntries, integrationEntries, readableEntries] = await Promise.all([
    Promise.all(
      // SW-13 (hotfix 2026-11-13, F257): every page of a bound collection, up
      // to PAGE_LIST_MAX_ITEMS, not one window of 100 (the help site's 101st
      // article was on no page). A list of 100 or fewer is still exactly one
      // read under the same key; the build's fill pass floors every page with
      // the same reader (../floor/pageList.ts).
      collectionIds.map(async (id) => {
        const floor = collectionFloor(storefront, id);
        const read = await readCollectionPageList(
          id,
          (cid, opts) => getCollectionItems(cid, opts, floor),
          (line) => console.warn(line),
        );
        return { key: id, ...read };
      }),
    ),
    Promise.all(
      integrationTypes.map(async (type) => {
        // Route any payments-provider integration through the bridge so the
        // gallery / variant resolution survives and the server-side
        // filter/sort/search (controlled query) applies. Other integrations
        // use the plain fetch. The same predicate tells the build's fill pass
        // which reads to expect in the snapshot (../floor/pageList.ts).
        if (usesProductBridge(type, page.format)) {
          const read = await getProductsAsContentItems({
            integrationType: type,
            ...productQuery,
          });
          return { key: type, ...read };
        }
        const read = await getIntegrationItems(type, { limit: PAGE_LIST_LIMIT });
        return { key: type, ...read };
      }),
    ),
    // The readable segments, from the SAME read the detail route resolves
    // against (same collection, same cache key), so a card links exactly the
    // address that route serves. A failed read gives an empty list, so no
    // segments and today's id links (which the route redirects). Not a page
    // read: it never feeds the emptiness verdict below.
    Promise.all(
      [...readableCollections].map(async ([collectionId, kind]) => {
        const list =
          kind === 'shows'
            ? (await getShowsRead(collectionId, storefront)).shows
            : (await getTeamMembersRead(collectionId, storefront)).members;
        return [collectionId, readableSegments(list)] as const;
      }),
    ),
  ]);

  const readable = applyReadableLinks(
    page,
    new Map<string, ContentItem[]>(collectionEntries.map(({ key, items }) => [key, items])),
    new Map(readableEntries),
  );
  const itemsByCollection = readable.itemsByCollection;
  const itemsByIntegration = new Map<string, ContentItem[]>(
    integrationEntries.map(({ key, items }) => [key, items]),
  );

  // B3.1 / B3.2 - the combined band and the per post skip, applied HERE
  // because this is the last place that can see both the page's bindings and
  // the fetched items. The renderer asks for a band's items by PROVIDER and
  // nothing else (`blocks.ts`: `ctx.data.getIntegrationItems(
  // b.integrationProvider)`), so the only lever the consumer has is what sits
  // under that key.
  //
  // This is what makes the control real rather than editor-deep: unticking a
  // platform removes its posts from the PUBLISHED page, and skipping a post
  // removes that post, because both happen before the renderer ever sees an
  // item. The STORED POST is untouched, which is the claim that decides this
  // is a hide and not an edit.
  //
  // What is NOT claimed here any more: that the map entries survive. They do
  // not, by design — each band replaces its own provider's entry, which is the
  // only lever the renderer's by-provider getter leaves. The guarantee that
  // matters is that every band resolves against the items AS FETCHED, and that
  // one lives in `applySocialBands`, which snapshots before it writes. The
  // sentence that used to sit here said the opposite and the loop it described
  // did the opposite of that: authoring order changed the output.
  applySocialBands(itemsByIntegration, page.blocks);

  // 3. Sync getters over the prefetched maps. `getSignedUrl` omitted (see docblock).
  const data: PageDataContextValue = {
    getItems: (id) => itemsByCollection.get(id) ?? [],
    getIntegrationItems: (type) => itemsByIntegration.get((type ?? '').toLowerCase()) ?? [],
    // The stored `{ type, link }` socials in the renderer's `{ platform, url }`:
    // without it no Link page button or social row ever rendered (#485 review).
    siteData: toRendererSiteData(siteData) as unknown as RendererSiteData,
  };

  // 4. Assemble the composePage input. `pages` = sibling configs (composition
  //    needs them for showcase/nav detection).
  const input: ComposePageInput = {
    page: readable.page as unknown as RendererPageConfig,
    pages: (siteData.pageConfigs ?? []) as unknown as RendererPageConfig[],
    data,
    isHome,
    // F270 (TP-10): server layouts take the base path as a prop. Only when set,
    // so every other site composes with exactly the options it had.
    // Release D SEO fold, B6 (with the engine's A2, 1.103.3): one FAQPage block
    // from the page's Questions sections, on live sites only; a demo site (a
    // near-duplicate of the prospect's real one) never claims the answers.
    options: { mode: 'live', emitSectionAnchors: false, faqStructuredData: !isDemoSite(siteData), ...(SITE_BASE_PATH ? { basePath: SITE_BASE_PATH } : {}) },
  };

  // 5. Emptiness verdict for the generic-format `notFound()` parity.
  //
  // The decision itself lives in ./pageEmptiness (pure, node --test-able): a
  // FORM block or a labels-bearing STATIC block is content with zero collection
  // items BY DESIGN (see that module's docblocks, A Bakeshop Weddings/Tea-Time
  // 404s), and a read that FAILED is not a collection that is empty.
  //
  // It used to be an inline expression ending in an `every()` length count
  // over the two maps above, which is why it is a decision over `reads` here
  // rather than over the maps: the maps hold only items, and the flag that says
  // whether those items are an answer or a placeholder does not survive the
  // trip into them.
  //
  // The count is the read's SOURCE count, never `items.length`. For a social
  // read those two differ: the post mapper drops any row with no re-hosted
  // picture or no outbound address, so a feed that came back with six posts
  // can map to zero items. Counting the mapped items would make that read
  // indistinguishable from an integration holding nothing, and on a page whose
  // only body is the band that is a `notFound()` — a 404 on a URL that is live
  // and published, which is a deindexing instruction to a crawler. A feed with
  // nothing to show is an empty section (the renderer drops it outright:
  // `dropHiddenIntegrationSections`), never a page that does not exist.
  const reads = pageDataReads([...collectionEntries, ...integrationEntries]);
  // H177 - merge the shell's map with every per-read map, shell FIRST so a
  // per-page read wins on the (harmless) overlap. Built unconditionally: an
  // all-empty merge is `{}`, which resolves nothing and leaves the renderer's
  // existing fail-closed drop exactly as it was.
  const richTextImageUrls = mergeRichTextImageUrls(
    siteData.richTextImageUrls,
    ...collectionEntries.map(({ richTextImageUrls: urls }) => urls),
    ...integrationEntries.map(({ richTextImageUrls: urls }) => urls),
  );

  const { isEmpty, emptinessUnknown } = decidePageEmptiness({
    isHome,
    format: page.format,
    blocks: (page as { blocks?: unknown }).blocks,
    hero: (page as { hero?: unknown }).hero,
    reads,
    // D-10: the renderer's own answer, over the same `input` composePage gets.
    // The getters above read the maps already fetched, so a second plan makes
    // no upstream call. Called only when the rules would not serve the page.
    drawsContent: () => pageDrawsContent(input),
  });

  return {
    input,
    isEmpty,
    emptinessUnknown,
    listReadFailed: someListReadFailed(reads),
    // F815: a list answered from the build-time floor (empty at build is not empty now).
    listReadFromFloor: reads.some((read) => read.fromFloor),
    richTextImageUrls,
  };
}
