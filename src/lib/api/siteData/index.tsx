import 'server-only';
import type { MetadataRoute } from 'next';
import type {
  HomeSection,
  PageCollectionBinding,
  PageConfig,
  PageIntegrationBinding,
  SiteData,
} from '@/types/SiteData';
import * as Sentry from '@sentry/nextjs';
import { cache } from 'react';
import { ApiError, clientFetchCached, floorAnswerFor, SITE_CACHE_TTL_SECONDS } from '@/lib/api/client';
import { siteDetailsPath } from '@/lib/api/readPaths';
import { readShellThroughFence } from './siteVersionFence';
import { hasSiteDetailsValues, resolveSiteDetailsRaw } from '@/lib/api/floor/resolve';
import { isFloorValue, markFloorValue } from '@/lib/api/floor/floorValue';
import { createCaptureThrottle } from '@/lib/api/captureThrottle';
import {
  ORIGIN_REFUSAL_MESSAGE,
  SITE_DETAILS_FALLBACK_MESSAGE,
  buildOriginRefusalCapture,
  buildSiteDetailsFallbackCapture,
} from '@/lib/api/errorCapture';
import { isRefusedOrigin, resolveSiteOriginResult } from '@/lib/og/ogImage';
import { pageDetailCollectionId } from '@/lib/detail/detailCollection';
import { bailOutOfCachingDegradedRender } from '@/lib/renderGate';
import { readRichTextImageUrls } from '@/lib/api/richTextImageUrls';
import { isDemoSite } from '@/lib/seo/demoSafety';
import { isPageTurnedOff } from '@/lib/pages/pageEnabled';
import { buildSiteMapForSite } from '@/lib/seo/siteMapPolicy';
import { toOriginSource } from './originSource';
import { withoutHiddenFacts } from './hiddenFacts';
import { resolveSiteChrome } from './chrome';
import { applyScheduleFeedUrl } from './scheduleFeed';
import { readShowLowStock } from './showLowStock';
import { readSiteOrdersPause } from './ordersPause';
import { readBooking } from './booking';
import { readAvailability } from './availability';
import { readCommerce } from './commerce';
import { readIndexNowKey } from '@/lib/indexnow/keyFile';
import { FALLBACK_SITE_DATA } from './fallback';
import { refuseDegradedClaim } from './degraded';
import { getAllCollectionItems } from '@/lib/api/collections';
import { collectionFloor } from '@/lib/api/floor/storefrontCollections';
import { storefrontCollectionsOf } from '@/lib/api/floor/storefrontRead';
import { getAllProductsRead } from '@/lib/api/products';
import { getShowsRead } from '@/lib/api/shows';
import { getTeamMembersRead } from '@/lib/api/team';
import { collectBindingTargets } from '@/lib/api/composition/bindings';
import { isPaymentsProvider } from '@/lib/payments';
import { sitemapDetailSource, type CollectionSource } from '@/lib/seo/sitemapDetailSources';
import { restrictToLinked } from '@/lib/detail/linkedItems';
import { detailFieldMap, enterDetailItems } from '@/lib/detail/detailItems';
import type { SitemapItem } from '@/lib/seo/sitemap';
import { logSitemapBuilt } from '@/lib/seo/sitemapSignals';
import { readableSegments } from '@/lib/detail/readableSegment';
import { applyScope, collectRichTextImageKeys, itemSegment, readOrdersPause, stableRichTextImageUrl } from '@hillbombcreations/site-renderer';
import { firstRichTextImageUrl } from '@/lib/media/richTextImage';
import { currentSiteId } from '@/lib/site/currentSite';


// Site chrome (theme, nav, footer, page configs) changes rarely, but the
// siteDetails read is hit on EVERY page render of EVERY site. Cache it so
// crawler/traffic bursts are served from the Next.js Data Cache instead of
// re-hitting VR_Client_API (and Mongo) per render. TTL is env-gated via
// SITE_CACHE_TTL_SECONDS (default 60 — well under VR_Client_API's 300s signed
// media-URL TTL; raising it to 86400 requires first raising that signed-URL
// TTL, per the enable runbook). Preview requests bypass the cache entirely.
const SITE_DETAILS_REVALIDATE_SECONDS = SITE_CACHE_TTL_SECONDS;

// Cache tag for site-chrome reads. Release E: a Studio save bumps the site
// version, which every content read carries as `v=`, so a chrome edit is
// reflected on the next render without waiting for the time backstop.
// T1: built per read for the current site (one server serves many).
function siteChromeTag(siteId: string): string[] | undefined {
  return siteId ? [`site:${siteId}`] : undefined;
}

