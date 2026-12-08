/**
 * Centralized VR_Client_API server-side client.
 *
 * All data fetching from VR_Client_API goes through this module.
 * Automatically unwraps the { success, data, error } response envelope.
 */
import 'server-only';
import { cookies, draftMode, headers } from 'next/headers';
import { unstable_cache } from 'next/cache';
import * as Sentry from '@sentry/nextjs';
import { BOT_VERDICT_HEADER } from '../botVerdict';
import { buildFetchFailureCapture, stripQueryString, upstreamFallbackLine } from './errorCapture';
import { ApiError, doClientFetch, isQuotaError, type ClientApiConfig } from './clientFetchCore';
import { resolvePreviewToken } from './previewToken';
import { internalTokenFor } from './internalToken';
import { currentMeterConfig, currentServerToken } from '../hosting/siteUpstream';
import { viewerHeaders } from '../hosting/viewerToken';

/** The visitor token headers for the request in hand (a route handler's write), or none outside a request. */
async function requestViewerHeaders(): Promise<Record<string, string>> {
  try {
    return viewerHeaders(await headers(), await currentMeterConfig(), Date.now());
  } catch {
    // No request scope (a build step): no visitor to vouch for.
    return {};
  }
}
import { createFailureMemo } from './failureMemo';
import { createCaptureThrottle } from './captureThrottle';
import { RECORD_DIR_ENV } from './snapshot/constants';
import { createSnapshotFloor, type SnapshotFloor } from './snapshot/floor';
import { createSnapshotRecorder } from './snapshot/recorder';
import { readCachedWithFloor } from './snapshot/seam';
import {
  hashSnapshotPath,
  readSnapshotFile,
  readSnapshotHead,
  snapshotFilePath,
  statSnapshotFile,
} from './snapshot/snapshotFile';
import { parseSiteCacheTtlSeconds } from '../siteCacheTtl';
import { siteVersionPath, versionedPath } from '../cacheInvalidation';
import { currentApiKey, currentSite, currentSiteId } from '../site/currentSite';
import { contentReadPath, dataCacheKey, siteReadKey } from './siteCacheKey';

export { ApiError, isQuotaError };

/**
 * V2: module scope on purpose. Both render passes of one request (the page and
 * the separate pass Next makes for a 500) run in this process, and a request
 * scoped cache cannot reach the second one. See ./failureMemo.ts.
 */
const FAILED_READS = createFailureMemo();

/**
 * V7.319: one Sentry capture per process per 5 minutes for each failing path
 * (keyed by the query-free path, the Issue fingerprint), shared by both swallow
 * points below, so repeats of a failing read stop costing an event per page
 * view while a different failing path still gets its own. Module scope for the
 * same reason as FAILED_READS. The log lines still print for every failure.
 */
const FETCH_FAILURE_CAPTURES = createCaptureThrottle();

const CLIENT_API_URL =
  process.env.NEXT_PUBLIC_CLIENT_API || 'https://client.vivreal.io';

/**
 * Release E (hosting design 6.3): the key is the current site's, read per call through the one site context
 * (`currentApiKey`), never a process value: one server serves many sites. Passed into every core fetch.
 */
async function clientApi(): Promise<ClientApiConfig> {
  return { baseUrl: CLIENT_API_URL, apiKey: await currentApiKey() };
}

/**
 * The shared server serves many sites from one process and has no build-time snapshot
 * (hosting design 6.3; the per-site floor store replaces it), so the floor and the recorder below hold no site and stay inert. The site a
 * Sentry tag names is the current one, read per call (`currentSiteId`); never part of a
 * fingerprint - see ./errorCapture.
 */
const NO_PROCESS_SITE = '';

/**
 * One Sentry event per process per 5 minutes for each floor signal and path,
 * the same window as the fetch failure captures. The structured log lines
 * (`site.snapshot.floor`, `.miss`, `.missing`) still print every time; this
 * only keeps a long outage answered from the floor from costing an event per
 * page view. The fingerprint carries no tenant, so one Issue spans the fleet.
 */
const FLOOR_SIGNAL_CAPTURES = createCaptureThrottle();

/**
 * The build-time site snapshot this deployment answers from when a live read
 * and the data cache both produce nothing. Module scope: loaded once per
 * instance, lazily, on the first read that needs it. See ./snapshot/floor.ts.
 */
