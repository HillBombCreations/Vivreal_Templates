import { notFound, permanentRedirect } from "next/navigation";
import Navbar from "@/components/Navigation/Navbar";
import Footer from "@/components/Footer";
import { CTASectionTemplate } from "@/components/RendererExports";
import { DetailPageTemplate, resolveDetailSections, withoutSeedCopyItems } from "@hillbombcreations/site-renderer";
import type { ContentItem, SiteData as RendererSiteData } from "@hillbombcreations/site-renderer";
import { getSiteData, getPageCollectionId } from "@/lib/api/siteData";
import { resolveMissingItemRedirect } from "@/lib/redirects";
import { assertUpstreamHealthy, isDegradedSiteData, refuseNegativeClaimFromFloor } from "@/lib/api/siteData/degraded";
import type { SiteData } from "@/types/SiteData";
import {
  resolveSitePublicBase,
  buildOgImageUrl,
  buildOgItemImageUrl,
  buildDetailUrl,
} from "@/lib/og/ogImage";
import { getPageBySlug } from "@/lib/pages";
import { NON_NESTABLE_FORMATS } from "@/lib/pages/nestedItemRoute";
import { isPageTurnedOff } from "@/lib/pages/pageEnabled";
import { getSeedOnlyPaths } from "@/lib/seo/getSeedOnlyPaths";
import { isSeedOnlySlug } from "@/lib/seo/seedOnlyPaths";
import { getShows, getShowsRead } from "@/lib/api/shows";
import { readableRedirectTarget, readableSegments, resolveReadableSegment } from "@/lib/detail/readableSegment";
import { itemImageUrl, jsonLdImage, stableImageOrigin } from "@/lib/media/stableImage";
import { getTeamMembers, getTeamMembersRead } from "@/lib/api/team";
import { getProductByIdRead } from "@/lib/api/products";
import { collectBindingTargets } from "@/lib/api/composition/bindings";
import { isPaymentsProvider } from "@/lib/payments";
import { contentItemToProduct, resolveStorefrontSectionConfig } from "@hillbombcreations/site-renderer";
import { templatesProductToRenderer } from "@/components/PageTemplates/ProductDetailRenderer/templatesProductToRenderer";
import { providerMissIsFinal, readsProviderProduct } from "@/lib/detail/storefrontSources";
import { productItemMetaText } from "@/lib/seo/productItemMeta";
import { resolveStorefrontItemSummary } from "@/lib/detail/storefrontItem";
import { getIntegrationItems, getCollectionItems, getAllCollectionItems } from "@/lib/api/collections";
import { renderComposedPage } from "@/lib/renderComposedPage";
import { liveProductsOverrides } from "@/components/PageTemplates/liveProductsOverrides";
import { parseProductQuery } from "@/lib/composition/productQuery";
import ProductDetailRenderer from "@/components/PageTemplates/ProductDetailRenderer";
import ContentRenderer from "@/components/ContentRenderer";
import type {
  DetailItem,
  DetailPageConfig,
  DetailSection,
  PageCtaConfig as RendererPageCtaConfig,
} from "@hillbombcreations/site-renderer";
import { JsonLd, buildDetailJsonLd, buildShowEventJsonLd, siteOrganizationId } from "@/components/JsonLd";
import { withDetailBreadcrumbs } from "@/lib/seo/detailBreadcrumbJsonLd";
// `applyScope` moved behind `lookupDetailItem` with the rest of the item
// resolution, so this file no longer calls it directly.
import { collectRichTextImageKeys, itemSegment, resolvePattern, stableRichTextImageUrl, isReservedPageSlug } from "@hillbombcreations/site-renderer";
// The renderer's own inventory helpers, imported rather than reimplemented so
// the "Out of stock" button and the JSON-LD availability claim on the same page
// cannot disagree. Their contract: `tracked: false` means untracked, not zero.
// `resolveStock` + `computeStockState` is the pair `DetailAddToCart` uses for
// the rendered variant; `computeProductStockState` is the whole-product
// aggregate, correct only where there is no variant to resolve against.
import {
  computeProductStockState,
  computeStockState,
  resolveStock,
} from "@hillbombcreations/site-renderer";
import { resolveItem, isDoorwayMiss } from "@/lib/detail/resolveItem";
import { lookupDetailItem } from "@/lib/detail/lookupItem";
import { detailFieldMap, enterDetailItems, relatedRowFor } from "@/lib/detail/detailItems";
import { productToContentItem } from "@/lib/api/composition/productBridge";
import RichTextImages from "@/components/RichTextImages";
import { stableRichTextImageMap } from "@/lib/media/richTextImage";
import { decideDetailItemMiss, type DetailItemReads } from "@/lib/detail/itemMiss";
import { offerVariantKey, offerFieldValue, offerInStock } from "@/lib/detail/productOffer";
import { refuseUnknownItemExistence } from "@/lib/degradedPageRefusal";
import {
  RECIPES_FORMAT,
  detailJsonLdFormat,
  servesCollectionDetail,
} from "@/lib/detail/detailFormats";
import { readRecipeFields } from "@/lib/recipes/recipeFields";
import { plainMeta } from "@/lib/seo/plainMeta";
import { seedFreeMeta, seedFreeText } from "@/lib/seo/seedFreeText";
import { detailItemMetaText, recipeSummaryMeta } from "@/lib/seo/detailItemMetaText";
import { itemPageTitle, menuItemOwnTitle } from "@/lib/seo/itemPageTitle";
import { resolveDetailContext } from "@/lib/detail/resolveContext";
import { withoutUnsafeHeroLink } from "@/lib/detail/itemSummary";
import { renderItemDetail, resolveItemSummary } from "@/components/DetailItemSummary";
import { applyContextOverrides } from "@/lib/detail/contextOverlay";
import { resolveDetailCanonical } from "@/lib/detail/canonical";
import { buildRouteCanonicalMetadata } from "@/lib/seo/routeMetadata";
import { enforceDynamicUnlessIsr } from "@/lib/renderGate";
import { connection } from "next/server";
import { pageReadsQuery } from "@/lib/pages/pageReadsQuery";
import { mayReadQuery, shopControlsHeld } from "@/lib/queryReadGate";
import { readLookupQuery } from "@/lib/composition/lookupQuery";
import { DETAIL_SENTINEL_PARAMS, isDetailSentinel, listStaticItemParams } from "@/lib/detail/staticItemParams";
import { authoredStaticSlugs, describePrerenderLimits, planPrerenderLimits, siteDataBytes } from "@/lib/pages/prerenderBudget";
import { currentSiteId } from "@/lib/site/currentSite";

// ISR migration Phase 3. `revalidate` MUST be a literal — Next 16 parses route
// segment config out of this file's source and hard-fails the build on any
// expression, so the SITE_RENDER_MODE gate cannot live here. It lives in the
// render, in `enforceDynamicUnlessIsr()`. Keep 300 in step with
// ISR_REVALIDATE_SECONDS (`src/lib/renderMode.ts`); `renderMode.test.ts` fails
// if they drift.
export const revalidate = 300;

// `dynamicParams = true` (Next's default, stated because it is load-bearing):
// an item not in the list below still renders, DYNAMIC and UNCACHED (200,
// `no-store`), until the next fleet build lists it.
//
// HISTORY, rewritten for Next 16.4.1 (owner ideas 2026-10-29, plan 3.8, T11).
// This route used to have no `generateStaticParams`, and that alone made it
// fully dynamic whatever `revalidate` says ("Otherwise, the route will be
// dynamically rendered"): every item page was sent `no-store`, measured up to
// 3.25 s. It now lists each collection-detail item at the address a visitor
// sees, plus a sentinel pair whose render bails (`connection()`, then
// `notFound()`), see `src/lib/detail/staticItemParams.ts`:
//   - listed items prerender with `revalidate = 300`, the home page's model,
//     and a Save purges them by data tag on the receiving instance (D43);
//   - the sentinel means the list is never empty (an EMPTY list makes Next
//     classify the route static and, gate off, every URL answers 500, see the
//     `[slug]` docblock) and the route always has a bailing path, so the build
//     writes NO `dynamicRoutes` fallback for it. That is what keeps the
//     request-time reads below safe for unlisted addresses: the show and team
//     id redirects (`searchParams`) and product items (`headers()` in
//     `lib/api/client.ts`) render plain dynamic, never a 500 "changed from
//     static to dynamic at runtime" (research 1.11). Remove the sentinel and
//     that guarantee goes with it.
export const dynamicParams = true;

export async function generateStaticParams(): Promise<{ slug: string; itemId: string }[]> {
  const siteData = await getSiteData();
  // The per-site prerender budget (src/lib/pages/prerenderBudget.ts), the same
  // plan `[slug]` computes: inner pages first, items get what is left. An item
  // past it renders on request, as before T11.
  const dataBytes = siteDataBytes(siteData);
  const limits = planPrerenderLimits(dataBytes, authoredStaticSlugs(siteData.pageConfigs, isReservedPageSlug).length);
  const items = await listStaticItemParams(siteData.pageConfigs ?? [], {
    servesCollectionDetail: (page) => servesCollectionDetail(page),
    isPageTurnedOff: (page) => isPageTurnedOff(page),
    collectionIdOf: (page) => page.detailPage?.itemCollectionId || getPageCollectionId(siteData, page.name, "") || undefined,
    // The same cached 100-row read the build's fill pass makes for the page list.
    readItems: async (collectionId) => (await getCollectionItems(collectionId, { limit: 100 })).items,
    segmentOf: (item, itemKeyField) => itemSegment(item, itemKeyField),
    isReservedSlug: (slug) => isReservedPageSlug(slug),
  }, limits.items);
  console.log(describePrerenderLimits("[slug]/[itemId]", dataBytes, limits, items.length));
  return [...items, { ...DETAIL_SENTINEL_PARAMS }];
}