interface SiteDetailsResponse {
  siteDetails: {
    schema: object;
    values: SiteData;
  };
  name: string;
  domainName: string;
  domainInformation?: { live_url?: string };
  businessInfo?: SiteData['businessInfo'];
  aboutSection?: SiteData['aboutSection'];
  socialLinks?: SiteData['socialLinks'];
  pages?: PageConfig[];
  homeSections?: HomeSection[];
  // Carries templateType used to gate template-specific UI (e.g., restaurant
  // FloatingCta in app/layout.tsx). Added to VR_Client_API getSiteDetails
  // service 2026-04-18.
  siteInfo?: SiteData['siteInfo'];
  // Q3b — Studio-authored navbar/footer chrome. Returned by VR_Client_API
  // getSiteDetails (null/absent ⇒ chrome auto-derives).
  navigation?: SiteData['navigation'];
  footer?: SiteData['footer'];
  // CC9 — Studio-authored email-capture popup config. Returned by VR_Client_API
  // getSiteDetails (null/absent ⇒ legacy popup behavior).
  emailPopup?: SiteData['emailPopup'];
  // Site-level announcement/promo strip (null/absent ⇒ no strip).
  announcement?: SiteData['announcement'];
  // Utility strip — slim persistent info bar in the fixed header (identity
  // kits §5.3; null/absent ⇒ no strip).
  utilityStrip?: SiteData['utilityStrip'];
  // Fulfillment strip — the Ansel-kit viewport-bottom channel pill (bakery
  // template #3; null/absent ⇒ no strip).
  fulfillmentStrip?: SiteData['fulfillmentStrip'];
  utilityDock?: SiteData['utilityDock'];
  edgeDock?: SiteData['edgeDock'];
  // The four chrome fields that had NO top-level declaration here and no
  // mapping below, so they could only ever arrive through the
  // `...siteDetails.values` spread — i.e. always from the stale mirror, even
  // once the owner had edited them. VR_Client_API now emits all four from
  // their top-level home alongside the rest of the family.
  footerNewsletter?: SiteData['footerNewsletter'];
  floatingCta?: SiteData['floatingCta'];
  favicon?: SiteData['favicon'];
  motionPreset?: SiteData['motionPreset'];
  // Phase 0 (two-axis-detail-route-design.md §5.1) — the WS3 301 redirect
  // map. Not currently forwarded top-level by VR_Client_API's getSiteDetails
  // (unlike navigation/footer/emailPopup); the migrator persists it only
  // inside `siteDetails.values`, so this optional top-level field exists
  // solely for forward-compat with the announcement/utilityStrip precedent
  // below (raw.X ?? values.X) should a future portal-authored surface add it.
  redirects?: SiteData['redirects'];
  tier?: string;
  paymentsProvider?: 'stripe' | 'square' | null;
  /** CART-TAX-FLAG (VR_Client_API #147): `true` only for a shop whose checkout adds tax, else absent. */
  salesTax?: boolean;
  /** F-C19 (VR_Client_API v5): which product lists are paused or moving. */
  commerce?: SiteData['commerce'];
  /** R5 (VR_Client_API v5): when the site document last changed. */
  updatedAt?: string | null;
  /** N-C6: the claimed subscribers list for a site that links none. */
  subscribersCollectionId?: string | null;
  /** Discovery batch 2.1 (VR_Client_API C1): the IndexNow key, live sites only. */
  indexNowKey?: unknown;
  /** Owner ideas F4 (VR_Client_API CL3): the public booking subset, top level only. */
  booking?: unknown;
  /** Release E, TPL-F52: the new-client status, top level, as stored (CL-F52); read by `readAvailability`. */
  availability?: unknown;
  /**
   * H177 - the shell's inline rich-text image map, key to signed media URL.
   * Present on every read from VR_Client_API v2.10.16 onward and always an
   * object, so it needs no presence check. Optional HERE only because this
   * interface also describes the shape an older cached payload could have had.
   */
  richTextImageUrls?: Record<string, string>;
}

/**
 * TEMPLATES-5 R1 (vivreal-hq triage-sentry-clickup-2026-10-22.md): the
 * fallback capture below ran once per `getSiteData` call, about nine per
 * request, and `readWithFailureMemo` (client.ts) answered the fallback for 5 s
 * after one failed read (since D7, only after repeated failures), so one
 * transient failure under a scanner burst sent 90 events. Same per-window gate as the fetch failure (V7.319),
 * module scope for the same reason as FETCH_FAILURE_CAPTURES.
 */
const SITE_DETAILS_FALLBACK_CAPTURES = createCaptureThrottle();

/**
 * One marker per request (React `cache` is request scoped in a server render),
 * so the gate counts degraded requests, not calls. Outside a render `cache`
 * does not memoise, each call gets a fresh set and the window alone gates.
 */