export const SNAPSHOT_FLOOR: SnapshotFloor = createSnapshotFloor({
  siteId: NO_PROCESS_SITE,
  filePath: snapshotFilePath,
  readFile: readSnapshotFile,
  statFile: statSnapshotFile,
  readHead: readSnapshotHead,
  // Inside `next build` there is no snapshot yet (the wrapper writes it after
  // the build exits), so the floor stays out of every build-time render.
  isBuild: () => process.env.NEXT_PHASE === 'phase-production-build' || !!process.env[RECORD_DIR_ENV],
  now: Date.now,
  log: (line) => console.log(line),
  logError: (line) => console.error(line),
  hashPath: hashSnapshotPath,
  report: (signal, fields) => {
    const gate = FLOOR_SIGNAL_CAPTURES.take(`${signal}:${String(fields.path ?? '')}`);
    if (!gate.capture) return;
    const message =
      signal === 'floor'
        ? 'site.snapshot.floor: a page answered from the build-time snapshot'
        : signal === 'miss'
          ? 'site.snapshot.miss: an eligible read has no snapshot entry'
          : 'site.snapshot.missing: this deployment has no usable snapshot';
    Sentry.captureMessage(message, {
      level: signal === 'missing' ? 'error' : 'warning',
      fingerprint: [`site.snapshot.${signal}`],
      tags: { siteId: NO_PROCESS_SITE || 'unknown', snapshotSignal: signal },
      extra: { ...fields, suppressedSinceLastCapture: gate.suppressed },
    });
  },
});

/**
 * Build-only: records every successful eligible read for the snapshot. Inert
 * unless the build wrapper set the record directory. See ./snapshot/recorder.ts.
 */
export const SNAPSHOT_RECORDER = createSnapshotRecorder({ siteId: NO_PROCESS_SITE });

/**
 * The floor answer for `path` with the given reason, logged as
 * `site.snapshot.floor`, or undefined when the snapshot has none. For a caller
 * that decides on a value the seam already returned (a siteDetails read that
 * "succeeded" with no `values`, research 2.3), or (`own_read`) for a shell
 * resolution whose every read hit its deadline, so no seam answered at all
 * (RW-4, the site version fence). A read the seam answered is never asked
 * again: the seam answers those itself.
 */
export function floorAnswerFor<T>(path: string, reason: 'values_missing' | 'own_read'): T | undefined {
  const found = SNAPSHOT_FLOOR.lookup<T>(path);
  if (!found.hit) return undefined;
  SNAPSHOT_FLOOR.noteAnswer(path, { reason, elapsedMs: null });
  return found.value;
}

/**
 * Per-site cache TTL (seconds) for cached public reads (site chrome + content).
 *
 * Read once from `SITE_CACHE_TTL_SECONDS` with a SAFE default of 60.
 *
 * The 300 s signed media-URL TTL this default used to be sized against is gone
 * (P0C): page images now arrive as stable `client.vivreal.io/media` links that
 * sign fresh per request, and the only signed URLs left in a payload are
 * inline rich-text images, signed for 24 h (`VR_Client_API`
 * `richTextImageUrls.js`). The build-time floor prunes those it serves when
 * they are within 15 minutes of expiry (./snapshot/richTextExpiry.ts).
 *
 * With on-demand `revalidateTag` invalidation wired (see /api/revalidate), a
 * longer TTL is only a backstop for missed webhooks + scheduled publish-date
 * go-lives; raising it is a per-site ops step (`86400`).
 *
 * Invalid/absent/below-one values fall back to 60 — never crash a render on a
 * bad env value, never silently disable caching. The parse lives in
 * `../siteCacheTtl.ts` so `next.config.ts` clamps `expireTime` with the SAME
 * number (it cannot import this module: `server-only`, Next and Sentry).
 *
 * Resolved once at module scope so every cached read in this deployment uses
 * one consistent value (env is fixed per Lambda / Amplify instance for its
 * lifetime).
 */
export const SITE_CACHE_TTL_SECONDS = parseSiteCacheTtlSeconds(process.env.SITE_CACHE_TTL_SECONDS);

/**
 * Pull the portal preview-bypass token (if any) out of the current request
 * scope, so every server-to-server fetch can relay it as `x-vivreal-preview`
 * and VR_Client_API can skip quota tracking for portal-driven previews.
 *
 * ISR migration Phase 1: this used to call `headers()` for a middleware-injected
 * header, which forced EVERY route on EVERY site dynamic and was the single
 * blocker on prerender/ISR eligibility (isr-migration/plan.md, "Root blocker").
 * It now uses the Spike-A pattern — `draftMode()` first, `cookies()` only when
 * draft mode is on — which is prerender-safe on the public path. The decision
 * itself lives in `./previewToken.ts` so it can be tested against Next's real
 * prerender work store; see the ordering note there before touching it.
 *
 * Fails closed to `null` on any throw (e.g. called outside a request scope, as
 * a build-time prerender does): no token means the call is metered normally,
 * which is exactly the right fallback.
 */
