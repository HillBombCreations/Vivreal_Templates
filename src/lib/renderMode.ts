/**
 * The page cache's one cadence and the degraded-render cache bail.
 *
 * Release E (hosting design 6.3): the site pages live under `/sr/[site]/[v]`
 * and are ISR by their route literal on every site, so the per-app
 * `SITE_RENDER_MODE` switch and its `connection()` gate are gone. Root routes
 * render per request by having no `revalidate` at all
 * (`src/app/rootRoutesDynamic.test.ts`), and the hosting-boundaries lint
 * refuses `revalidate` or `force-static` outside `/sr/` and `/pk/`.
 *
 * This module imports nothing from Next, so `node --test` executes the bail
 * against Next's REAL `connection` inside its REAL work stores
 * (`renderMode.test.ts`); `renderGate.ts` binds it to `next/server`.
 */

/**
 * Page cache TTL in seconds. Must equal the `revalidate` literal exported by
 * every `/sr/` page file; `renderMode.test.ts` pins that.
 *
 * CORRECTED (P0C, 2026-09-28). This comment used to say `300` was a ceiling
 * because "VR_Client_API signs media URLs with
 * `CLOUDFRONT_SIGNED_URL_TTL_SECONDS = 300`". That was wrong by 288x: the
 * deployed value is 86400, and this file's own wrong number was the stated
 * justification for the value below, which is the mistake
 * `docs/projects/marketing-and-portal-refresh/p0a-diagnosis.md` (in
 * vivreal-hq) traces as the fleet-wide broken-image defect.
 *
 * The relationship this comment used to describe no longer exists, on
 * either number. `buildMediaUrl.js` (VR_Client_API) no longer embeds a
 * signed, expiring media URL in the content this page renders at all — it
 * embeds a stable link to VR_Client_API's own `/media` route, which signs
 * fresh at REQUEST time instead of at render time. So `ISR_REVALIDATE_SECONDS`
 * is no longer bounded by any media signature TTL: there is nothing left in
 * the HTML that a signature TTL could make stale. `300` is kept as a
 * reasonable ISR revalidation cadence on its own terms, not because of a
 * media-TTL relationship that used to be miscalculated and is now removed.
 */
export const ISR_REVALIDATE_SECONDS = 300;