const fallbackCapturesThisRequest = cache((): Set<string> => new Set());

/** `{ indexNowKey }` for a well-formed key, else nothing at all. */
function indexNowKeyField(value: unknown): Pick<SiteData, 'indexNowKey'> {
  const key = readIndexNowKey(value);
  return key ? { indexNowKey: key } : {};
}

/**
 * The site shell for this render: the live siteDetails read, else the
 * build-time floor, else nothing (vivreal-hq
 * docs/bugs/site-first-read-fallback/plan.md, Change 4).
 *
 * The seam (`clientFetchCached`) already answers a FAILED read from the floor,
 * so `live` may itself be a floor answer. What only this layer can see is the
 * read that "succeeded" with no `siteDetails.values` (three of four TEMPLATES-5
 * events had no failed fetch at all, research 2.3); that one is answered from
 * the floor here, as `values_missing`. A `null` is not looked up again: the
 * seam already asked and found nothing.
 *
 * `fromFloor` is true whenever the shell came from the floor by either route,
 * or the fence served a shell that may be older than the stored site (RW-4,
 * I7), and the caller marks what it builds so a route about to 404 can refuse
 * instead (`refuseNegativeClaimFromFloor`).
 */
async function readSiteDetails(): Promise<{ raw: SiteDetailsResponse | null; fromFloor: boolean }> {
  // T1: the current site, from the one site context.
  const siteId = await currentSiteId();
  const path = siteDetailsPath(siteId);
  // F41 and RW-4: every shell reader resolves through the site version fence
  // (vivreal-hq design-t2-fence-state.md, ./siteVersionFence and
  // `createSiteVersionFence`). This is the ONE `clientFetchCached` call for the
  // shell (I6): the fence picks the key (`path`, or `path&v=<a stored
  // version>`), the deadline (`signal`) and whether the read is fresh. The
  // floor keeps answering by `path`, the key the build wrote. A `stale` answer
  // may be older than the stored site, so it is marked like the floor: every
  // negative claim built from it refuses (I7).
  const read = (readPath: string, signal: AbortSignal, opts: { fresh?: boolean; uncached?: boolean; onUpstreamError?: (err: unknown) => void } = {}) =>
    clientFetchCached<SiteDetailsResponse | null>(
      readPath,
      null,
      SITE_DETAILS_REVALIDATE_SECONDS,
      { signal },
      siteChromeTag(siteId),
      // RW-w1-5: a cached copy whose refresh failed is no live answer (client.ts `watchRefresh`).
      { floorPath: path, watchRefresh: true, ...opts }
    );
  // R1: only a 4xx refusal (a Client without #137 refuses `v`) is a refusal.
  const isRefusal = (err: unknown) => err instanceof ApiError && err.status >= 400 && err.status < 500;
  const { value: live, stale } = await readShellThroughFence<SiteDetailsResponse | null>(
    {
      // D-77: a refused versioned read is reported, so the fence answers from the plain read.
      cached: (readPath, signal, onRefused) =>
        read(readPath, signal, onRefused ? { onUpstreamError: (err) => { if (isRefusal(err)) onRefused(); } } : {}),
      fresh: async (signal) => {
        let refused = false;
        const value = await read(path, signal, {
          fresh: true,
          onUpstreamError: (err) => {
            refused = isRefusal(err);
          },
        });
        return { value, refused };
      },
      plain: (signal) => read(path, signal, { uncached: true }),
      floor: async () => (await floorAnswerFor<SiteDetailsResponse>(path, 'own_read')) ?? null,
    },
    path,
    (value) => value !== null && value !== undefined && !isFloorValue(value)
  );
  const floor =
    live !== null && live !== undefined && !hasSiteDetailsValues(live)
      ? await floorAnswerFor<SiteDetailsResponse>(path, 'values_missing')
      : undefined;
  const { raw, source } = resolveSiteDetailsRaw(live, floor);
  return { raw, fromFloor: source === 'floor' || (source === 'live' && isFloorValue(live)) || stale };
}

/**
 * Discovery batch 3.10 item 17: ONE site-data object per request.
 *
 * React's server serializer writes a plain object once and refers back to it
 * when the same object is passed again, but only when it is the SAME object.
 * This read built a fresh object on every call, and the root layout, the page,
 * the navbar and the footer each call it, so every client component that takes
 * `siteData` carried its own full copy: four copies of about 200 KB on the
 * vivreal.io home page, 800 KB of its 970 KB inline payload (measured
 * 2026-10-23). React `cache` makes every call in one render return the same
 * object, so it is written once.
 *
 * Safe because nothing mutates the returned object (checked when this was
 * added; the one write, `applyScheduleFeedUrl`, happens below on the copy
 * being built). Outside a server render (a route handler) `cache` simply
 * calls through, exactly as before.
 */