async function readPreviewToken(): Promise<string | null> {
  try {
    return await resolvePreviewToken(draftMode, cookies);
  } catch {
    return null;
  }
}

/**
 * Whether this render is a portal preview, by the same decision every read
 * here makes. The site version fence reads a preview as before the fence and
 * learns nothing from it (RW-4, I9).
 */
export async function isPreviewRender(): Promise<boolean> {
  return (await readPreviewToken()) !== null;
}

/**
 * Read the edge-computed bot verdict middleware.ts set on this request
 * (Task 14 item 3, dashboard-insights-phase-3-capture/plan.md, D7). Callers
 * thread this onto the product read's outbound headers so VR_Client_API can
 * skip 3.2 capture for a visitor bot signal it otherwise has no way to see
 * (the storefront's read is server-to-server, so the UA VR_Client_API would
 * see there is the Amplify server's own fetch agent, not the browser's).
 *
 * Fails open to `'0'` (not-a-bot): `headers()` throws outside a request scope
 * (e.g. a build-time prerender), and an inability to prove "bot" must never
 * silently drop capture for a real visitor. Absent header (any caller that
 * isn't this middleware, or a not-yet-rebuilt deployment) resolves the same way.
 *
 * NOTE (ISR migration Phase 3): this is the LAST unconditional `headers()` read
 * in the render path, and it is now the thing that decides, PER CUSTOMER SITE,
 * whether a page can be cached. Its only caller is `getProducts()`, reached by
 * product detail and by any page whose Studio config binds a payments-provider
 * integration — including `/` on a site whose home carries a product block.
 *
 * The try/catch does NOT hide that from Next.
 * `throwToInterruptStaticGeneration` sets `prerenderStore.revalidate = 0`
 * BEFORE it throws (`next/dist/server/app-render/dynamic-rendering.js`), so
 * swallowing the `DynamicServerError` still leaves the page marked dynamic.
 * Measured: same commit, same env, only the site's content differs — a home
 * page without a product block builds `○ / 5m`, one with a product block builds
 * `ƒ /`, both exit 0.
 *
 * So owner decision 6 ("keep those routes dynamic") is enforced by Next itself
 * from each site's own data, which is the only place it CAN be enforced: route
 * segment config is per file, and "carries a product block" is per site.
 * Removing this `headers()` read (threading the verdict in as a parameter, or
 * dropping it on cached reads) is what would let those pages cache.
 */
export async function readBotVerdict(): Promise<'0' | '1'> {
  try {
    const h = await headers();
    return h.get(BOT_VERDICT_HEADER) === '1' ? '1' : '0';
  } catch {
    return '0';
  }
}

/**
 * Fetch data from VR_Client_API with auth.
 * Unwraps the { success, data, error } envelope automatically.
 */
export async function clientFetch<T>(
  path: string,
  init?: RequestInit
): Promise<T> {
  // TPL-F416-4: every Client API call carries the current site's server token. TPL-F416-1: a write
  // (a sign-up, a review) is a visitor's call, so it carries the visitor token too; a read never asks
  // for the request headers, which would turn an ISR render dynamic.
  const method = (init?.method ?? 'GET').toUpperCase();
  const viewer = method === 'GET' || method === 'HEAD' ? {} : await requestViewerHeaders();
  const withViewer = Object.keys(viewer).length ? { ...init, headers: { ...viewer, ...(init?.headers as Record<string, string> | undefined) } } : init; // RequestInit headers here are always a plain record (every caller in this repo)
  return doClientFetch<T>(await clientApi(), path, await readPreviewToken(), withViewer, await currentServerToken());
}

/**
 * F41: VR_Client_API's site version (`GET /tenant/siteVersion`, CL7), the
 * envelope's `data` or a throw. Never cached and never a preview read: it is
 * the question "has the site changed", asked by `./siteData/siteVersionFence.ts`
 * at most once per 5 s per instance, aborted by `signal` on its timeout.
 */
export async function fetchSiteVersion(siteId: string, signal: AbortSignal): Promise<unknown> {
  return doClientFetch<unknown>(await clientApi(), siteVersionPath(siteId), null, { signal }, await currentServerToken());
}