// `fetchCache = "force-no-store"` was REMOVED here by B1.1
// (docs/projects/isr-and-social-pass/plan.md). This note is the record of that
// decision, because the export leaving is otherwise invisible in the file.
//
// It was kept for exactly one stated reason: it was "the only thing still
// pinning" the deleted TikTok embed helper's `next: { revalidate: 3600 }` to
// no-store. B1.1 deleted that call, so the reason went with it, and an export
// whose docblock describes a read that no longer exists reads as current to
// the next person.
//
// Nothing else on this route needs it. Verified against this tree before
// removing: every VR_Client_API read the route reaches goes through
// `clientFetchCached` → `unstable_cache` — `getShowsRead`,
// `getTeamMembersRead`, `getProductByIdRead`, `getIntegrationItems`,
// `getCollectionItems`, `getSiteData`. The one `clientFetchSafe` left in
// `lib/api/shows` is `getShowsPaginated`, whose only caller is the
// `/api/shows` route handler, a relationship `lib/api/cacheTags.test.ts`
// already pins.
//
// THAT ENUMERATION WAS INCOMPLETE WHEN IT WAS WRITTEN, and the conclusion
// it reaches is still right. It listed the reads in the page BODY and
// missed the two in `generateMetadata` below: `getShows` (then `getShowById`)
// and `getTeamMembers`. Both are value-only wrappers over cached reads already
// named here (`getShows` reaches `getShowsRead`; `getTeamMembers` reaches
// `getTeamMembersRead`), so
// "every read goes through `clientFetchCached`" holds for them too and
// removing `fetchCache` is still correct. Corrected rather than left alone
// because the next person extending this route will read the LIST instead
// of re-deriving it, and a list missing two call sites is how an uncached
// read gets added beside them.
//
// Leaving it would have mattered: Part A flips this very route to ISR
// (`revalidate = 300` plus `enforceDynamicUnlessIsr()` below), and a stray
// `force-no-store` on an ISR route is the leftover that makes a later "why
// does this page never cache" investigation expensive.

/**
 * docs/bugs/templates-soft-404-and-301-status, Change A (Open Question 2
 * re-ruling) — the shared missing-item resolver every named-format arm below
 * calls on ITS OWN "item not found" branch.
 *
 * Fixes the deep-redirect unreachability the plan's §Change 1a documented:
 * each arm used to answer "does this item exist?" and call `notFound()`
 * inline, so the bottom-of-function redirect fallback (the WS3 mechanism at
 * the end of this component) was reachable only when `pageConfig.format`
 * matched NO arm — a 2-segment authored redirect whose `from` sits under a
 * live page slug (e.g. `/shop/retired-sku` where `shop` is a live `products`
 * page) hard-404'd and the authored redirect never fired. This reorders the
 * question: on a missing item, resolve an authored redirect for the request
 * path FIRST; fall back to `notFound()` only when there is none (or the
 * authored `to` fails the same-origin guard).
 *
 * NEVER SHADOW LIVE CONTENT: this function now has exactly ONE caller,
 * `answerItemMissing()` inside the page component, and that helper is called
 * only from each format arm's OWN "can't serve a real item here" branch, never
 * the success path, so an existing item can never be redirected. Most of those
 * branches are literally `if (!item) return answerItemMissing(item)` (shows,
 * team, the generic collection-list item, the menu item), but two are not an
 * item-missing check at all: the `!collectionId` branch (no
 * `itemCollectionId`/page binding resolves to a collection) and the
 * `!itemsCollectionId && siblingCollectionIds.length === 0` branch (a menu page
 * with no items binding at all) are the PAGE misconfigured, not any specific
 * item missing. No item could exist to shadow in either case, so the same
 * safety property holds, just for a different reason. Review note N3
 * (page-layer-unvalidated-redirect-target).
 *
 * This is the same invariant `resolveRedirect()`'s doc comment
 * (`@/lib/redirects.ts`) documents for the pre-existing `!pageConfig` and
 * bottom-of-function redirect checks in this file; this helper extends it to
 * every named-format arm's missing-item (and misconfigured-page) path too.
 *
 * The single caller is a degraded-read guard, not a refactor for tidiness: an
 * item missing because a READ FAILED is indistinguishable from an item that is
 * not there, and answering either a 404 or a 308 for the first is a durable
 * wrong claim about a live URL. `answerItemMissing()` carries that reasoning.
 *
 * Status: `permanentRedirect()` emits 308, not 301 — middleware.ts
 * (`src/middleware.ts`) owns the literal-301 path for a redirect it can see;
 * this is the correct-destination fallback for the deep-redirect shape
 * middleware structurally cannot resolve (it cannot tell a retired item from
 * a live one without a per-request CMS read).
 *
 * All matching logic is reused, not reimplemented: `resolveMissingItemRedirect()`
 * (`@/lib/redirects`) composes the shared, pure `resolveRedirect()` with the
 * same-origin guard `isSameOriginRedirectTarget()` — the same guard
 * middleware.ts applies (there, followed by an additional authoritative
 * resolved-URL origin check this page layer has no request object to
 * perform; see that predicate's doc comment for why the pre-filter alone is
 * sufficient here). On a hostile `to` (`isSameOriginRedirectTarget` returns
 * false) this falls through to `notFound()`, never an off-origin redirect.
 */
function redirectOrNotFound(siteData: SiteData, path: string): never {
  const target = resolveMissingItemRedirect(siteData.redirects, path);
  if (target) permanentRedirect(target);
  return notFound();
}