export const getSiteData = cache(async (): Promise<SiteData> => {
  const { raw, fromFloor } = await readSiteDetails();

  if (!raw?.siteDetails?.values) {
    // Reached only when neither the live read NOR the build-time floor has a
    // site shell: the snapshot file is missing (a delivery defect, logged as
    // `site.snapshot.missing`), or this key is not in it. Everything below is
    // the pre-floor behaviour for that case, unchanged.
    //
    // TRAIN-1.54.0 gap 2a. Taking this branch means the visitor is being served
    // a black-and-white page with no nav, no content and no logo - the exact
    // render the 2026-08-20 screenshot run photographed, which nobody was paged
    // for because this line was silent. It is a DISTINCT signal from the fetch
    // failure captured in client.ts: that one says "an upstream read failed",
    // this one says "a customer's site is live and empty", which is the
    // condition worth an alert rule.
    //
    // captureMessage rather than captureException because there is no error
    // object left here by design - clientFetchCached already swallowed it and
    // handed back the `null` fallback (see the capture at that swallow for the
    // ApiError and its status). Matches VR_Client_Auth's `unmapped_tier`
    // precedent for the same shape of condition.
    const gate = SITE_DETAILS_FALLBACK_CAPTURES.take(undefined, fallbackCapturesThisRequest());
    if (gate.capture) {
      Sentry.captureMessage(
        SITE_DETAILS_FALLBACK_MESSAGE,
        buildSiteDetailsFallbackCapture({ siteId: await currentSiteId(), suppressed: gate.suppressed })
      );
    }
    // ISR migration Phase 4, blocker 1. Take THIS render off both caches before
    // handing back the placeholder. Without it the degraded page is emitted with
    // `s-maxage=300` (plus `stale-while-revalidate` whenever `expireTime` in
    // next.config.ts exceeds the route `revalidate`; never since 2026-10-21)
    // and pinned at the CloudFront edge, which no `revalidateTag` can reach (Spike B): on
    // 2026-08-31 a 5m41s upstream outage produced 9m46s of a broken customer
    // home page.
    //
    // It belongs HERE, at the one place the degraded value is produced, so every
    // route that reads it is covered without seven separate edits. It must NOT
    // move to `!homePageConfig` in page.tsx: a site with no Studio home config
    // takes that branch with perfectly healthy data and belongs in the cache.
    //
    // What Next actually does with this is not the obvious thing — see
    // `optOutOfCachingDegradedRender` in `src/lib/renderMode.ts`.
    await bailOutOfCachingDegradedRender();
    return FALLBACK_SITE_DATA;
  }

  const allPages = raw.pages ?? [];
  const homePageConfig = allPages.find(
    (p) => p.format === "home" || p.slug === "home"
  );

  const pageConfigs = allPages.filter(
    (p) => p.format !== "home" && p.slug !== "home"
  );

  // The origin-deciding fields come from ONE shared constructor that
  // getSiteMap() also calls, so a canonical, a sitemap and a schedule feed can
  // never resolve different hosts. See ./originSource.ts.
  const originSource = toOriginSource(raw);

  // review-templates-106.md C5 — the origin refusal used to be SILENT. The
  // resolver returns '' with no log and no breadcrumb, and the four durable
  // surfaces (canonical, robots.txt `Sitemap:`, sitemap `<loc>`, the schedule
  // feed) then emit nothing at all. That is the same silent-absence class as
  // the empty-sitemap defect those surfaces were just fixed for, and an
  // operator who saw it would reasonably conclude the fix had not deployed.
  //
  // The report happens HERE and not in the resolver because
  // `src/lib/og/siteOrigin.ts` must stay loadable by `node
  // --experimental-strip-types --test` — a Sentry import would cost it its
  // whole behavioural suite, which is the only thing pinning the demo gates
  // (B2). The resolver hands back the reason as data; this module already
  // imports Sentry and is the ONE place `originSource` is built, so a single
  // capture covers every surface that resolves from it.
  //
  // `isRefusedOrigin`, not `origin === ''`: a site that simply has no domain
  // yet (and the local/preview build) is not misconfigured, and paging on it
  // would bury the real signal.
  const durableOrigin = resolveSiteOriginResult(originSource, { surface: 'durable' });
  if (isRefusedOrigin(durableOrigin)) {
    Sentry.captureMessage(
      ORIGIN_REFUSAL_MESSAGE,
      buildOriginRefusalCapture({
        siteId: await currentSiteId(),
        surface: 'durable',
        refused: durableOrigin.refused,
      }),
    );
  }

  // Wire the renderer's Schedule "Subscribe" button. The renderer reads
  // page.labels.icalFeedUrl and rewrites https:// → webcal://, so it MUST be an
  // absolute https URL on the site's public origin (a relative URL would not
  // survive the webcal rewrite). The URL points at this site's own
  // /feeds/schedule.ics proxy route (same origin).
  //
  // C1: this read raw `domainName`, which the fleet majority does not have.
  // Those sites carry a `domainInformation.live_url` instead, so their Subscribe
  // button had nothing to bind to at all. Same defect class as the empty-sitemap
  // bug. It now resolves through the SAME chain robots, the sitemap and the
  // canonical use, and still emits nothing at all when no origin resolves.
  // See ./scheduleFeed.ts.
  applyScheduleFeedUrl(pageConfigs, originSource);

  const siteData: SiteData = {
    ...originSource,
    name: raw.name,
    // SITE-DATA-HIDDEN-FACTS: this object reaches the browser. See ./hiddenFacts.ts.
    businessInfo: withoutHiddenFacts(raw.businessInfo ?? raw.siteDetails.values.businessInfo),
    aboutSection: raw.aboutSection,
    socialLinks: raw.socialLinks ?? [],
    pageConfigs,
    homePageConfig: homePageConfig ?? null,
    homeSections: raw.homeSections,
    // Thread siteInfo through so layout can read templateType. Fall back to
    // values.siteInfo for backward-compat with older responses that may only
    // carry it inside siteDetails.values.
    siteInfo: raw.siteInfo ?? raw.siteDetails.values.siteInfo,
    // Q3b — Studio-authored navbar/footer chrome (null ⇒ renderer auto-derives).
    navigation: raw.navigation ?? null,
    footer: raw.footer ?? null,
    // Studio "Site extras" chrome — ALL ten fields, each from its top-level
    // home and nothing else. Spread AFTER `...originSource` so it overrides the
    // `siteDetails.values` mirror those fields used to arrive from.
    //
    // This replaces five hand-written `raw.X ?? values.X ?? null` dual reads
    // and four fields that had no mapping at all and so silently served the
    // stale mirror. See ./chrome.ts for why the fallback is gone rather than
    // extended to the other four: the mirror is a second source of truth that
    // goes stale on the first Studio save, and every dual read kept it alive.
    //
    // Placement is load-bearing. Move this above the `...originSource` spread
    // and the mirror wins again for all ten.
    ...resolveSiteChrome(raw),
    // Phase 0 (two-axis-detail-route-design.md §5.1) — the WS3 301 redirect
    // map. Same dual-source read as the strips above (top-level wins, values
    // is the fallback); today only the values path is ever populated (the
    // migrator's createSite.js writes it into siteDetailsVal), but the dual
    // read costs nothing and matches every other flat-persisted field's
    // contract. Absent/empty ⇒ [] — [slug]/page.tsx and [slug]/[itemId]/
    // page.tsx's resolveRedirect() no-ops on an empty array with zero extra
    // work on the hot 404 path.
    redirects:
      raw.redirects ?? (raw.siteDetails.values as SiteData).redirects ?? [],
    // W10.3 — site-wide default share image. Read from `values` ONLY (no
    // top-level fallback): unlike the strips it is a MEDIA descriptor, and
    // `values` is the only place VR_Client_API's mediaFields registry can reach
    // to sign it. A top-level copy would arrive unsigned and render nothing.
    defaultOgImage: (raw.siteDetails.values as SiteData).defaultOgImage,
    tier: raw.tier,
    paymentsProvider: raw.paymentsProvider,
    // CART-TAX-FLAG: top-level only, and only a real `true` (Client sends no
    // key for an untaxed shop). Set after the `values` spread in
    // `originSource`, so a stray `values.salesTax` never turns the line on.
    salesTax: raw.salesTax === true,
    // F-C19 and R5 (VR_Client_API v5): top-level, never in siteDetails.values.
    commerce: readCommerce(raw.commerce),
    updatedAt: raw.updatedAt ?? null,
    // N-C6: top-level only, built at read time like `commerce`.
    subscribersCollectionId: raw.subscribersCollectionId ?? null,
    // Discovery batch 2.2: top-level only, derived at read time (K1). Spread so
    // a payload without it (every site before C1, every demo) adds no key and
    // the site data stays exactly what it was.
    ...indexNowKeyField(raw.indexNowKey),
    // F2: the business wide low stock switch. Absent stays absent (contract C5),
    // so each template's own default decides. See ./showLowStock.ts.
    ...readShowLowStock(raw),
    // Release E, ORDER-PAUSE (SV-9): top level only, absent unless the business's
    // pause is in effect, cleaned by the engine's own reader. See ./ordersPause.ts.
    ...readSiteOrdersPause(raw, readOrdersPause),
    // Owner ideas F4: the public booking subset, top level only, absent unless
    // booking is on. See ./booking.ts.
    ...readBooking(raw),
    // Release E, TPL-F52: the new-client status, top level only, absent unless
    // stored. See ./availability.ts.
    ...readAvailability(raw),
    // H177 - the SHELL's inline rich-text image map. Read top-level only: unlike
    // the strips above there is no `values` copy to fall back to, because
    // VR_Client_API builds this map at read time by walking the payload it is
    // about to return. A `values`-carried copy could only ever be a stale one.
    //
    // `?? {}` so every consumer merges an object rather than guarding for
    // undefined. That also keeps the degraded path honest: FALLBACK_SITE_DATA
    // carries no map, and an empty map resolves no keys, which is the same
    // fail-closed drop the renderer already does.
    richTextImageUrls: readRichTextImageUrls(raw),
  };
  // Built from the floor: renders and caches like live data (it is not
  // degraded), but every route about to 404 from it refuses instead.
  return fromFloor ? markFloorValue(siteData) : siteData;
});