/**
 * Safe version — returns fallback on error instead of throwing.
 * Re-throws ApiError with status 402 (quota exceeded) so the page can render
 * the QuotaExceeded component.
 *
 * NOT the freeze path, despite what this comment said until the 2026-08-31
 * root cause was found. A billing freeze is a 400 carrying `code:
 * 'GroupFrozen'`, never a 402, so `isQuotaError` has never recognised one and
 * this re-throw has never fired for a frozen account. Freezes are handled
 * above the render entirely, by the middleware gate in `src/middleware.ts` and
 * `isSiteFrozen()` in `src/lib/edgeSiteMap.ts`. Anything here that needs to
 * tell a freeze apart should read `err.code`, not `err.status`.
 */
export async function clientFetchSafe<T>(
  path: string,
  fallback: T,
  init?: RequestInit
): Promise<T> {
  try {
    return await clientFetch<T>(path, init);
  } catch (err) {
    // Let 402 (quota, NOT freeze — see the doc comment) bubble up so pages can
    // show the quota page
    if (err instanceof ApiError && err.status === 402) {
      throw err;
    }
    // Capture HERE, at the swallow, not at the caller's fallback branch: this is
    // the last point where the real ApiError (with its .status and its cause)
    // still exists. One line lower it is gone and only the fallback remains,
    // which is precisely why the 2026-08-20 fallback renders reached Sentry as
    // nothing at all. 402 is already excluded - it re-throws above.
    // V7.319: the first failure of this path per window is sent; repeats are counted.
    const siteId = await currentSiteId();
    const gate = FETCH_FAILURE_CAPTURES.take(stripQueryString(path));
    if (gate.capture) {
      Sentry.captureException(
        err,
        buildFetchFailureCapture({ source: 'clientFetchSafe', path, siteId, suppressed: gate.suppressed })
      );
    }
    console.error(`[clientFetchSafe] returning fallback for ${path}:`, err);
    console.error(upstreamFallbackLine({ source: 'clientFetchSafe', path, siteId, err }));
    return fallback;
  }
}

/**
 * Cross-request cached variant for hot, rarely-changing, public reads (e.g. the
 * siteDetails / site-chrome call hit on every page render). Caches the unwrapped
 * result for `revalidateSeconds` via the Next.js Data Cache, so crawler/traffic
 * bursts are served from cache instead of re-hitting VR_Client_API (and Mongo)
 * on every render. Independent of route segment config, so it worked when every
 * content route was `force-dynamic` and it still works now that they carry
 * `revalidate = 300` — it is the DATA cache, one layer under the page cache.
 *
 * Safety:
 * - Preview requests (draft mode on, carrying a per-session token) BYPASS the
 *   cache entirely — they must always be fresh, and request APIs (cookies())
 *   can't be read inside a cache scope.
 * - 402 (quota; a freeze is a 400, see clientFetchSafe) is never cached: it
 *   re-throws so the page re-evaluates quota state on the next request.
 * - Cache key is `['vr-client-api', siteId, version, path]` (Release E (hosting design 6.3),
 *   `./siteCacheKey.ts`): one server serves many sites, so no entry is shared.
 * - Callers must keep `revalidateSeconds` UNDER VR_Client_API's 300s signed
 *   media-URL TTL so cached payloads never carry expired CDN links — UNLESS the
 *   payload is media-free (see the cache-invalidation design, signed-URL crux).
 *
 * On-demand invalidation:
 * - Pass `tags` (e.g. `['site:<id>']`, `['collection:<id>']`) to make the entry
 *   invalidatable via `revalidateTag(tag, HARD_INVALIDATION)` from the
 *   `/api/revalidate` route handler when the owning content is edited in the
 *   portal. The time `revalidateSeconds` then acts purely as a backstop for
 *   missed webhooks.
 * - Tags are additive and backward-compatible; omit for time-only caching.
 *
 * `opts.fresh` (RW-4, the site shell only, see `createSiteVersionFence` in
 * `../cacheInvalidation`): the same render read with no cache that can answer
 * from before it began. It skips the data cache, and it carries its own start
 * instant as `v`, a key no client.vivreal.io copy can predate (every query
 * string is in that edge key; the Client takes `v` as a cache key and nothing
 * else). It still goes through the memo and the floor below, on its own memo
 * key, so concurrent fresh reads share one call and never join a cached read.
 * Only ever asked for by a FULL reader, rendered per request. Its deadline
 * arrives as `init.signal`, like any read's.
 *
 * `opts.onUpstreamError` sees the error of a read that went upstream and
 * failed, before the capture: the fence tells a refusal (a 4xx) from a
 * timeout, a 5xx or a network error by it (R1).
 */