interface Props {
  params: Promise<{ slug: string; itemId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export default async function DynamicItemPage({ params, searchParams }: Props) {
  // ISR gate. FIRST statement: with SITE_RENDER_MODE unset nothing below this
  // line runs during `next build`.
  await enforceDynamicUnlessIsr();
  const { slug, itemId } = await params;
  // The bailing sentinel (T11): never a real address, and the reason this route
  // has no build fallback. `connection()` BEFORE `notFound()`, so its prerender
  // bails rather than writing a static 404. See src/lib/detail/staticItemParams.ts.
  if (isDetailSentinel(slug, itemId)) {
    await connection();
    return notFound();
  }
  const siteData = await getSiteData();
  // Same fallback the products list and the old client wrapper applied.
  const siteLogo = siteData?.logo?.currentFile?.source || "/logo.png";
  // Same guard, same reason as `[slug]/page.tsx`: on a degraded read every
  // detail URL on the site would 404, because the page list it resolves
  // against is empty for lack of data rather than for lack of pages.
  assertUpstreamHealthy(siteData);
  const pageConfig = getPageBySlug(siteData, slug);

  // CP-11: Resolve depth-2 nested sub-pages (e.g. /features/ai-sites) that the
  // migrator emits as pageConfig.slug="features/ai-sites". Next.js matches the
  // URL as [slug]="features" / [itemId]="ai-sites". Join the two segments and
  // check against pageConfigs BEFORE the single-segment !pageConfig guard.
  //
  // Disambiguation guarantee: collection items (blog posts, shows, products, team
  // members) are NEVER stored as pageConfigs, so getPageBySlug(siteData,
  // "blog/<post>") always returns undefined and the existing detail-item logic
  // below runs unchanged.
  const nestedSlug = `${slug}/${itemId}`;
  const nestedPage = getPageBySlug(siteData, nestedSlug);
  if (nestedPage) {
    // The owner turned this nested page off. A depth-2 page (the migrator
    // stores `/features/ai-sites` as one config with the slash in its slug) is
    // a PAGE, served here only because Next matches the URL as two segments,
    // so the switch has to mean the same thing on it as it does one level up.
    // Missing this arm is how a fix like this ships half-done: the route file
    // it obviously belongs in is `[slug]`, and the pages this arm serves never
    // appear there.
    //
    // `sitemap.xml` drops the same page through the same predicate, and it
    // lists these by their joined slug, so the file and the route agree here
    // too.
    if (isPageTurnedOff(nestedPage)) {
      refuseNegativeClaimFromFloor(siteData);
      return notFound();
    }
    // W25 review C2: a nested page whose body is entirely kit seed 404s, as in
    // `[slug]/page.tsx` (see src/lib/seo/seedOnlyPaths.ts).
    if (isSeedOnlySlug(await getSeedOnlyPaths(), nestedPage.slug)) return notFound();

    // Defensive guard: formats needing runtime component overrides or their own
    // interactive arms never render via renderComposedPage. If one appears nested,
    // return notFound() rather than misrender. `menu` is deliberately NOT here:
    // a menu page composes with no overrides (ComposedFormatBody ≡ ComposedPageBody
    // for it), and migrated location-scoped menus ship 2-segment slugs like
    // "moraga/dinner" (Breweries template, Gate-2 2026-07-15).
    //
    // T6 (two-axis detail-route design §2.1/§8) — `team` REMOVED from this set.
    // The alchemy43 blueprint authors `slug: "about/providers", format: "team"`,
    // which this guard 404'd unconditionally (found while wiring the scoped-
    // detail arm above, not caused by it). `team` needs no live component
    // override (unlike `products`' CartAdapter) and already composes fine as a
    // TOP-LEVEL page via the identical `renderComposedPage` → mapPageTemplate
    // `'team'` dispatch (`[slug]/page.tsx`'s COMPOSE_FORMATS). A nested team
    // page's OWN member detail links are 3-segment URLs; since W25f-2 the
    // `[...segments]` catch-all hands them back to this component with the
    // joined page slug, so they render here like any other member page.
    // `shows`/`products`/etc. are left untouched (no design-doc finding cites
    // them, and their detail arms carry real interactive/JSON-LD surface this
    // repo hasn't audited for the nested case).
    //
    // The set lives in `@/lib/pages/nestedItemRoute`: the catch-all refuses a
    // nested page's item URLs for exactly these formats.
    if (NON_NESTABLE_FORMATS.has(nestedPage.format)) return notFound();
    // Same live storefront overrides + controlled query as [slug]/page.tsx's
    // generic arm — a nested sub-page can compose a storefront group too, and
    // without the overrides its grid renders the bare (CartAdapter-less) arm.
    // Owner ideas T10/T11: read only when the nested page can use it.
    const sp = pageReadsQuery(nestedPage) && mayReadQuery() ? ((await searchParams) ?? {}) : {};
    const holdShopControls = shopControlsHeld(pageReadsQuery(nestedPage), mayReadQuery());
    // F323: the shop takes the same parsed query the items are read by.
    const productQuery = parseProductQuery(sp);
    return renderComposedPage({
      siteData,
      composedPage: nestedPage,
      components: liveProductsOverrides(productQuery, { holdShopControls }),
      productQuery,
      // F793: a search page nested under another page searches as a top-level one
      // does (its own ask-again links keep its parent/child address), and holds
      // its field and chips in the update window (F648). Undefined on every other format.
      lookupQuery: readLookupQuery(sp, nestedPage),
      holdShopControls,
    });
  }

  if (!pageConfig) {
    // Phase 0 of the two-axis detail-route design (§5.1, §7.2 step 10) — the
    // WS3 301 redirect mechanism. This is the MORE common redirect shape for
    // this route: a `from` deeper than 1 segment whose first segment was
    // never itself a page slug (e.g. a flattened `/classes/category/
    // baking-classes` — bug found while wiring this in: the nestedSlug check
    // above and the bottom-of-function fallthrough both require `pageConfig`
    // to already resolve, so a redirect check placed only at the end never
    // ran for this case). Checked BEFORE notFound() so it can never shadow a
    // real page/nested-page (both already returned above).
    //
    // docs/bugs/page-layer-unvalidated-redirect-target: resolved via
    // `resolveMissingItemRedirect()`, the same shared resolve+validate
    // helper `redirectOrNotFound()` below uses — not a hand-rolled
    // resolve+`permanentRedirect()`, so a hostile `to` 404s here too instead
    // of reaching `permanentRedirect()` unvalidated.
    const redirectTarget = resolveMissingItemRedirect(siteData.redirects, `/${slug}/${itemId}`);
    if (redirectTarget) permanentRedirect(redirectTarget);
    // Not from build-time floor data: a page created after the build is not ruled out.
    refuseNegativeClaimFromFloor(siteData);
    return notFound();
  }

  // The owner turned the PARENT page off, so its items go with it. An item
  // URL only exists because the page above it does: leaving `/menu/lasagne`
  // serving while `/menu` 404s would publish the page's whole collection one
  // URL at a time, through the exact links the page itself used to carry.
  // `buildSitemapEntries` already drops a page's detail items with the page
  // for the same reason, reading the same predicate.
  //
  // Distinct from the `detailPage.enabled` guard directly below it, which is a
  // different switch with a different subject: that one says "this page has no
  // per-item pages", this one says "this page is not live at all".
  if (isPageTurnedOff(pageConfig)) {
    refuseNegativeClaimFromFloor(siteData);
    return notFound();
  }

  // Guard: if detail pages are explicitly disabled for this page, return 404
  if (pageConfig.detailPage?.enabled === false) return notFound();

  // EVERY read below whose pool could have held this item, and whether it
  // actually happened (`@/lib/api/degradedRead`). Accumulated rather than
  // gathered in one place because this route resolves an item across arms that
  // return early: the products read runs first for any page carrying a
  // storefront binding and falls THROUGH to the collection and menu arms on a
  // miss, so its flag has to survive into them.
  const reads: DetailItemReads = [];

  // Every page of the site, home included: the item summary looks here for a
  // card on another page that links into this one (V7 F-D1). The same list
  // `lookupDetailItem` reads for the link rule.
  const sitePages = [...(siteData.pageConfigs ?? []), ...(siteData.homePageConfig ? [siteData.homePageConfig] : [])];

  // Discovery batch 3.10 item 15: JSON-LD pictures point at this site's own
  // stable image routes (`/img/<slug>/<id>`, `src/lib/media/stableImage.ts`)
  // whenever the site has a durable public origin; none (a demo) keeps today's.
  const imageOrigin = stableImageOrigin(siteData);

  // H177 - the inline rich-text image map for whichever arm ends up serving.
  //
  // Accumulated exactly like `reads` above, and for the same reason: the arms
  // return early, and the products read runs first for any page carrying a
  // storefront binding then falls THROUGH to the collection and menu arms. A
  // map built inside one arm would be missing whatever an earlier arm read.
  //
  // Seeded with the SHELL's map so a detail page whose rich text lives in the
  // page config (a standing intro above the item, say) resolves too.
  const richTextImages: Record<string, string> = { ...(siteData.richTextImageUrls ?? {}) };

  /**
   * The one place this route answers "there is no item at this URL", and the
   * only place allowed to.
   *
   * WHAT CHANGED AND WHY. Every arm below used to answer that question by
   * calling `redirectOrNotFound()` directly on a miss. A miss is exactly what a
   * FAILED read looks like: the fetch helpers swallow the error and hand back
   * an empty list, so "the item is not in this list" and "this list was never
   * read" are the same value (`@/lib/api/degradedRead`). A transient
   * VR_Client_API wobble therefore made every detail URL on the site answer
   * 404, and unlike the generic-page sibling of this defect (fixed in
   * `renderComposedPage.tsx`, which until F323 sat inside a Suspense boundary
   * and could only swap the body under an already-flushed 200) this component
   * is UN-SUSPENDED. The 404 was real, and a real 404 tells a crawler that a live,
   * published item is gone.
   *
   * Being un-suspended is also what makes the fix strictly better here: the
   * throw sets a genuine 5xx, which is "come back later" rather than "drop
   * this". It is the same property `assertUpstreamHealthy()` relies on at the
   * top of this component.
   *
   * The verdict lives in `decideDetailItemMiss` rather than inline, because the
   * ORDER is the decision and it is not the obvious one: an item in hand
   * settles it before any degraded flag is consulted. See that module.
   */
  const answerItemMissing = (found: unknown): never => {
    const { existenceUnknown } = decideDetailItemMiss({ found, reads });
    if (existenceUnknown) refuseUnknownItemExistence(pageConfig.format);
    return redirectOrNotFound(siteData, `/${slug}/${itemId}`);
  };

  // Show/event detail
  if (pageConfig.format === "shows") {
    const collectionId = getPageCollectionId(siteData, pageConfig.name, process.env.SHOWS_ID || "");
    const { shows, degraded, fromFloor, richTextImageUrls } = await getShowsRead(collectionId);
    reads.push({ source: "shows", degraded, fromFloor });
    Object.assign(richTextImages, richTextImageUrls);
    // Discovery batch 3.10 item 13: a show answers at its readable address
    // (`readableSegment.ts`); its id address, and a readable address from
    // before a title edit, redirect there permanently.
    const resolvedShow = resolveReadableSegment(shows, itemId);
    if (resolvedShow?.redirect) permanentRedirect(readableRedirectTarget(slug, resolvedShow.segment, (await searchParams) ?? {}));
    const show = resolvedShow?.item ?? null;
    const showSegment = resolvedShow?.segment ?? itemId;

    // Change B (docs/bugs/templates-soft-404-and-301-status): this arm used
    // to render a hand-rolled "Not found" page here at a soft status 200 —
    // the only arm in this file that did not call notFound() on a miss. Now
    // consistent with every other format: answerItemMissing() resolves an
    // authored redirect first, else notFound() (a real 404 via
    // src/app/not-found.tsx, same as every other arm below), and refuses both
    // of those when the read above is the reason `show` came back null.
    if (!show) return answerItemMissing(show);
    // F771 A3 (review B1): the related row, built only when this page draws it,
    // limited and trimmed on the server, each entry at its own address.
    const showSegments = readableSegments(shows);
    const showRelated = relatedRowFor(pageConfig.detailPage as DetailPageConfig | undefined, () => shows, show, slug, (entry) => showSegments.get(entry.id) ?? entry.id, withoutSeedCopyItems);

    // Discovery batch 3.1: a valid startDate in the business's own time zone
    // and a real address, or no Event node at all (see eventSchema.ts).
    const showEvent = buildShowEventJsonLd({
      title: show.title,
      // RT5-176: never a kit seed instruction in JSON-LD (lib/seo/seedCopy.ts).
      description: seedFreeText(show.description, 500),
      // Strip CloudFront signing params before embedding in long-lived JSON-LD
      // (crawler caches outlive the 300s signed-URL TTL), same treatment the
      // team branch already applies to member images.
      // Discovery batch 3.10 item 15: the picture's stable address on this
      // site (`/img/<slug>/<id>`), else the unsigned form as before.
      imageUrl: jsonLdImage(imageOrigin, itemImageUrl(imageOrigin, slug, show.id), show.imageUrl || show.image || undefined),
      url: buildDetailUrl(siteData, slug, showSegment),
      date: show.date,
      time: show.time,
      location: show.location,
      address: show.address,
      ticketsUrl: show.ticketsUrl,
      timezone: siteData.timezone,
      organizationId: siteOrganizationId(siteData),
      business: {
        name: siteData.businessInfo?.name || siteData.name,
        // "Customers don't visit this address" (discovery batch 3.6): never
        // published as an event's place either.
        address: siteData.businessInfo?.hideStreetAddress === true ? undefined : siteData.businessInfo?.address,
      },
    });
    if (showEvent.skipped) {
      console.info(
        JSON.stringify({ event: "jsonld.event.skipped", reason: showEvent.skipped, siteId: await currentSiteId(), itemId }),
      );
    }
    const showJsonLd = showEvent.schema;

    return (
      <>
        <JsonLd schema={withDetailBreadcrumbs(showJsonLd, { siteData, page: pageConfig, slug, itemSegment: showSegment, itemName: show.title })} />
        <Navbar hasMasthead={false} />
        {/* H177: the resolver wraps the RENDERER only. JsonLd, Navbar and Footer
            carry no CMS rich text, so the client boundary stays as small as it
            can be. See src/components/RichTextImages. */}
        <RichTextImages map={richTextImages}>
          <DetailPageTemplate
            slug={slug}
            format="shows"
            item={show as unknown as DetailItem}
            siteData={siteData as unknown as RendererSiteData}
            cta={pageConfig.cta as RendererPageCtaConfig | undefined}
            detailPage={pageConfig.detailPage as DetailPageConfig | undefined}
            // Cast: a show is the renderer's content item at runtime (id, title, image).
            relatedItems={showRelated as unknown as ContentItem[] | undefined}
          />
        </RichTextImages>
        <Footer />
      </>
    );
  }

  // Team member detail
  if (pageConfig.format === "team") {
    const collectionId = getPageCollectionId(siteData, pageConfig.name, process.env.TEAMMEMBERS_ID || "");
    const { members: teamMembers, degraded, fromFloor, richTextImageUrls } = await getTeamMembersRead(collectionId);
    reads.push({ source: "team", degraded, fromFloor });
    Object.assign(richTextImages, richTextImageUrls);
    // Discovery batch 3.10 item 13, as for shows above.
    const resolvedMember = resolveReadableSegment(teamMembers, itemId);
    if (resolvedMember?.redirect) permanentRedirect(readableRedirectTarget(slug, resolvedMember.segment, (await searchParams) ?? {}));
    const member = resolvedMember?.item;
    const memberSegment = resolvedMember?.segment ?? itemId;

    if (!member) return answerItemMissing(member);
    // F771 A3 (review B1): the related row, built only when this page draws it,
    // limited and trimmed on the server; a card's title is the name.
    const memberSegments = readableSegments(teamMembers);
    const memberRelated = relatedRowFor(
      pageConfig.detailPage as DetailPageConfig | undefined,
      () => teamMembers.map((m) => ({ ...m, title: m.name })),
      member,
      slug,
      (entry) => memberSegments.get(entry.id) ?? entry.id,
      withoutSeedCopyItems,
    );

    // B1.1 (docs/projects/isr-and-social-pass/plan.md): the per-member TikTok
    // arm is DELETED, not narrowed. It read every published TikTok integration
    // object through an untagged `clientFetchSafe`, filtered them by substring
    // against the member's handle, and then called TikTok's public oEmbed
    // endpoint ONCE PER POST from the server render. Two separate defects:
    //
    //   1. A third-party call at render time. No social platform is called while
    //      a page renders, on any surface, for any platform (plan §6b.1).
    //   2. An untagged read. `social/index.tsx` never carried a cache tag, and
    //      `/api/revalidate`'s `tagsForEvent` only ever emits `integration:<type>`
    //      and `site:<id>`, so NO webhook could ever have invalidated it. On an
    //      ISR site that read freezes at the build artifact permanently.
    //
    // The renderer stopped consuming the result in 1.77.0: its `socialEmbeds`
    // prop is inert and `DetailSocialEmbeds.tsx` is deleted, with
    // `DetailPage/noSocialEmbeds.test.tsx` standing as the tripwire. So this
    // branch had no consumer left to feed. A social band reads through
    // `getIntegrationItems()`, which is already tagged — see `B1.6`'s tripwire
    // at `src/lib/api/socialReadsAreTagged.test.ts`.

    // Strip CloudFront signing params before embedding in JSON-LD; signed
    // URLs expire after 300s but JSON-LD lives in crawler caches for days.
    // See @/components/JsonLd/unsignMediaUrl.ts for the full rationale.
    const memberImage = jsonLdImage(imageOrigin, itemImageUrl(imageOrigin, slug, member.id), member.imageUrl || member.image || undefined);
    const detailUrl = buildDetailUrl(siteData, slug, memberSegment);
    const memberDescription = seedFreeText(member.description, 500);
    const memberJsonLd: Record<string, unknown> = {
      '@context': 'https://schema.org',
      '@type': 'Person',
      name: member.name,
      ...(memberDescription ? { description: memberDescription } : {}),
      ...(memberImage ? { image: memberImage } : {}),
      ...(detailUrl
        ? { url: detailUrl }
        : {}),
      ...(siteData.businessInfo?.name
        ? {
            worksFor: {
              '@type': 'Organization',
              name: siteData.businessInfo.name,
            },
          }
        : {}),
    };

    return (
      <>
        <JsonLd schema={withDetailBreadcrumbs(memberJsonLd, { siteData, page: pageConfig, slug, itemSegment: memberSegment, itemName: member.name })} />
        <Navbar hasMasthead={false} />
        <RichTextImages map={richTextImages}>
          <DetailPageTemplate
            slug={slug}
            format="team"
            item={member as unknown as DetailItem}
            siteData={siteData as unknown as RendererSiteData}
            cta={pageConfig.cta as RendererPageCtaConfig | undefined}
            detailPage={pageConfig.detailPage as DetailPageConfig | undefined}
            // Cast: a member is the renderer's content item at runtime (id, title, image).
            relatedItems={memberRelated as unknown as ContentItem[] | undefined}
          />
        </RichTextImages>
        <Footer />
      </>
    );
  }

  // Product detail — fires for format:'products' pages AND for any page whose
  // bindings (at any depth, incl. coordinated-group children) name a payments
  // provider: a storefront group is composable on ANY page (universal page
  // model), and its tiles link here. First live Square E2E: the catalog-format
  // Shop page's Square PDPs 404'd because this arm was format-gated.
  //
  // Provider resolution reuses the composition collector rather than
  // re-walking the shapes; no payments binding (products format only) ⇒
  // undefined ⇒ getProducts' legacy stripe default.
  const { integrationTypes } = collectBindingTargets(pageConfig);
  const paymentsProvider = integrationTypes.find((t) => isPaymentsProvider(t));
  const productRead = readsProviderProduct(pageConfig, paymentsProvider)
    ? await getProductByIdRead(itemId, paymentsProvider ?? "stripe")
    : null;
  const product = productRead?.product ?? null;
  // Recorded whether or not this arm serves the request. On a non-products page
  // a product miss falls THROUGH to the collection and menu arms below, so a
  // degraded products read has to still be accountable when one of those arms
  // reaches its own miss: the item may well have been in the list that failed.
  if (productRead) {
    reads.push({ source: "products", degraded: productRead.degraded, fromFloor: productRead.fromFloor });
    Object.assign(richTextImages, productRead.richTextImageUrls);
  }
  // A products page with no collection behind it has no other arm that could
  // serve this id, so a miss there is a 404. Storefront Phase 0.1 (D1): when
  // the page's detail route serves a collection, the miss falls through to the
  // collection arm below instead of 404ing a real seeded item.
  if (!product && providerMissIsFinal(pageConfig))
    return answerItemMissing(product);
  if (product) {
    // Fetch supplemental integrations for the detail page (non-payments ones —
    // the page's payments binding must not double-render as a supplemental feed)
    const detailIntegrations = (pageConfig.detailPage?.integrations ?? [])
      .filter(i => !isPaymentsProvider(i.type ?? i.name));

    const detailSupplemental = await Promise.all(
      detailIntegrations.map(async (binding) => {
        const type = (binding.type ?? binding.name ?? '').toLowerCase();
        const { items } = await getIntegrationItems(type, { limit: 10 });
        return { items, displayAs: binding.displayAs ?? 'feed', type };
      })
    );

    // Product JSON-LD describes THE VARIANT THIS PAGE RENDERS.
    //
    // It used to require `typeof === 'string'` on every field, which meant a
    // variant-priced product (a map) resolved to no price, fell through to
    // `Thing`, and shipped no price, no currency and no availability at all.
    // The comment here said picking a default variant was "a renderer-level
    // concern"; it is, and the renderer has already picked one. With nothing
    // selected it resolves the active variant to the first authored value, and
    // the hero's price and the buy box's enabled state are both computed for
    // that variant. So the variant on display is a fact about the response, and
    // reading these fields for it is what makes the schema agree with the HTML
    // rather than describe a product the page is not showing.
    //
    // `@/lib/detail/productOffer` carries the full reasoning, including why an
    // `AggregateOffer` price range is the wrong shape (Google: "Don't use
    // AggregateOffer to describe a set of product variants") and why Google's
    // own `ProductGroup` variant markup is unreachable from a route that cannot
    // preselect a variant by URL.
    // W1 (D14): the page starts on the first size that sells, so the Offer does too.
    const offerVariant = offerVariantKey(product.usingVariant, product.notForSaleVariants);
    const variantValues = product.usingVariant?.values;
    const productName = offerFieldValue(product.name, offerVariant, variantValues);
    const productPrice = offerFieldValue(product.price, offerVariant, variantValues);
    // Image stays scalar-only, deliberately, and is the one field NOT widened
    // here. `unsignMediaUrl`'s docblock records that a stripped media URL 403s
    // on this distribution "regardless of approach", so the JSON-LD `image` is
    // unusable today and its absence is an accepted degradation. Widening it
    // would add a knowingly-unfetchable URL to nine more products, which is
    // more wrong claims, not fewer.
    const productImage =
      typeof product.imageUrl === 'string' ? product.imageUrl : undefined;
    const productDescription = seedFreeText(offerFieldValue(product.description, offerVariant, variantValues), 500);

    // The claim and the button come from ONE function, evaluated at the SAME
    // variant. `resolveStock` + `computeStockState` is exactly the pair
    // `DetailAddToCart` uses to decide whether to draw the disabled "Out of
    // stock" control, so the JSON-LD cannot say In Stock on a page that says
    // otherwise. `tracked: false` means the merchant never opted into inventory
    // tracking, and that is passed on as `undefined` so the field is omitted
    // rather than guessed at.
    //
    // A product with no variants keeps `computeProductStockState`, byte for
    // byte as before: with no variant key there is nothing to resolve against,
    // and that helper is the one that reduces a scalar count to the same answer.
    //
    // Deliberately NOT the product-level aggregate for a variant product. That
    // is what a product CARD shows, and pairing an aggregate "in stock" with
    // the rendered variant's price is a pair that stops being jointly true the
    // moment the rendered variant is the sold-out one, which is this bug again
    // one level up.
    //
    // Only this arm has stock to report. The collection and menu arms below
    // serve collection objects, which carry no inventory in the platform model,
    // so they emit no availability at all rather than a made-up one.
    const productStock = offerVariant
      ? computeStockState(resolveStock(product.stock, offerVariant), product.lowStockThreshold)
      : computeProductStockState(product.stock, product.lowStockThreshold);
    const productJsonLd = buildDetailJsonLd({
      format: 'products',
      title: productName || 'Product',
      description: productDescription,
      imageUrl: jsonLdImage(imageOrigin, itemImageUrl(imageOrigin, slug, itemId), productImage),
      url: buildDetailUrl(siteData, slug, itemId),
      price: productPrice,
      // Real, when the provider gave us one. Square does; Stripe never captured
      // it, and the Offer builder owns that fallback and names it.
      currency: product.priceCurrency,
      // W1 (D13, D14): an item, or the rendered size, that cannot be bought is
      // OutOfStock; otherwise the stock state's answer, as before.
      inStock: offerInStock(productStock, product, offerVariant),
      sku: product._id,
      // Discovery batch 3.2: with no publishable price the product is judged
      // as content (article or no node), never a bare Thing.
      bodyText: productDescription,
      organizationId: siteOrganizationId(siteData),
      organizationName: siteData.businessInfo?.name || siteData.name,
    });

    // Build the renderer detail config. The route already renders supplemental
    // integrations + CTA in its own blocks below, so scope the renderer's
    // sections to the buy box (hero/variants/addToCart/content) to avoid
    // double-rendering. Honor any explicitly-configured sections by filtering
    // out the route-owned ones.
    // F771 A3: `related` is no longer route-owned; the row draws from the shop's
    // own list (the read above), as every other arm's does.
    const ROUTE_OWNED_SECTIONS = new Set<DetailSection>([
      "supplementalIntegrations",
      "cta",
    ]);
    const providerType = paymentsProvider ?? "stripe";
    // Review B1: built only when the page draws the row; the shop's list is
    // mapped only then, limited and trimmed before it crosses to the browser.
    const productRelated = relatedRowFor(
      pageConfig.detailPage as DetailPageConfig | undefined,
      () => (productRead?.products ?? []).map((p) => productToContentItem(p, providerType)),
      { id: String(product._id ?? "") },
      slug,
      (entry) => entry.id,
      withoutSeedCopyItems,
    );
    // The runtime `detailPage` may carry v0.4.0 fields (sections, heroVariant,
    // etc.) the Templates `PageConfig` type doesn't declare — view it through
    // the renderer's config type to read them safely.
    const existingDetailPage = pageConfig.detailPage as DetailPageConfig | undefined;
    const configuredSections = existingDetailPage?.sections;
    const buyBoxSections: DetailSection[] = (configuredSections ?? [
      "hero",
      "variants",
      "addToCart",
      "content",
    ]).filter((s) => !ROUTE_OWNED_SECTIONS.has(s));

    const rendererDetailPage: DetailPageConfig = {
      ...existingDetailPage,
      sections: buyBoxSections,
    };

    return (
      <>
        <JsonLd schema={withDetailBreadcrumbs(productJsonLd, { siteData, page: pageConfig, slug, itemSegment: itemId, itemName: productName })} />
        <Navbar hasMasthead={false} />
        <RichTextImages map={richTextImages}>
          <ProductDetailRenderer
            item={templatesProductToRenderer(product, siteLogo)}
            siteData={siteData}
            slug={slug}
            detailPage={rendererDetailPage}
            cta={pageConfig.cta as RendererPageCtaConfig | undefined}
            storefrontConfig={resolveStorefrontSectionConfig(pageConfig)}
            relatedItems={productRelated as unknown as ContentItem[] | undefined}
          />
        </RichTextImages>
        {detailSupplemental.length > 0 && (
          <div className="content-grid py-8">
            {detailSupplemental.map((section, i) => (
              <div key={i} className="mb-8">
                <h3 className="text-lg font-semibold mb-4 capitalize" style={{ color: 'var(--text-primary)' }}>
                  {section.type}
                </h3>
                <ContentRenderer
                  items={section.items}
                  displayAs={section.displayAs}
                  slug={slug}
                />
              </div>
            ))}
          </div>
        )}
        <CTASectionTemplate siteData={siteData as unknown as RendererSiteData} />
        <Footer />
      </>
    );
  }

  // Generic CMS collection-list item detail (products, menu/catalog entries, etc.)
  // — GENERALIZED into the two-axis detail-route design's scoped-detail arm
  // (§7.2 steps 4-9, T1). A collection-list grid links each card to
  // /<slug>/<mongoId>; without this arm every such click falls through to
  // notFound() below (there is no products/shows/team format match for a
  // plain CMS collection). ALSO fires for any page carrying
  // `detailPage.itemCollectionId` regardless of format — this is what lets a
  // `location-hub` page (§15.5 — no new semantic-marker format) host a
  // scoped detail route: "a page that scopes a collection also hosts detail
  // routes for the items in that scope, rendered in that page's context."
  //
  // ALSO fires for `format:'recipes'`. A recipe is an ordinary collection
  // object, so this arm serves it with no new fetch path — but without the
  // arm claiming it, a recipes page matches nothing above and every recipe URL
  // reaches the `notFound()` at the bottom of this function. An unknown page
  // FORMAT hard-404s here (unlike an unknown detail SECTION, which the
  // renderer skips silently), so "the renderer will ship the format later" is
  // not a fallback. `servesCollectionDetail` owns that list and is tested by
  // being CALLED (`src/lib/detail/detailFormats.test.ts`); this file's JSX
  // means nothing inline here could be.
  const scopedDetailPage = pageConfig.detailPage;
  if (servesCollectionDetail(pageConfig)) {
    // §7.2 steps 5-6 — one shared resolver, because `/og/[slug]/[itemId]` has
    // to land on the SAME item for the same URL or a correct page ships under
    // another recipe's social card. `_id` first unconditionally (no existing
    // URL can change meaning), then `raw[itemKeyField]` when configured;
    // `scope` restricts which items are addressable, absent scope ⇒ identity.
    const lookup = await lookupDetailItem(siteData, pageConfig, itemId);
    // `null` means the PAGE addresses no collection at all, which is a
    // misconfiguration rather than a failed read: nothing was fetched, so there
    // is nothing to record. A degraded PRODUCTS read from the arm above can
    // still make the answer unknowable, which is why this goes through the
    // shared helper rather than straight to `redirectOrNotFound`.
    if (!lookup) return answerItemMissing(undefined);
    const { collectionId, unscopedItems, scopedItems, item } = lookup;
    reads.push({ source: "collection", degraded: lookup.degraded, fromFloor: lookup.fromFloor });
    Object.assign(richTextImages, lookup.richTextImageUrls);
    const itemKeyField = scopedDetailPage?.itemKeyField;

    if (!item) {
      // §7.2 step 7 — the doorway-page guard: an item that exists in the
      // UNSCOPED pool but was excluded by `scope` is a hard 404, never a
      // FALLBACK redirect to the unscoped page (that would invite crawling
      // the full cross-product — the 20 non-existent alchemy43 cells, §3).
      // Logged so a scope-exclusion 404 is distinguishable from a genuine
      // miss. Unrelated to (and not weakened by) redirectOrNotFound() below:
      // that only resolves an AUTHORED entry in siteData.redirects for this
      // exact path, never a derived fallback to the unscoped page.
      if (isDoorwayMiss(unscopedItems, itemId, itemKeyField)) {
        console.warn(
          `[detail-route] doorway-page guard: "${itemId}" exists in collection ${collectionId} but is excluded by page "${slug}"'s scope`,
        );
      }
      // A degraded read cannot reach the warning above: `unscopedItems` is
      // empty on one, so `isDoorwayMiss` is false. The two verdicts do not
      // overlap, and only this one can be manufactured out of an absence.
      return answerItemMissing(item);
    }

    // BLOG2: this item's own body pictures at their stable address
    // (`/img/<slug>/<id>/<file>`, served by `src/app/img/[slug]/[itemId]/[file]`),
    // over the signed map, so every other key keeps its signed URL. Built from
    // the looked-up item, the one that route finds by the same lookup.
    const postImages = {
      ...richTextImages,
      ...stableRichTextImageMap(slug, item.id, item.raw, {
        collect: collectRichTextImageKeys,
        stableUrl: stableRichTextImageUrl,
      }),
    };

    // §7.2 step 8 — resolve ONE context object (e.g. the location this page
    // is scoped to). Unresolvable ⇒ undefined; render without context
    // rather than 404 (a broken join must degrade, not delete a page).
    const contextRaw = await resolveDetailContext(scopedDetailPage?.context);
    // §7.2 step 9 — overlay `context.overrides` (itemField ← contextField)
    // onto a CLONE of the item. Most-specific-wins; absent context/overrides
    // ⇒ the item is returned untouched.
    const effectiveItem = applyContextOverrides(item, contextRaw, scopedDetailPage?.context?.overrides);

    // RT5-176: a kit seed instruction is no description (lib/seo/seedCopy.ts).
    const cleanDesc = seedFreeText(effectiveItem.description, 500);
    // A recipe's own fields: the authored ingredient and step lines verbatim,
    // and the three time scalars whose SUM is the total (derived here, never
    // authored, so it cannot contradict its parts).
    const recipe =
      pageConfig.format === RECIPES_FORMAT
        ? readRecipeFields(effectiveItem.raw as Record<string, unknown> | undefined)
        : undefined;
    // `durable`, not `deployed`: a Recipe's image sits in Google's index for
    // weeks, so an Amplify build host must be refused here exactly as it is for
    // the `url` two lines below.
    const durableOrigin = recipe ? resolveSitePublicBase(siteData, { surface: "durable" }) : "";
    const recipeCardUrl = durableOrigin
      ? buildOgItemImageUrl(durableOrigin, slug, itemId)
      : undefined;
    const itemJsonLd = buildDetailJsonLd({
      // The format is passed rather than hardcoded `"products"`. It had to be:
      // with the hardcode in place a `case 'recipes'` in buildDetailJsonLd is
      // unreachable, so the whole Recipe branch would be dead code that still
      // reads like coverage. `detailJsonLdFormat` maps everything that is not
      // recipes back to today's `"products"` on purpose — see its doc comment.
      format: detailJsonLdFormat(pageConfig.format),
      title: effectiveItem.title || pageConfig.name,
      // Same C15 defect one field over: `cleanDesc` strips the ITEM's
      // description, and the fallback reached the recipe `summary` raw. This
      // value is embedded in long-lived Recipe JSON-LD that crawler caches
      // outlive, so shipping markup here is worse than shipping it in a meta
      // tag. 500, not 160: JSON-LD has room and is not a preview card.
      description: cleanDesc ?? plainMeta(seedFreeMeta(recipe?.summary), 500),
      // Strip CloudFront signing params before embedding in long-lived JSON-LD
      // (crawler caches outlive the signed-URL TTL) — same treatment the
      // shows/team branches apply to their media.
      imageUrl: jsonLdImage(imageOrigin, itemImageUrl(imageOrigin, slug, itemId), effectiveItem.imageUrl),
      url: buildDetailUrl(siteData, slug, itemId),
      price: typeof effectiveItem.price === "string" ? effectiveItem.price : undefined,
      sku: effectiveItem.id,
      // R4: the Article carries when the item last changed (absent when the
      // record has no timestamp; never the clock).
      dateModified: effectiveItem.updatedAt,
      // Discovery batch 3.2: what decides BlogPosting, Article or no node for
      // an item with no publishable price. The recipe spread below overrides
      // datePublished with the same value for a recipe.
      bodyText: seedFreeText(effectiveItem.raw?.body, 500) ?? cleanDesc,
      datePublished: effectiveItem.date,
      itemAuthor: typeof effectiveItem.raw?.author === "string" ? effectiveItem.raw.author : undefined,
      organizationId: siteOrganizationId(siteData),
      organizationName: siteData.businessInfo?.name || siteData.name,
      ...(recipe
        ? {
            durableImageUrl: recipeCardUrl,
            recipeIngredients: recipe.ingredients,
            recipeInstructions: recipe.steps,
            prepMinutes: recipe.prepMinutes,
            cookMinutes: recipe.cookMinutes,
            restMinutes: recipe.restMinutes,
            recipeYield: recipe.recipeYield,
            // The bakery is the author of its own recipes.
            authorName: siteData.businessInfo?.name,
            datePublished: effectiveItem.date,
          }
        : {}),
    });

    // Storefront Phase 0.1: a `products` page bound to a collection (the resale
    // shop, and every kit storefront Phase 3 authors) is a PRODUCT page. Same buy
    // box, spec pairs and purchase rule as a provider product. The JSON-LD above
    // already describes it as a product (`detailJsonLdFormat` maps it so).
    if (pageConfig.format === "products") {
      const storefrontConfig = resolveStorefrontSectionConfig(pageConfig);
      const collectionProduct = contentItemToProduct(effectiveItem, { specFields: storefrontConfig?.specFields });
      return (
        <>
          <JsonLd schema={withDetailBreadcrumbs(itemJsonLd, { siteData, page: pageConfig, slug, itemSegment: itemId, itemName: effectiveItem.title || undefined })} />
          <Navbar hasMasthead={false} />
          <RichTextImages map={postImages}>
          <ProductDetailRenderer
            item={{ ...collectionProduct, imageUrl: collectionProduct.imageUrl || siteLogo }}
            siteData={siteData}
            slug={slug}
            // Same Templates-to-renderer config bridge the generic arm below uses.
            detailPage={scopedDetailPage as DetailPageConfig | undefined}
            cta={pageConfig.cta as RendererPageCtaConfig | undefined}
            storefrontConfig={storefrontConfig}
            // Storefront designs (plan-2a): a look's product page reads the item's
            // own fields and its sibling items (a venue's seasons). The look itself
            // rides `storefrontConfig.shell`.
            productSource={effectiveItem.raw as Record<string, unknown> | undefined}
            collectionItems={unscopedItems}
            // F771 A3: the related row, from the list as this page scopes it.
            relatedItems={relatedRowFor(scopedDetailPage as DetailPageConfig | undefined, () => scopedItems, effectiveItem, slug, (entry) => itemSegment(entry, itemKeyField), withoutSeedCopyItems) as unknown as ContentItem[] | undefined}
            // V7 F-D1: the product's own outbound link (a tile's Order link) and
            // card facts, under the buy box, as on every other item page.
            // Decided HERE, on the server: the renderer is a client component,
            // and only the result (a few strings) crosses to it.
            itemSummary={resolveItemSummary({
              page: pageConfig,
              pages: sitePages,
              collectionId,
              item: effectiveItem,
              format: "products",
              detailPage: scopedDetailPage as DetailPageConfig | undefined,
              sections: resolveDetailSections("products", scopedDetailPage as DetailPageConfig | undefined),
            })}
          />
          </RichTextImages>
          <Footer />
        </>
      );
    }

    // V7 F-D1: the item's own outbound link (a role's apply URL) and the card
    // facts the generic hero never draws, directly under the hero. While
    // Detail pages are on the card links here instead of to that link, so this
    // page is the only place a visitor can still reach it. Nothing to draw ⇒
    // the single template render, exactly as before. See
    // `@/components/DetailItemSummary` (`renderItemDetail`).
    return (
      <>
        <JsonLd schema={withDetailBreadcrumbs(itemJsonLd, { siteData, page: pageConfig, slug, itemSegment: itemId, itemName: effectiveItem.title || undefined })} />
        <Navbar hasMasthead={false} />
        <RichTextImages map={postImages}>
          {renderItemDetail({
            Template: DetailPageTemplate,
            resolveSections: resolveDetailSections,
            format: pageConfig.format,
            props: {
              slug,
              format: pageConfig.format,
              // Same bridge as every arm in this file: the collection item is the
              // renderer's generic detail item at runtime, under another declared type.
              item: withoutUnsafeHeroLink(effectiveItem) as unknown as DetailItem,
              siteData: siteData as unknown as RendererSiteData,
              cta: pageConfig.cta as RendererPageCtaConfig | undefined,
              detailPage: scopedDetailPage as DetailPageConfig | undefined,
              context: contextRaw,
              // F771 A3: the related row, from the list as this page scopes it.
              relatedItems: relatedRowFor(scopedDetailPage as DetailPageConfig | undefined, () => scopedItems, effectiveItem, slug, (entry) => itemSegment(entry, itemKeyField), withoutSeedCopyItems) as unknown as ContentItem[] | undefined,
            },
            summary: resolveItemSummary({
              page: pageConfig,
              pages: sitePages,
              collectionId,
              item: effectiveItem,
              format: pageConfig.format,
              detailPage: scopedDetailPage as DetailPageConfig | undefined,
              sections: resolveDetailSections(pageConfig.format, scopedDetailPage as DetailPageConfig | undefined),
            }),
            accent: siteData.primary ?? undefined,
            textInverse: siteData["text-inverse"] ?? undefined,
          })}
        </RichTextImages>
        <Footer />
      </>
    );
  }

  // Menu item detail (Levain PDP round — bakery page-by-page gate). Gate
  // matches the H1 doctrine the renderer's tile links follow: absent/null
  // detailPage means detail-ON; only an explicit enabled:false 404s. (The
  // route existing at all is new — fleet menu tiles only started LINKING here
  // with the same renderer bump, so defaults stay coherent.) A menu page
  // carries TWO bindings (categories + items) — resolve the ITEMS one by
  // menuRole, mirroring the renderer's blocks.ts fallbacks;
  // getPageCollectionId would blindly take the FIRST binding (categories).
  if (pageConfig.format === "menu") {
    // detailPage.enabled === false already 404'd at the top-of-function H1
    // gate — TS narrowing proves it can't recur here.
    const { itemsCollectionId, siblingCollectionIds } =
      resolveMenuDetailCollections(pageConfig);
    // The PAGE carries no items binding at all: misconfigured, not unread.
    // Routed through the shared helper for the same reason as the arm above, a
    // degraded products read from earlier in this request can still make the
    // answer unknowable.
    if (!itemsCollectionId && siblingCollectionIds.length === 0)
      return answerItemMissing(undefined);

    // The ITEMS binding is the primary pool; SIBLING bindings (the extra
    // collections a menu page carries around the pair — e.g. the bakery
    // catering page's cakes carousel, whose detail-eligible cards link here
    // too) are searched in binding order when the item isn't a menu item.
    // The pool the item came from feeds its related shelf.
    type PoolItem = Awaited<
      ReturnType<typeof getCollectionItems>
    >["items"][number];
    let pool: PoolItem[] = [];
    let item: PoolItem | undefined;
    // The collection the item came from: the summary reads that binding's card.
    let poolCollectionId: string | undefined;
    // Two-axis detail-route design, Phase 1 (T2) — `_id` first unconditionally,
    // then `raw[itemKeyField]` when configured. Shared with the scoped-detail
    // arm above via `resolveItem` so both arms agree on lookup semantics.
    const menuItemKeyField = pageConfig.detailPage?.itemKeyField;
    if (itemsCollectionId) {
      // Every item, not the first 100 (v5 search R4).
      const read = await getAllCollectionItems(itemsCollectionId);
      const { degraded, fromFloor, richTextImageUrls } = read;
      // `_system` readable, then the binding's field map (lib/detail/detailItems).
      const items = enterDetailItems(read.items, detailFieldMap(pageConfig, itemsCollectionId));
      reads.push({ source: "menu-items", degraded, fromFloor });
      Object.assign(richTextImages, richTextImageUrls);
      item = resolveItem(items, itemId, menuItemKeyField);
      if (item) {
        pool = items;
        poolCollectionId = itemsCollectionId;
      }
    }
    if (!item) {
      for (const cid of siblingCollectionIds) {
        const read = await getAllCollectionItems(cid);
        const { degraded, fromFloor, richTextImageUrls } = read;
        const items = enterDetailItems(read.items, detailFieldMap(pageConfig, cid));
        reads.push({ source: "menu-sibling", degraded, fromFloor });
        Object.assign(richTextImages, richTextImageUrls);
        const hit = resolveItem(items, itemId, menuItemKeyField);
        if (hit) {
          item = hit;
          pool = items;
          poolCollectionId = cid;
          break;
        }
      }
    }
    // This is the arm where the ordering inside `decideDetailItemMiss` earns
    // its keep: the loop above stops at the first hit, so a page whose ITEMS
    // read failed and whose second sibling then produced the item has both a
    // degraded read and the item in hand. It rendered before this change and
    // still does. Refusing on the flag first would have broken it, and would
    // have broken it MORE often the more bindings a menu page carries.
    if (!item) return answerItemMissing(item);

    // Related shelf: same category first (excluding self), then the rest —
    // href OVERRIDDEN to the item's own detail page so the shelf never
    // follows the item-authored order link. Sibling collections rarely carry
    // a category field, so their whole pool matches (e.g. "More Cakes").
    // F771 A3 (review B1): the one related rule every arm uses, built only when
    // this page draws the row, limited and trimmed on the server.
    const relatedItems = relatedRowFor(pageConfig.detailPage as DetailPageConfig | undefined, () => pool, item, slug, (it) => itemSegment(it, menuItemKeyField), withoutSeedCopyItems) as unknown as ContentItem[] | undefined;

    const cleanDesc = seedFreeText(item.description, 500);
    const itemJsonLd = buildDetailJsonLd({
      format: "products",
      title: item.title || pageConfig.name,
      description: cleanDesc,
      imageUrl: jsonLdImage(imageOrigin, itemImageUrl(imageOrigin, slug, itemId), item.imageUrl),
      url: buildDetailUrl(siteData, slug, itemId),
      price: typeof item.price === "string" ? item.price : undefined,
      sku: item.id,
      // Discovery batch 3.2, same as the collection arm above.
      bodyText: seedFreeText(item.raw?.body, 500) ?? cleanDesc,
      datePublished: item.date,
      dateModified: item.updatedAt,
      itemAuthor: typeof item.raw?.author === "string" ? item.raw.author : undefined,
      organizationId: siteOrganizationId(siteData),
      organizationName: siteData.businessInfo?.name || siteData.name,
    });

    return (
      <>
        <JsonLd schema={withDetailBreadcrumbs(itemJsonLd, { siteData, page: pageConfig, slug, itemSegment: itemId, itemName: item.title || undefined })} />
        <Navbar hasMasthead={false} />
        <RichTextImages map={richTextImages}>
          {/* V7 F-D1: a sibling pool's card (the catering page's tiles) links
              here while Detail pages are on, so the item's own external link is
              drawn here, as on the collection arm. A menu tile never draws an
              item-authored link (MenuTileCard), and a relative link draws
              nothing, so a plain menu item renders as before. */}
          {renderItemDetail({
            Template: DetailPageTemplate,
            resolveSections: resolveDetailSections,
            format: pageConfig.format,
            props: {
              slug,
              format: pageConfig.format,
              // Same bridge as the arms above: a collection item, under another declared type.
              item: withoutUnsafeHeroLink(item) as unknown as DetailItem,
              siteData: siteData as unknown as RendererSiteData,
              cta: pageConfig.cta as RendererPageCtaConfig | undefined,
              detailPage: pageConfig.detailPage as DetailPageConfig | undefined,
              relatedItems,
            },
            summary: poolCollectionId
              ? resolveItemSummary({
                  page: pageConfig,
                  pages: sitePages,
                  collectionId: poolCollectionId,
                  item,
                  format: pageConfig.format,
                  detailPage: pageConfig.detailPage as DetailPageConfig | undefined,
                  sections: resolveDetailSections(pageConfig.format, pageConfig.detailPage as DetailPageConfig | undefined),
                })
              : undefined,
            accent: siteData.primary ?? undefined,
            textInverse: siteData["text-inverse"] ?? undefined,
          })}
        </RichTextImages>
        <Footer />
      </>
    );
  }

  // Phase 0 of the two-axis detail-route design (§5.1, §7.2 step 10) — the
  // WS3 301 redirect mechanism.
  //
  // docs/bugs/templates-soft-404-and-301-status, Change A / Open Question 2:
  // this used to be the ONLY place in the file that could resolve a deep
  // authored redirect, and it was reachable ONLY when `pageConfig.format`
  // matched none of the named arms above — every named arm answered "does
  // this item exist?" and called `notFound()` inline, before this fallback
  // could ever run for it. That made a 2-segment authored redirect whose
  // `from` sits under a live page slug (e.g. `/shop/retired-sku`, `shop`
  // live) unreachable and hard-404 (measured; see plan.md §Change 1a).
  //
  // Now REDUNDANT for every named format (shows/team/products/collection-
  // list/menu): each of those arms' own missing-item branch calls
  // `answerItemMissing()` above, which reaches the identical redirect through
  // the same `redirectOrNotFound()` and the same `resolveMissingItemRedirect()`
  // (which already composes `resolveRedirect()` with the
  // `isSameOriginRedirectTarget()` guard).
  //
  // docs/bugs/page-layer-unvalidated-redirect-target: the guard gap this
  // comment used to note here ("a pre-existing gap this diff does not close
  // here") is CLOSED — this fallback now goes through the same
  // `resolveMissingItemRedirect()` helper as `redirectOrNotFound()` and the
  // `!pageConfig` branch above, instead of a bare `resolveRedirect()` +
  // `permanentRedirect()` with no same-origin check. All three of this
  // file's redirect call sites, plus `[slug]/page.tsx` and
  // `[...segments]/page.tsx`, now share one decision function — see
  // `@/lib/redirects.ts`'s `isSameOriginRedirectTarget` doc comment.
  //
  // Still genuinely reachable, and still needed, for a `pageConfig.format`
  // that matches NO arm in this file at all (e.g. schedule, subscribe,
  // checkout-success, checkout-cancel, home) — every real arm above already
  // returned in that case, so a redirect resolved here can never shadow live
  // content by construction. `siteData.redirects` is absent/empty for every
  // site with nothing renamed (the fleet default), so `resolveRedirect`
  // short-circuits to `undefined` with one length check — zero extra
  // upstream calls, byte-identical to today.
  // Routed through the same helper as every arm above rather than resolving the
  // redirect inline. On healthy data it is byte-identical (the helper reaches
  // the same authored redirect via the same `resolveMissingItemRedirect()`, and
  // falls back to the same `notFound()`); what it adds is the one case this
  // fallthrough can still be wrong about. A page whose format matches no arm
  // here can still carry a storefront binding, so the products read above may
  // have failed and this URL may be a real product.
  return answerItemMissing(undefined);
}

/**
 * Resolve a menu page's detail-searchable collections from its blocks. Menu
 * pages carry a categories + items binding pair (on a monolith page-template
 * block or a coordinated group's `menu-items` child) — mirror the renderer's
 * blocks.ts resolution: `sectionConfig.menuRole === 'items'` wins, then a
 * binding titled like "items", then the LAST binding (the monolith fallback).
 * Every OTHER collection binding except the categories one (whose objects are
 * category headers, never detail items) is a SIBLING pool — e.g. the bakery
 * catering page's cakes carousel — searched when the item isn't a menu item.
 */
function resolveMenuDetailCollections(pageConfig: { blocks?: unknown }): {
  itemsCollectionId: string | undefined;
  siblingCollectionIds: string[];
} {
  type LooseBinding = {
    collectionId?: string;
    title?: string;
    sectionConfig?: { menuRole?: string };
  };
  type LooseBlock = {
    type?: { kind?: string };
    config?: { bindings?: LooseBinding[]; children?: LooseBlock[] };
  };
  const collect = (blocks: LooseBlock[]): LooseBinding[] =>
    blocks.flatMap((b) => [
      ...(b?.config?.bindings ?? []),
      ...(Array.isArray(b?.config?.children) ? collect(b.config.children) : []),
    ]);
  const bindings = collect(
    Array.isArray(pageConfig.blocks) ? (pageConfig.blocks as LooseBlock[]) : []
  ).filter((b) => b.collectionId);
  const itemsB =
    bindings.find((b) => b.sectionConfig?.menuRole === "items") ??
    bindings.find((b) => (b.title ?? "").toLowerCase().includes("item")) ??
    bindings[bindings.length - 1];
  const categoriesB =
    bindings.find((b) => b.sectionConfig?.menuRole === "categories") ??
    bindings.find((b) => (b.title ?? "").toLowerCase().includes("categor"));
  const seen = new Set<string>();
  const siblingCollectionIds = bindings
    .filter(
      (b) =>
        b !== itemsB &&
        b !== categoriesB &&
        b.collectionId !== itemsB?.collectionId &&
        b.collectionId !== categoriesB?.collectionId
    )
    .map((b) => b.collectionId!)
    .filter((id) => (seen.has(id) ? false : (seen.add(id), true)));
  return { itemsCollectionId: itemsB?.collectionId, siblingCollectionIds };
}

/**
 * The menu item a detail address names, for its metadata (RT5-166): the same
 * pools in the same order as the render's menu arm (the items binding, then
 * each sibling), the same `_system` and field-map entry, the same lookup. A
 * degraded read or a miss is `undefined`, and the caller falls back to the
 * page-level title it always used.
 */
async function findMenuItemForMeta(
  pageConfig: SiteData['pageConfigs'][number],
  itemId: string
): Promise<{ title?: unknown; description?: unknown } | undefined> {
  const { itemsCollectionId, siblingCollectionIds } = resolveMenuDetailCollections(pageConfig);
  const keyField = pageConfig.detailPage?.itemKeyField;
  for (const cid of [itemsCollectionId, ...siblingCollectionIds]) {
    if (!cid) continue;
    const read = await getAllCollectionItems(cid);
    const hit = resolveItem(enterDetailItems(read.items, detailFieldMap(pageConfig, cid)), itemId, keyField);
    if (hit) return hit;
  }
  return undefined;
}

export async function generateMetadata({ params }: Props) {
  // Same gate as the page, for the same reason: a gate-off build must not make
  // a `siteDetails` read that `force-dynamic` used to skip.
  await enforceDynamicUnlessIsr();
  const { slug, itemId } = await params;
  const siteData = await getSiteData();
  // RW4-7: on a degraded read the page list is empty because nothing was
  // read, so the branches below would title a 500 "Not Found". The render
  // refuses (assertUpstreamHealthy); metadata makes no claim at all, the
  // pattern rootMetadata.ts set for the same state.
  if (isDegradedSiteData(siteData)) return {};
  const siteName = siteData?.businessInfo?.name || siteData?.name || "";
  const origin = resolveSitePublicBase(siteData, { surface: 'deployed' });
  const routeCanonicalMetadata = buildRouteCanonicalMetadata(siteData, `/${slug}/${itemId}`);

  // CP-11: metadata for nested sub-pages resolved via the joined slug.
  const nestedPage = getPageBySlug(siteData, `${slug}/${itemId}`);
  if (nestedPage) {
    // Off nested page: the render 404s it, and metadata resolves separately,
    // so without this the 404 would still be titled as the retired page.
    if (isPageTurnedOff(nestedPage) || isSeedOnlySlug(await getSeedOnlyPaths(), nestedPage.slug)) {
      return { title: `Not Found | ${siteName}` };
    }
    const seo = nestedPage.seo;
    const derived = nestedPage.labels?.title || nestedPage.name;
    const title = seo?.metaTitle || `${derived} | ${siteName}`;
    const description =
      // W25f-1: a kit seed instruction is no description (lib/seo/seedCopy.ts).
      seedFreeMeta(seo?.metaDescription) || seedFreeMeta(nestedPage.labels?.subtitle) || `${derived} | ${siteName}`;
    // OG route is a single dynamic segment; use the first URL segment so it
    // always resolves (nested pages fall back to the site card).
    const ogImageUrl = buildOgImageUrl(origin, slug);
    return {
      title,
      description,
      ...routeCanonicalMetadata,
      openGraph: {
        title,
        description,
        url: `${origin}/${slug}/${itemId}`,
        type: "website",
        siteName,
        images: [ogImageUrl],
      },
      twitter: {
        card: "summary_large_image",
        title,
        description,
        images: [ogImageUrl],
      },
    };
  }

  const pageConfig = getPageBySlug(siteData, slug);

  if (!pageConfig) {
    return { title: `Not Found | ${siteName}` };
  }

  // Parent page off: every item URL under it 404s in the render above, so the
  // metadata says the same thing rather than describing an item on a page that
  // is no longer live.
  if (isPageTurnedOff(pageConfig)) {
    return { title: `Not Found | ${siteName}` };
  }

  // Detail items inherit the parent page's Studio SEO text + OG image. The OG
  // image points at the stable `/og/[slug]` route (which proxies the page's
  // uploaded image, else a branded card) rather than the item's own media URL:
  // item media is a CloudFront-signed URL that 403s after the 300s signature TTL
  // (the pre-existing bug this replaces). The OG route re-signs on every request,
  // so its URL never expires in crawler caches.
  const seo = pageConfig.seo;
  const ogImageUrl = buildOgImageUrl(origin, slug);
  const itemUrl = `${origin}/${slug}/${itemId}`;

  if (pageConfig.format === "shows") {
    const collectionId = getPageCollectionId(siteData, pageConfig.name, process.env.SHOWS_ID || "");
    // Discovery batch 3.10 item 13: resolved exactly as the render resolves it,
    // so the canonical names the readable address.
    const resolvedShow = resolveReadableSegment(await getShows(collectionId), itemId);
    const show = resolvedShow?.item;
    if (!show) {
      return { title: `Not found | ${siteName}` };
    }
    const showUrl = `${origin}/${slug}/${resolvedShow.segment}`;
    const cleanDesc = seedFreeText(show.description, 160);
    const title = seo?.metaTitle || `${show.title} | ${siteName}`;
    const description = seedFreeMeta(seo?.metaDescription) || cleanDesc || `${show.title} | ${siteName}`;
    // Discovery batch 3.10 item 14: the show's OWN card (its poster, re-signed
    // per request by /og/<slug>/<itemId>), as products and collection items
    // already have, instead of the section's card shared by every show.
    const showCardUrl = buildOgItemImageUrl(origin, slug, show.id);
    return {
      title,
      description,
      ...buildRouteCanonicalMetadata(siteData, `/${slug}/${resolvedShow.segment}`),
      openGraph: {
        title,
        description,
        url: showUrl,
        type: "article",
        siteName,
        images: [showCardUrl],
      },
      twitter: {
        card: "summary_large_image",
        title,
        description,
        images: [showCardUrl],
      },
    };
  }

  if (pageConfig.format === "team") {
    const collectionId = getPageCollectionId(siteData, pageConfig.name, process.env.TEAMMEMBERS_ID || "");
    // Discovery batch 3.10 item 13, as for shows above.
    const resolvedMember = resolveReadableSegment(await getTeamMembers(collectionId), itemId);
    const member = resolvedMember?.item;
    const memberPath = `/${slug}/${resolvedMember?.segment ?? itemId}`;
    const name = member?.name;
    // RT5-166: the member's own name wins over the roster's SEO title (itemPageTitle).
    const title = itemPageTitle(pageConfig, member, siteName);
    const description =
      seedFreeMeta(seo?.metaDescription) ||
      (name ? `Learn more about ${name} at ${siteName}.` : `Team member at ${siteName}.`);
    return {
      title,
      description,
      ...buildRouteCanonicalMetadata(siteData, memberPath),
      openGraph: {
        title,
        description,
        url: `${origin}${memberPath}`,
        type: "article",
        siteName,
        images: [ogImageUrl],
      },
      twitter: {
        card: "summary_large_image",
        title,
        description,
        images: [ogImageUrl],
      },
    };
  }

  // Storefront Phase 0.3 (D4): a products page describes the product it shows,
  // provider or collection sourced, resolved in the page's own order. The
  // shop's `seo.metaTitle` is authored for the shop and is not applied to its
  // items, or every product would keep one title, which is the defect.
  // Gated exactly like the render arm (`readsProviderProduct`), never on the
  // format: a `catalog` shop with a Stripe grid renders products too (W25-10ca).
  const metaPaymentsProvider = collectBindingTargets(pageConfig).integrationTypes.find((t) => isPaymentsProvider(t));
  if (readsProviderProduct(pageConfig, metaPaymentsProvider)) {
    const summary = await resolveStorefrontItemSummary(siteData, pageConfig, itemId);
    if (summary) {
      const patternData = { item: summary.raw, context: null, siteName };
      const { title, description } = productItemMetaText({
        itemTitle: summary.title,
        itemDescription: summary.description,
        siteName,
        patternTitle: resolvePattern(pageConfig.detailPage?.seo?.titlePattern, patternData),
        patternDescription: resolvePattern(pageConfig.detailPage?.seo?.descriptionPattern, patternData),
        pageSubtitle: pageConfig.labels?.subtitle,
        pageName: pageConfig.name,
      });
      const productCardUrl = buildOgItemImageUrl(origin, slug, itemId);
      return {
        title,
        description,
        ...routeCanonicalMetadata,
        openGraph: { title, description, url: itemUrl, type: "article", siteName, images: [productCardUrl] },
        twitter: { card: "summary_large_image", title, description, images: [productCardUrl] },
      };
    }
  }

  // Two-axis detail-route design, Phase 3 (§7.2/§7.3, T3) — per-item/per-cell
  // title/description patterns + canonical tag. Fetches the item ONLY when
  // the page actually configures the detail route beyond defaults (absent
  // ⇒ zero extra fetches, the exact pre-existing "no per-item fetch" default
  // below runs unchanged — this ALSO fixes the pre-existing single-axis
  // defect where every item under a page shared one title, §2.3).
  const detailPage = pageConfig.detailPage;
  const seoPatterns = detailPage?.seo;
  const isRecipe = pageConfig.format === RECIPES_FORMAT;
  const hasDetailRouteConfig = !!(
    detailPage?.itemCollectionId ||
    detailPage?.itemKeyField ||
    detailPage?.scope ||
    detailPage?.context ||
    seoPatterns
  );

  // Fetch the item whenever this page's detail route actually resolves one out
  // of a CMS collection — `servesCollectionDetail` is the exact predicate the
  // RENDER path (the collection arm above) already uses to decide that, so
  // this is metadata asking the same question the page body answers. Widens,
  // never narrows, the previous `hasDetailRouteConfig || isRecipe` gate: both
  // of those stay as a safety net for a page this predicate doesn't claim
  // (e.g. `detailPage.scope`/`context` authored with no `itemCollectionId`).
  //
  // This widening is a real fix for 14 OTHER pages (Help's collection-list
  // articles, the bakery/catalog shops, the what's-on pages), none of which
  // author a `detailPage` at all, so `hasDetailRouteConfig` and `isRecipe`
  // were both false for every one of them and metadata never fetched the
  // item — the generic page-level `<title>`/description every such post
  // rendered, while the SAME item's JSON-LD two sections below (the render
  // path, which calls `lookupDetailItem` unconditionally for this format)
  // carried the real title and excerpt.
  //
  // It is NOT what fixed vivreal.io's `/blog`: that page already authors a
  // `detailPage.itemCollectionId`/`itemKeyField`/`seo.titlePattern`, so
  // `hasDetailRouteConfig` was already true and the item was already being
  // fetched here. The blog's bug was precedence inside `detailItemMetaText`
  // (the page's own `seo.metaTitle` outranked the item/pattern) — see that
  // file's docblock. Widening this gate does nothing for vivreal.io; it
  // fixes the 14 other pages.
  if (servesCollectionDetail(pageConfig) || hasDetailRouteConfig || isRecipe) {
    const lookup = await lookupDetailItem(siteData, pageConfig, itemId);
    if (lookup) {
      const item = lookup.item;
      if (item) {
        const contextRaw = await resolveDetailContext(detailPage?.context);
        const effectiveItem = applyContextOverrides(item, contextRaw, detailPage?.context?.overrides);

        const patternData = {
          item: effectiveItem.raw ?? {},
          context: contextRaw ?? null,
          siteName,
        };
        const patternTitle = resolvePattern(seoPatterns?.titlePattern, patternData);
        const patternDescription = resolvePattern(seoPatterns?.descriptionPattern, patternData);

        const itemTitle =
          typeof effectiveItem.title === "string" && effectiveItem.title.trim()
            ? effectiveItem.title.trim()
            : undefined;
        // Walk 4 C15. `summary` is declared `longText`, the rich-text widget,
        // so it legitimately holds HTML, and `readRecipeFields`'s `toText` is
        // trim-only. Sliced raw, the FIRST 160 characters of a recipe intro are
        // typically `<p>` and the opening words, which is what a pasted link
        // previewed with. `plainMeta` strips the tags and decodes the entities;
        // see its header for why the decode is not optional. RT5-176: the seed
        // check runs on the whole summary before the cut (`recipeSummaryMeta`).
        const recipeSummary = isRecipe
          ? recipeSummaryMeta(readRecipeFields(effectiveItem.raw as Record<string, unknown> | undefined).summary)
          : undefined;

        // The title/description/card-title resolution, ITEM DATA WINS, a
        // page-level value is a fallback for when the item has none, never an
        // override of one it does. See `detailItemMetaText`'s doc comment for
        // the defect this ordering fixes and why it is item-first.
        const { title, description, cardTitle } = detailItemMetaText({
          itemTitle,
          itemDescription: effectiveItem.description,
          recipeSummary,
          siteName,
          patternTitle,
          patternDescription,
          pageMetaTitle: seo?.metaTitle,
          pageMetaDescription: seo?.metaDescription,
          pageSubtitle: pageConfig.labels?.subtitle,
          pageName: pageConfig.name,
        });

        // The card is the item's own for every format, not recipes only:
        // `/og/<slug>/<itemId>` (`route.tsx`'s own doc comment) already proxies
        // the item's photo when it has one and falls back to a branded card
        // naming the item when it doesn't, so there is no per-format branch
        // left to keep here.
        const cardImageUrl = buildOgItemImageUrl(origin, slug, itemId);

        // §15.2 — 'self' is the default the moment `scope` is authored (cells
        // are distinct by construction); otherwise absent ⇒ no canonical tag,
        // matching every other page on the fleet today.
        const canonicalFrom = seoPatterns?.canonicalFrom ?? (detailPage?.scope ? "self" : undefined);
        const canonical = resolveDetailCanonical({
          origin,
          pageConfigs: siteData.pageConfigs ?? [],
          currentPage: pageConfig,
          currentUrl: itemUrl,
          item: effectiveItem,
          canonicalFrom,
        });

        return {
          title,
          description,
          ...buildRouteCanonicalMetadata(siteData, `/${slug}/${itemId}`, canonical),
          openGraph: {
            title: cardTitle,
            description,
            url: itemUrl,
            type: "article",
            siteName,
            images: [cardImageUrl],
          },
          twitter: {
            card: "summary_large_image",
            title: cardTitle,
            description,
            images: [cardImageUrl],
          },
        };
      }
      // Item not found under this config (a doorway miss or a genuine 404) —
      // fall through to the default below rather than special-casing "not
      // found" text here; the page component is the source of truth for 404.
    }
  }

  // RT5-166: a menu item is titled by its own name, not the menu's ("Menu |
  // The Old Mill Bakehouse" on "Brown Sugar Oat Cookie"). Same item-first order
  // as the collection arm above (`detailItemMetaText`). The card image stays the
  // page's, exactly as before.
  if (pageConfig.format === "menu") {
    const menuItem = await findMenuItemForMeta(pageConfig, itemId);
    const menuItemTitle = menuItemOwnTitle(menuItem);
    if (menuItem && menuItemTitle) {
      const title = itemPageTitle(pageConfig, menuItem, siteName);
      const { description, cardTitle } = detailItemMetaText({
        itemTitle: menuItemTitle,
        itemDescription: menuItem.description,
        siteName,
        patternTitle: undefined,
        patternDescription: undefined,
        pageMetaTitle: seo?.metaTitle,
        pageMetaDescription: seo?.metaDescription,
        pageSubtitle: pageConfig.labels?.subtitle,
        pageName: pageConfig.name,
      });
      return {
        title,
        description,
        ...routeCanonicalMetadata,
        openGraph: { title: cardTitle, description, url: itemUrl, type: "article", siteName, images: [ogImageUrl] },
        twitter: { card: "summary_large_image", title: cardTitle, description, images: [ogImageUrl] },
      };
    }
  }

  // Products + any other item detail. Kept lightweight (no per-item fetch): the
  // section name is the sensible default title. `seo` still overrides.
  const title = itemPageTitle(pageConfig, undefined, siteName);
  const description =
    // W25f-1: a kit seed instruction is no description (lib/seo/seedCopy.ts).
    seedFreeMeta(seo?.metaDescription) || seedFreeMeta(pageConfig.labels?.subtitle) || `${pageConfig.name} | ${siteName}`;
  return {
    title,
    description,
    ...routeCanonicalMetadata,
    openGraph: {
      title,
      description,
      url: itemUrl,
      type: "article",
      siteName,
      images: [ogImageUrl],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [ogImageUrl],
    },
  };
}