/**
 * Helper to find a page config by name and read a label with a fallback.
 */
export const getPageLabel = (
  siteData: SiteData,
  pageName: string,
  labelKey: string,
  fallback: string
): string => {
  const page = siteData.pageConfigs?.find((p) => p.name === pageName);
  return page?.labels?.[labelKey] || fallback;
};

/**
 * Helper to get a collection ID from page config, falling back to env var.
 *
 * The resolution itself lives in `src/lib/detail/detailCollection.ts` —
 * extracted, because this module imports `server-only` and Sentry, so nothing
 * written inline here can ever be tested by being CALLED (same split as
 * `src/lib/detail/detailFormats.ts` and `src/lib/seo/pageIndexing.ts`). That
 * file is also the twin of `Vivreal_Portal_Mobile`'s `detailCollectionId`, and
 * a cross-repo test calls both: the portal decides whether to offer a Copy link
 * button and this repo decides whether the link resolves, so a disagreement is
 * a 404 in front of her followers.
 *
 * Resolution order (see that file for why each clause is where it is):
 *   1. Page-template block binding (blocks-first, post-SP-3 backfill)
 *   2. Legacy page.collectionId (pre-SP-7 fallback)
 *   3. Legacy page.collections[0].collectionId (pre-SP-7 fallback)
 *   4. The first bound CONTENT block's `bindings[0]`
 *   5. Env-var fallback (Comedy Collective / EastTenn SHOWS_ID / TEAMMEMBERS_ID)
 *
 * Clause 4 is new and sits BEHIND the legacy mirrors on purpose: every page
 * that resolved to a collection before resolves to the same one now, so this
 * stays the additive superset it was. It reaches only pages that previously
 * fell through to `envFallback` — which for a `recipes` or `collection-list`
 * page is `''`, and was the whole Recipes 404.
 *
 * Un-migrated sites (no blocks) behave identically to before this change.
 * SP-7 can safely $unset collectionId + collections once all sites are backfilled.
 */