export async function clientFetchCached<T>(
  path: string,
  fallback: T,
  revalidateSeconds: number,
  init?: RequestInit,
  tags?: string[],
  opts?: { floor?: boolean; floorPath?: string; fresh?: boolean; uncached?: boolean; onUpstreamError?: (err: unknown) => void }
): Promise<T> {
  const previewToken = await readPreviewToken();
  // T1: the site and its key are read here, outside the data cache's callback, which runs with no
  // request scope of its own.
  const api = await clientApi();
  const meter = await currentMeterConfig();
  const site = await currentSite();
  const siteId = site?.siteId ?? '';
  const version = site?.version ?? '';

  // F0 (next release 2026-11, T4): a cached read that goes upstream is a page
  // render read (a build, an ISR regeneration, a revalidation), so it carries
  // the internal-meter token, minted here, per upstream call, so each call gets
  // a fresh one and nothing per-request reaches the cache key. A fresh shell
  // read (RW-4) is the same render read and mints here too, with the current
  // site's own meter key (TPL-F416-4: an uncached `clientFetch` carries the
  // site's server token as well). The preview path below never mints.
  const renderRead = async (readPath: string) =>
    doClientFetch<T>(api, readPath, null, init, await internalTokenFor(meter));
  const cached = unstable_cache(
    // Plan 7.2: a content read carries the site version, so the Client API's own cache never answers
    // a new version with an old copy (./siteCacheKey.ts contentReadPath).
    async () => renderRead(contentReadPath(path, version)),
    // T6: keyed by site and version, never by the path alone (./siteCacheKey.ts).
    dataCacheKey(siteId, version, path),
    { revalidate: revalidateSeconds, ...(tags && tags.length ? { tags } : {}) }
  );
  const fresh = () => renderRead(versionedPath(path, new Date().toISOString()));
  // D-77: `path` itself, past the data cache (the shell's plain read after a
  // Client refused `v`); it neither reads nor writes the cached entry.
  const uncached = () => renderRead(path);

  // V2: a read whose failures have REPEATED in the last 5 s answers without
  // going upstream again, so an outage costs one call per page request rather
  // than two. Failures only, and never after a single one-off failure (D7).
  // F-C13: concurrent reads of one path share the one in flight, so the
  // handler below (and its Sentry capture) runs once per failed call, not once
  // per reader. See ./failureMemo.ts.
  //
  // The render floor (vivreal-hq docs/bugs/site-first-read-fallback): when the
  // live read and the data cache both produce nothing, the answer is the
  // build-time snapshot of this exact path, and the fallback only when there is
  // none. See ./snapshot/seam.ts for the order.
  return readCachedWithFloor<T>(
    {
      memo: FAILED_READS,
      floor: SNAPSHOT_FLOOR,
      recorder: SNAPSHOT_RECORDER,
      now: Date.now,
    },
    {
      // The memo key: a fresh read has its own, so it never joins (or waits
      // out the pause of) a cached read of the same path.
      // T6: the failure memo and the in-flight join are keyed by site, so one site's failing read
      // never pauses or joins another's.
      path: siteReadKey(siteId, opts?.fresh ? `${path}#fresh` : opts?.uncached ? `${path}#plain` : path),
      floorPath: opts?.floorPath ?? path,
      fallback,
      floorOptOut: opts?.floor === false,
      // Never cache preview traffic, and never answer it from the floor.
      preview: previewToken ? () => clientFetchSafe<T>(path, fallback, init) : null,
      read: opts?.fresh ? fresh : opts?.uncached ? uncached : cached,
      onFailure: (err) => {
        opts?.onUpstreamError?.(err);
        // Let 402 (quota, NOT freeze) bubble up so pages can show the quota page;
        // never cache it, and never memoise it (a throw here records nothing).
        if (err instanceof ApiError && err.status === 402) {
          throw err;
        }
        // Same reasoning as clientFetchSafe above - capture at the swallow, while
        // the ApiError is still intact. 402 re-throws above and is never captured.
        // V7.319: same per-path window as clientFetchSafe (one throttle for both).
        // Sent whether or not the floor then answers: a failed live read is the
        // signal (TEMPLATES-6, -7, -F); the floor only changes what renders.
        const gate = FETCH_FAILURE_CAPTURES.take(stripQueryString(path));
        if (gate.capture) {
          Sentry.captureException(
            err,
            buildFetchFailureCapture({ source: 'clientFetchCached', path, siteId, suppressed: gate.suppressed })
          );
        }
      },
      onFallback: (err) => {
        console.error(`[clientFetchCached] returning fallback for ${path}:`, err);
        console.error(upstreamFallbackLine({ source: 'clientFetchCached', path, siteId, err }));
      },
    },
  );
}