/**
 * Make the CURRENT render uncacheable, because the data behind it is
 * `FALLBACK_SITE_DATA` and not the customer's site.
 *
 * WHAT THIS FIXES (ISR migration Phase 4, blocker 1)
 * -------------------------------------------------
 * 2026-08-31 02:41:10 UTC, Waves of Grain. An upstream Atlas failure made
 * `getSiteData()` return `FALLBACK_SITE_DATA`, `page.tsx` took its
 * `!homePageConfig` branch, and the resulting placeholder (title `Home`,
 * `<h1>Welcome</h1>`, ZERO occurrences of the brand) was emitted as a
 * **cacheable 200** carrying `s-maxage=300, stale-while-revalidate=31535700`.
 * Next stored it in the page cache and CloudFront stored it at the edge. A
 * 5m41s upstream outage produced 9m46s of a broken customer home page, the last
 * ~5 minutes of it served from the edge AFTER the origin had recovered. Spike B
 * proved `revalidateTag` cannot purge an Amplify-managed edge, so there was
 * nothing to clear it with (`isr-migration/phase-4-result.md`).
 *
 * WHAT `connection()` ACTUALLY DOES HERE — MEASURED, AND NOT WHAT WAS ASSUMED
 * ---------------------------------------------------------------------------
 * The obvious reading, "`connection()` makes the response carry
 * `private, no-cache, no-store` instead of `s-maxage`", is WRONG for an app PAGE
 * that Next classified SSG, which is precisely the route this fix targets. What
 * really happens, traced and then measured end to end:
 *
 *   1. `throwToInterruptStaticGeneration` sets `prerenderStore.revalidate = 0`
 *      (`next/dist/server/app-render/dynamic-rendering.js:273-284`), which
 *      `applyMetadataFromPrerenderResult` turns into `cacheControl.revalidate = 0`.
 *   2. For an app page, `build/templates/app-page-runtime.js` then hits
 *      `if (isSSG && cacheControl?.revalidate === 0 && !isDev && !isRoutePPREnabled)`
 *      and THROWS `E132`, "Page changed from static to dynamic at runtime". There
 *      is no uncacheable-200 state for an SSG app page in 16.3.3; a render either
 *      produces a storable entry or it fails.
 *   3. That failure is caught by `ResponseCache.revalidate`
 *      (`server/response-cache/index.js`), which re-sets the PREVIOUS GOOD entry
 *      with `revalidate = clamp(previous, 3, 30)` and re-throws.
 *
 * So the degraded render is never stored, and the outcome splits:
 *
 *   - A previous entry exists (the normal case: the 300s window expired during
 *     the outage). The visitor is served the site's LAST GOOD HTML and the good
 *     entry is kept, retried every 30s. Measured over a 334-second outage: every
 *     request 200, brand present, correct title, zero placeholder bytes emitted.
 *     This is better than the pre-fix behaviour, not merely safer.
 *   - No previous entry (a `site.updated` purge landed just before the outage,
 *     which is what happened on 2026-08-31, or a cold deployment). HTTP 500,
 *     21 bytes, and NO `Cache-Control` header at all, so nothing is pinned. The
 *     first request after recovery renders correctly and restores
 *     `s-maxage=300`. Residual: CloudFront's default error-caching minimum TTL
 *     means the 500 can sit at a POP for ~10s. Against 9m46s, that is the trade.
 *
 *     Since release E there is no tag purge to reach this by (`/api/revalidate`
 *     is removed, G1-12): a content edit moves the site to a new version path
 *     (`/sr/[site]/[v]`), which starts with no entry, so a failed first render
 *     of a new version, with no shell in the floor store, is this same case.
 *
 *     When it was a LIST that failed, the shared site server does not send that
 *     bare 500: it renders the page once more on its per-request twin and sends
 *     that, as an uncached 503 with its notice, or whole when the list loaded
 *     this time (`scripts/origin-serve.cjs`, TPL-ISR-LIST-500). The two front
 *     doors do not run that wrapper.
 *
 *     CORRECTED 2026-10-21. This used to say the idle-socket fix's awake-time
 *     backoff (`./api/fetchWithReconnect.ts`) removed "the single most common
 *     trigger for that regeneration's data fetch failing". It did not. The
 *     most common trigger was Amplify freezing a BACKGROUND regeneration with
 *     the response that started it (vivreal-hq
 *     research-stale-nostore-2026-10-21.md: 1,825 of 1,830 failures fleet wide
 *     from 10-07 were in flight across a freeze), and no retry schedule fixes
 *     that. What removes it is foreground regeneration: `next.config.ts` sets
 *     `expireTime` to `min(ISR_REVALIDATE_SECONDS, SITE_CACHE_TTL_SECONDS)`,
 *     so a time-based regeneration runs inside the visitor's own request and
 *     completes. The one exception is the residual window after a FAILED
 *     render, when Next re-stores the old page with revalidate 3..30 against
 *     the same expire and a background regeneration can still start. A
 *     hard drop was already foreground, so this compound case (a purge, then
 *     a failed render, then a 500) is unchanged by that; it is just rarer
 *     because the failures behind it are.
 *
 * An app ROUTE (`robots.txt`, `icon`, `apple-icon`, `sitemap.xml`) has no E132
 * branch (`build/templates/app-route.js`), so it simply renders uncached.
 *
 * At BUILD time the same call reclassifies the route `ƒ` and the build exits 0,
 * so a fleet build that runs during an outage no longer bakes the placeholder
 * into a static asset. Measured.
 *
 * On a route that already renders per request (the root routes) this call
 * lands in a `request` work unit store where `connection()` resolves without
 * doing anything: inert. Measured, upstream down: the placeholder serves 200
 * with `private, no-cache, no-store`.
 *
 * WHY THE THROW IS SWALLOWED, AND WHY THAT IS NOT A SILENT CATCH
 * -------------------------------------------------------------
 * `throwToInterruptStaticGeneration` sets `prerenderStore.revalidate = 0` and
 * `store.dynamicUsageDescription` BEFORE it throws
 * (`next/dist/server/app-render/dynamic-rendering.js:273-284`), so the mark that
 * drives every outcome above survives the catch.
 *
 * Swallowing is what we WANT here, for two reasons:
 *
 *  1. The mark is what matters, not the throw. Everything above keys off
 *     `prerenderStore.revalidate === 0`, which is already set. Re-throwing adds
 *     nothing and only changes WHICH error surfaces. This is the same property
 *     `readBotVerdict()` relies on in `src/lib/api/client.ts`, measured in
 *     Phase 3.
 *  2. `connection()` is illegal in some work unit stores and throws a plain
 *     `Error` there rather than a `DynamicServerError` — inside
 *     `generateStaticParams` (E1125), inside `unstable_cache` (E840), inside
 *     `"use cache"` (E841/E837). The site pages keep no build-time page list
 *     since release E, but a `getSiteData()` reached from any of those stores
 *     during an upstream outage would hit that case, and a propagating
 *     implementation would fail the render or the build in exactly the
 *     conditions this fix exists to survive. There is nothing to
 *     opt out of in those stores anyway: none of them produces a page response.
 *
 * The one store type where an unresolved promise is correct rather than wrong is
 * `prerender` (cacheComponents / PPR), where `connection()` returns a promise
 * that never settles so the prerender can stall and leave a dynamic hole. That
 * is the framework's intended behaviour and `await` is the right thing to do
 * with it. Neither `cacheComponents` nor PPR is enabled in `next.config.ts`.
 */
export async function optOutOfCachingDegradedRender(
  connection: () => Promise<void>,
): Promise<void> {
  try {
    await connection();
  } catch {
    // Deliberate, and load-bearing. See the docblock: in `prerender-legacy` the
    // uncacheable mark is already set on the work unit store by the time this
    // throw arrives, and in every other store that throws there is no page
    // response to protect. Re-throwing here would fail a fleet build during the
    // outage this exists to survive.
  }
}