export const getPageCollectionId = (
  siteData: SiteData,
  pageName: string,
  envFallback: string
): string => {
  const page = siteData.pageConfigs?.find((p) => p.name === pageName);
  if (!page) return envFallback;
  return pageDetailCollectionId(page) || envFallback;
};

/**
 * Check if a page has a specific integration binding (by type or name).
 */
export const pageHasIntegration = (
  siteData: SiteData,
  pageName: string,
  integrationType: string
): boolean => {
  const page = siteData.pageConfigs?.find((p) => p.name === pageName);
  if (!page?.integrations?.length) return false;
  const lower = integrationType.toLowerCase();
  return page.integrations.some(
    (i) => (i.type ?? i.name ?? '').toLowerCase() === lower
  );
};

/**
 * Check if any page in the site has a specific integration binding.
 */
export const siteHasIntegration = (
  siteData: SiteData,
  integrationType: string
): boolean => {
  const lower = integrationType.toLowerCase();
  return (siteData.pageConfigs ?? []).some((page) =>
    (page.integrations ?? []).some(
      (i) => (i.type ?? i.name ?? '').toLowerCase() === lower
    )
  );
};

/**
 * Group a page's collection and integration bindings by their role.
 * Bindings without an explicit role default to 'primary'.
 */
export function getPageBindingsByRole(pageConfig: PageConfig): {
  primary: { collections: PageCollectionBinding[]; integrations: PageIntegrationBinding[] };
  secondary: { collections: PageCollectionBinding[]; integrations: PageIntegrationBinding[] };
  supplemental: { collections: PageCollectionBinding[]; integrations: PageIntegrationBinding[] };
  sidebar: { collections: PageCollectionBinding[]; integrations: PageIntegrationBinding[] };
} {
  const collections = pageConfig.collections ?? [];
  const integrations = pageConfig.integrations ?? [];

  return {
    primary: {
      collections: collections.filter((c) => (c.role ?? 'primary') === 'primary'),
      integrations: integrations.filter((i) => (i.role ?? 'primary') === 'primary'),
    },
    secondary: {
      collections: collections.filter((c) => c.role === 'secondary'),
      integrations: integrations.filter((i) => i.role === 'secondary'),
    },
    supplemental: {
      collections: collections.filter((c) => c.role === 'supplemental'),
      integrations: integrations.filter((i) => i.role === 'supplemental'),
    },
    sidebar: {
      collections: collections.filter((c) => c.role === 'sidebar'),
      integrations: integrations.filter((i) => i.role === 'sidebar'),
    },
  };
}

/** The renderer's BLOG2 helpers, as `src/lib/media/richTextImage.ts` takes them. */
const RICH_TEXT_IMAGE_TOOLS = { collect: collectRichTextImageKeys, stableUrl: stableRichTextImageUrl };

export const getSiteMap = async (): Promise<MetadataRoute.Sitemap> => {
  // Same resolution as getSiteData: live, else the build-time floor. A sitemap
  // from the floor lists the URLs the site had at its last build, a true
  // positive claim; it is never allowed to claim the site has NO URLs (below).
  const { raw, fromFloor } = await readSiteDetails();

  // No response, or a response with no `siteDetails.values`, means we cannot
  // tell a demo from a live site. getSiteData() resolves that same condition to
  // FALLBACK_SITE_DATA, which carries no origin and an explicit demo
  // lifecycleState, so both readers agree on an empty sitemap here.
  if (!raw?.siteDetails?.values) {
    // ISR migration Phase 4, blocker 1, completed. This is the SAME degraded
    // condition getSiteData() bails on twenty lines up, and it was the one
    // reader left behind when that fix was scoped to "these two only".
    //
    // Why it matters despite sitemap.xml never being edge-cached: a metadata
    // route is still PRERENDERED. In the outage build this was the single
    // route that stayed `○ 5m 1h` while blocker 1 correctly reclassified every
    // other route to `ƒ`, which means a fleet build that happens to run during
    // an Atlas episode BAKES AN EMPTY SITEMAP into the deployment and serves
    // it until the next build. Nothing expires it, because there is nothing
    // wrong with it from the cache's point of view: it is a successful render
    // of a legitimately-empty list.
    //
    // Scoped to THIS branch only, deliberately. The `isDemoSite()` return
    // below is the identical `[]` for an entirely legitimate reason, and a
    // demo site's empty sitemap is correct, cacheable, and must stay
    // prerendered. Bailing there would drag every demo build dynamic for no
    // reason. The `[]` is overloaded; the bail is not.
    await bailOutOfCachingDegradedRender();
    // ...and the bail is no longer enough on its own. Keeping the render out of
    // both caches bounds how LONG a wrong answer is served; it does not stop it
    // being served, and it does nothing at all about a crawler that reads it
    // once. An empty sitemap is a positive claim ("this site has zero URLs")
    // manufactured from a failed read, and because it is a perfectly successful
    // render of a legitimately empty list, nothing downstream can tell it apart
    // from the real thing.
    //
    // Refuse instead, so the route 5xxs and the crawler keeps the sitemap it
    // already has. This is the same decision `buildSiteMapForSite` makes for
    // the same condition; it is repeated here because this branch returns
    // BEFORE that function is ever reached.
    refuseDegradedClaim('sitemap.xml');
  }

  // The SAME object getSiteData() returns its origin fields from, so the
  // sitemap can never resolve a different host from the canonical.
  const siteData = toOriginSource(raw);

  // Perf short-circuit only. A demo emits no sitemap, so skip the detail-item
  // collection fetches below entirely. The AUTHORITATIVE demo gate lives in
  // buildSiteMapForSite (src/lib/seo/siteMapPolicy.ts) where it is pinned by a
  // test; deleting this line changes nothing but the number of upstream reads.
  //
  // Not from the floor, though: "demo, so no URLs" on build-time data is an
  // empty sitemap drawn from a read that failed, and the site may have gone
  // live since the build. Refuse, so crawlers keep the sitemap they have.
  if (isDemoSite(siteData)) {
    if (fromFloor) refuseDegradedClaim('sitemap.xml', 'the lifecycle is the floor copy (the live read failed)');
    return [];
  }

  // R4 (v5): detail items are listed BY DEFAULT for every page with a detail
  // route, read through the SAME reader that route uses (so every listed
  // address answers 200), every page of it (no 100 cap). See
  // `src/lib/seo/sitemapDetailSources.ts` for which pages and why.
  //
  // A degraded read REFUSES the whole file (#149), exactly as before: a short
  // page list is a perfectly valid-looking file that tells every crawler
  // those items are gone.
  const startedAt = Date.now();
  const detailItemsByPage: Record<string, SitemapItem[]> = {};
  const unknownItems = (): never =>
    refuseDegradedClaim(
      'sitemap.xml',
      'the detail items for at least one page are UNKNOWN (siteDetails itself is healthy)',
    );
  // Owner decision 2 (F-TPL-5): a storefront's collection is never floored.
  const storefront = storefrontCollectionsOf(raw.pages);
  await Promise.all(
    (raw.pages ?? [])
      .filter((p) => p?.slug && !isPageTurnedOff(p))
      .map(async (page) => {
        const { integrationTypes } = collectBindingTargets(page);
        const source = sitemapDetailSource(page, {
          paymentsProvider: integrationTypes.find((type) => isPaymentsProvider(type)),
          pages: raw.pages ?? [],
        });
        if (!source) return;
        const slug = (page.slug as string).replace(/^\/+/, '');
        const items: SitemapItem[] = [];
        const collectionItems = async (c: CollectionSource) => {
          const { items: stored, degraded } = await getAllCollectionItems(c.collectionId, collectionFloor(storefront, c.collectionId));
          if (degraded) unknownItems();
          // Entered as the detail route enters them (`lookupDetailItem`), so
          // scope and address read the same `_system` values it does.
          const all = enterDetailItems(stored, detailFieldMap(page, c.collectionId));
          // `applyScope` is typed with the renderer's item shape, which has no
          // `updatedAt`; it filters, never copies, so the date is read back by id.
          const changedAt = new Map(all.map((it) => [it.id, it.updatedAt]));
          // Only the items some link on the site reaches (B1, `linkedItems.ts`).
          for (const it of restrictToLinked(applyScope(all, c.scope), c.linkScopes ?? null, applyScope)) {
            items.push({
              segment: itemSegment(it, c.itemKeyField),
              lastModified: changedAt.get(it.id),
              // Plan 11.5 (T4): the post's first inline picture, at the stable
              // address `/img/<slug>/<itemId>/<file>` serves (never a signed URL).
              image: firstRichTextImageUrl(slug, it.id, it.raw, RICH_TEXT_IMAGE_TOOLS),
            });
          }
        };
        if (source.kind === 'shows') {
          const { shows, degraded } = await getShowsRead(source.collectionId, storefront);
          if (degraded) unknownItems();
          // Discovery batch 3.3: each item with its record's own last change.
          // Discovery batch 3.10 item 13: listed at its readable address, the one
          // the detail route answers on (its id address redirects there).
          const showSegments = readableSegments(shows);
          for (const show of shows) if (show.id) items.push({ segment: showSegments.get(show.id) ?? show.id, lastModified: show.updatedAt });
        } else if (source.kind === 'team') {
          const { members, degraded } = await getTeamMembersRead(source.collectionId, storefront);
          if (degraded) unknownItems();
          const memberSegments = readableSegments(members);
          for (const member of members) if (member.id) items.push({ segment: memberSegments.get(member.id) ?? member.id, lastModified: member.updatedAt });
        } else if (source.kind === 'products') {
          const { products, degraded } = await getAllProductsRead(source.provider);
          if (degraded) unknownItems();
          for (const product of products) if (product._id) items.push({ segment: product._id, lastModified: product.updatedAt });
          if (source.collection) await collectionItems(source.collection);
        } else {
          await collectionItems(source);
        }
        // One address per item even when two lists hold it (a product that is
        // both a provider product and a collection row).
        const seen = new Set<string>();
        detailItemsByPage[slug] = items.filter((it) => !seen.has(it.segment) && !!seen.add(it.segment));
      }),
  );

  // Discovery batch 3.3: no site date is handed down. A page's date is its own
  // `updatedAt` (VR_Client_API) or, for a listing, its newest item's; a page
  // with neither lists no date, never the site's (the site date changes on
  // every save of any page, so it told crawlers every page changed).
  const entries = buildSiteMapForSite(siteData, raw.pages, detailItemsByPage);
  // Never a floor-sourced EMPTY list (plan 5.5): same reasoning as the demo
  // refusal above, for a site whose build-time page list was empty.
  if (fromFloor && entries.length === 0) {
    refuseDegradedClaim('sitemap.xml', 'the page list is the floor copy (the live read failed)');
  }
  const itemCount = Object.values(detailItemsByPage).reduce((n, list) => n + list.length, 0);
  logSitemapBuilt({ siteId: await currentSiteId(), urls: entries.length, items: itemCount, ms: Date.now() - startedAt });
  return entries;

};
