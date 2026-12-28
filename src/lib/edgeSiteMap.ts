/**
 * Edge-safe, module-scope cache of a site's live page slugs + authored
 * redirects (docs/bugs/templates-soft-404-and-301-status, Change 1a).
 *
 * `src/middleware.ts` runs BEFORE any page component or Suspense boundary,
 * so it is the only place in this app that can guarantee a real `301` status
 * is written before the response commits (research.md's root-cause finding:
 * the page layer's `permanentRedirect()` always loses its status because the
 * sibling `loading.tsx` files used to flush a 200 shell first). This module
 * supplies the data middleware needs to make that call.
 *
 * EDGE RUNTIME CONSTRAINT: this file imports ONLY `fetch`, `URL`,
 * `AbortController` and the `setTimeout`/`clearTimeout` pair (all ambient Web
 * APIs, and all four are provided by the Next middleware sandbox:
 * next/dist/server/web/sandbox/context.js wires `setTimeout`/`clearTimeout` to
 * its TimeoutsManager). Plus the pure `@/lib/redirects` helper and the pure
 * `./pages/builtInPages.ts` slug list, and the pure origin resolver
 * (`./og/siteOrigin.ts` through `./api/siteData/originSource.ts`), and the pure read-path
 * builders the render uses (`./api/readPaths.ts`, `./api/siteCacheKey.ts`; site-server capacity T8).
 * No `server-only`,
 * no `next/headers`, no `next/cache`, no `@/lib/api/client` — those either
 * don't exist at the edge or assume a per-request scope this module's
 * background refresh does not have (the SWR refresh below can outlive the
 * request that triggered it).
 */
import type { SiteRedirect } from '@/lib/redirects';
import type { SiteData } from '@/types/SiteData';
import { fetchWithReconnect } from './api/fetchWithReconnect.ts';
import { INTERNAL_METER_HEADER, serverCallToken, type InternalMeterConfig } from './api/internalTokenCore.ts';
import { siteDetailsPath } from './api/readPaths.ts';
import { contentReadPath } from './api/siteCacheKey.ts';
import { toOriginSource } from './api/siteData/originSource.ts';
import { startAwakeTimeout } from './awakeTimeout.ts';
import { resolveSiteOrigin } from './og/siteOrigin.ts';
import { CHECKOUT_RESULT_SLUGS } from './pages/builtInPages.ts';
import { isDemoSite } from './seo/demoSafety.ts';
import { trimEndSlashes } from './trimSlashes.ts';

const CLIENT_API_URL = process.env.NEXT_PUBLIC_CLIENT_API || 'https://client.vivreal.io';
// Release E (hosting design 6.3): the site id and key come from the caller (`getEdgeSiteMap(site)`, the
// resolved site), never from the process: one server serves many sites (see `selectSite`).

// 300s vs the page layer's 60s SITE_CACHE_TTL_SECONDS (src/lib/api/client.ts) —
// a stale REDIRECT map is harmless (the page layer stays authoritative for
// live content), so this copy can afford a longer TTL for fewer upstream reads.
// Exported so tests can force staleness (Date.now() - TTL_MS - 1) without
// waiting 300s of real time.
export const TTL_MS = 300_000;
// Measured in AWAKE time (`./awakeTimeout.ts`), not wall time. Amplify compute
// freezes the process between requests, and a wall-clock 800 ms armed by a
// background refresh fired on thaw before the fetch could resume: 33 of 40
// aborts on three live sites (2026-09-16) were logged 1 to 194 ms into the
// next invocation.
//
// This bound is for a WARM lookup only (`cache !== null`, the background SWR
// refresh): the site already has a map to fall back on, nothing blocks on
// this call, and a connection to client.vivreal.io has already been made at
// least once by this instance. See `fetchSiteMap`'s COLD branch below for why
// the first-ever lookup gets a different, larger budget.
const FETCH_TIMEOUT_MS = 800;

// `fetchWithReconnect`'s awake-time backoff, scaled down from its own
// `DEFAULT_BACKOFF_MS` to fit INSIDE this module's own abort budget
// alongside the fetch attempts themselves: 80 + 250 = 330ms of waiting,
// leaving headroom for three attempts (each typically well under a second)
// under the 800ms (warm) or 1500ms (cold, see `fetchSiteMap`) awake-time
// abort below. In practice a retry rarely gets the chance to run at all: the
// measured failures on this call site abort on `attempt: 1`, before
// `fetchWithReconnect`'s own retry logic is reached (see `fetchSiteMap`). The
// abort itself still cancels the wait early via the shared `signal` if it
// fires first.
const EDGE_BACKOFF_MS = [80, 250];

// Negative-cache window (review pass 1 hardening note): on SUSTAINED
// upstream failure `cache` never populates, so without this every document
// request on every site would re-enter fetchSiteMap() and block up to
// FETCH_TIMEOUT_MS. Skipping the network call within this window after the
// last failure restores the plan's stated property that only the FIRST
// request per instance (per failure window) can ever block.
const NEGATIVE_CACHE_MS = 30_000;

// Hard ceiling, in WALL-CLOCK ms, on how long any one request may block on the
// cold-cache branch of getEdgeSiteMap(), and the age at which a cold in-flight
// fetch is abandoned outright.
//
// This is the fix for the help.vivreal.io outage
// (docs/projects/portal-changes-2026-09-16/help-site-504.md, 2026-09-17).
// Before it, the cold branch returned the shared `inFlight` promise bare, and
// `inFlight` was cleared only in `.finally()`. A fetch that neither completed
// nor aborted was therefore handed to EVERY later request on that instance, so
// one stuck fetch took every page URL on the site to a 28s Amplify origin
// timeout permanently, while `/robots.txt`, `/api/*` and every other
// isSkippablePath() URL kept serving normally. The site was down for five days
// and a redeploy bought 3.5 minutes.
//
// WALL clock, not awake time, and applied only on the blocking branch. A
// cold-cache caller is awake for every millisecond it waits (nothing is served
// until it answers), so the two clocks are the same thing there. A BACKGROUND
// refresh is the opposite case and is deliberately left alone: it can
// legitimately span a Lambda freeze, which is exactly what `./awakeTimeout.ts`
// exists to tolerate, and no visitor is blocked on it.
//
// 1500 sits above FETCH_TIMEOUT_MS (800 awake ms, which also covers
// fetchWithReconnect's retries), but that comparison only decides anything on
// a WARM instance (`cache !== null`, a background refresh): there,
// FETCH_TIMEOUT_MS is the only timer racing the fetch, and it is what aborts.
// On the COLD branch (`cache === null`) this same value also arms
// `fetchSiteMap`'s own awake-time abort (see `isColdLookup` below), so BOTH
// timers racing that fetch carry 1500 there, and it is the WALL-CLOCK
// deadline in `awaitWithDeadline` below that actually wins (review-templates-
// 184.md item 4: measured, the awake timer's 100ms tick granularity drifts
// past 1500 wall ms before its own 15th tick lands, so the wall deadline
// fires first every time). The awake abort is effectively redundant on the
// cold branch today; it stays because a background refresh still needs its
// own 800ms version of the same timer. Either way, 1500 stays far below
// Amplify's 28s origin timeout. Exceeding it costs one request its
// authored-redirect resolution AND the billing-freeze gate: `isSiteFrozen()`
// reads `frozenState`, which only a completed fetch writes, so a cold
// failure leaves it at whatever it was before and a frozen site can serve
// its real page for that one request too (review-templates-184.md Q2). See
// the `if (!siteMap)` fall-through in middleware.ts.
export const COLD_FETCH_DEADLINE_MS = 1_500;

/**
 * The stable discriminator VR_Client_API sends for a billing freeze
 * (`CustomError('GroupFrozen')` -> `errorHandler` -> the `code` field on the
 * error envelope).
 *
 * Gate on THIS, never on the human `error` sentence and never on the status
 * alone:
 *  - the status cannot discriminate, because `GroupFrozen` and
 *    `IntegrationNotActive` are BOTH 400;
 *  - and matching the sentence would mean a copy edit silently un-freezes
 *    every frozen site in the fleet.
 *
 * That second one is not hypothetical, and the example below is the receipt.
 * VR_Client_API used to send "The group is frozen please resume go to portal
 * to activate". It now sends something else, and it is EXPECTED to change
 * again: it is customer-facing copy, so it belongs to whoever is editing the
 * voice that week. Because nothing here reads it, that reword froze exactly as
 * many sites as before and cost this file nothing.
 *
 * Both sentences above are quoted as HISTORY, never as a contract. The
 * contract is the code. If you find yourself updating a sentence in this file
 * to keep it current, something has started depending on it and that is the
 * bug.
 *
 * Note it is 400, NOT 402. 402 is the quota / spending-cap path
 * (`handlers.js`), which is a different state with different copy.
 */
const FROZEN_CODE = 'GroupFrozen';

/**
 * How long an observed frozen verdict stays trusted without reconfirmation.
 *
 * This is a FAIL-OPEN timer, and that is its whole point. If the upstream
 * becomes unreachable while a site is frozen, `fetchSiteMap` returns null
 * without touching `frozenState`, the verdict ages out, and the site starts
 * serving again. Never taking a paying customer's site down because the API
 * blinked matters more than holding a freeze through an outage.
 *
 * 90s is three times the NEGATIVE_CACHE_MS recheck cadence, so a reachable
 * upstream refreshes the verdict roughly three times before it could expire.
 */
const FROZEN_SIGNAL_TTL_MS = 90_000;

const PREVIEW_QUERY_PARAM = 'vivreal_preview';

/** Slugs that always render regardless of pageConfigs: the two checkout result
 * pages, which the route synthesizes on every site (`resolvePageForSlug`). An
 * authored redirect must not send a paying buyer away from the confirmation.
 * Privacy and terms are NOT here: the route serves them only from a stored
 * page (which is in `slugs` like any other), and 404s them otherwise, so an
 * authored redirect from either is allowed to run. */
const ALWAYS_LIVE_SLUGS = new Set(CHECKOUT_RESULT_SLUGS);

export interface EdgeSiteMap {
  slugs: Set<string>;
  redirects: SiteRedirect[];
  /**
   * The demo verdict (`isDemoSite`) read off the SAME siteDetails response,
   * for the `X-Robots-Tag` middleware sets on every demo response (discovery
   * batch 3.4, `seo/demoRobotsHeader.ts`). Costs no extra request.
   */
  isDemo: boolean;
  /**
   * The site's own public origin (`resolveSiteOrigin`, surface `durable`, so
   * never an Amplify build host), read off the SAME siteDetails response, or
   * `''` when none resolves. The address a buyer returns to after paying
   * (`/api/checkout`, release A T-7, F165-G1-05). Costs no extra request.
   */
  origin: string;
}

interface CacheEntry {
  value: EdgeSiteMap;
  fetchedAt: number;
}

/**
 * The site a map is for, passed by the caller (Release E (hosting design 6.3): one server serves many sites),
 * never a process value.
 */
export interface EdgeSite {
  siteId: string;
  apiKey: string;
  /** The site's internal-meter config (its own derived key); absent or null, the read is metered as direct. */
  meter?: InternalMeterConfig | null;
  /**
   * The site's version, the `[v]` token (epoch milliseconds) the resolver answered (site-server
   * capacity T8). The map reads the same versioned path the render reads, so an uncached page makes
   * one site-document read at the Client API's edge, not two. Absent, `0` or unreadable: the bare path.
   */
  version?: string | null;
}

/**
 * One site's map state (Release E (hosting design 6.3): the edge site map keyed by site). Every
 * value below used to be one module-scope variable for the deployment's one site; each site now
 * has its own, so one site's map, redirects or frozen verdict can never answer for another and
 * sites never evict each other. Module scope, so it lives for the server process.
 */
interface SiteMapState {
  site: EdgeSite;
  // The map, or null before the first good read.
  cache: CacheEntry | null;
  // Dedupe: at most one in-flight network refresh at a time, shared by every
  // concurrent request that observes a stale/absent cache.
  inFlight: Promise<EdgeSiteMap | null> | null;
  // Wall-clock start of `inFlight`. The cold branch enforces ONE absolute
  // deadline across every caller sharing that promise, rather than giving each
  // caller a fresh countdown of its own (which would let a late arrival wait
  // COLD_FETCH_DEADLINE_MS past a deadline that had already blown).
  inFlightStartedAt: number;
  // Abort handle for `inFlight`, so abandoning it also releases the socket
  // instead of leaving a doomed request running against an upstream that is
  // already struggling.
  inFlightAbort: AbortController | null;
  // Bumped once per fetch. Abandonment makes two fetches able to overlap for the
  // first time, so a straggler must be stopped from overwriting a newer answer.
  fetchGeneration: number;
  // Negative cache: timestamp of the most recent fetchSiteMap() failure, or
  // null if the last attempt succeeded (or none has run yet).
  lastFailureAt: number | null;
  // Billing-freeze verdict, carried on the SAME siteDetails fetch the redirect
  // map already makes. Riding that fetch is the entire reason this is cheap:
  // the gate adds no request, no timeout and no blocking to a path that runs on
  // every document request of every site.
  //
  // `null` means "never observed", which reads as NOT frozen. Absence is always
  // the open state here.
  frozenState: { frozen: boolean; observedAt: number } | null;
}

/**
 * Every site's state, by site id, least recently used first: at most `MAX_SITE_STATES` (the
 * resolver's own host cap), so a server asked for many sites drops the coldest one's map, which
 * its next request reads again.
 */
const MAX_SITE_STATES = 10_000;
const STATES = new Map<string, SiteMapState>();

/** `site`'s state (created on first use, its key kept current), or null when there is no site. */
function stateFor(site: EdgeSite | null | undefined): SiteMapState | null {
  if (!site?.siteId || !site.apiKey) return null;
  const held = STATES.get(site.siteId);
  if (held) {
    held.site = site;
    // Most recently used last, so the eviction below drops the coldest site.
    STATES.delete(site.siteId);
    STATES.set(site.siteId, held);
    return held;
  }
  const fresh: SiteMapState = {
    site,
    cache: null,
    inFlight: null,
    inFlightStartedAt: 0,
    inFlightAbort: null,
    fetchGeneration: 0,
    lastFailureAt: null,
    frozenState: null,
  };
  STATES.set(site.siteId, fresh);
  if (STATES.size > MAX_SITE_STATES) {
    const coldest = STATES.keys().next().value;
    if (coldest !== undefined) STATES.delete(coldest);
  }
  return fresh;
}

interface RawPageConfig {
  slug?: string;
}

interface RawSiteDetailsResponse {
  pages?: RawPageConfig[];
  redirects?: SiteRedirect[];
  siteDetails?: { values?: { redirects?: SiteRedirect[]; lifecycleState?: unknown } };
  domainName?: string;
  domainInformation?: { live_url?: string };
}

interface ApiEnvelope {
  success: boolean;
  data: RawSiteDetailsResponse;
  error: string | null;
}

/**
 * True when `pathname` can never be an authored redirect's `from`, or the
 * request explicitly opts out of the edge map via `url.search`. Cost
 * optimisation only (never a correctness guard) for the `/_next/*` and
 * `/api/*` cases; the preview-param case is a correctness requirement —
 * Studio preview must never be redirected by a cached map, and preview reads
 * already bypass every cache (src/lib/api/client.ts:200-206).
 */
export function isSkippablePath(url: URL): boolean {
  if (url.searchParams.has(PREVIEW_QUERY_PARAM)) return true;
  const { pathname } = url;
  if (pathname.startsWith('/_next/') || pathname.startsWith('/api/')) return true;
  const lastSegment = pathname.split('/').filter(Boolean).pop() ?? '';
  return lastSegment.includes('.');
}

/** First non-empty path segment, e.g. `/pages/contact-us` -> `pages`, `/` -> `''`. */
export function firstPathSegment(pathname: string): string {
  const trimmed = pathname.replace(/^\/+/, '');
  const slashIndex = trimmed.indexOf('/');
  return slashIndex === -1 ? trimmed : trimmed.slice(0, slashIndex);
}

/**
 * True when `pathname` must NEVER be shadowed by a redirect: the root, a
 * built-in checkout result slug, or a real Studio-authored page.
 * This re-establishes the invariant `src/lib/redirects.ts:44-52` documents
 * ("a redirect must never shadow live content") — middleware runs BEFORE the
 * page layer that normally enforces that ordering, so it has to be
 * re-established explicitly here. This is the single most important
 * predicate in the module.
 */
export function isLiveContentPath(pathname: string, slugs: Set<string>): boolean {
  if (pathname === '/') return true;
  const segment = firstPathSegment(pathname);
  return slugs.has(segment) || ALWAYS_LIVE_SLUGS.has(segment);
}

/** Trailing-slash-insensitive path compare, used ONLY by the loop guard below
 * — NOT a re-implementation of `resolveRedirect`'s exact-match logic (that
 * stays in `@/lib/redirects`, reused as-is). */
function normalizeForCompare(path: string): string {
  const withoutTrailingSlash = trimEndSlashes(path);
  return withoutTrailingSlash === '' ? '/' : withoutTrailingSlash;
}

/**
 * Resolve `path` to a pathname via a fixed placeholder origin, so relative
 * segments and percent-encoding normalise the same way `new URL(target,
 * request.url)` will normalise the real redirect target. Never throws: a
 * malformed `path` (e.g. a bare `//` or `http://`) falls back to the raw
 * string rather than propagating the `URL` constructor's `Invalid URL`. In
 * practice `isSelfRedirectLoop` is only ever called on a `target` that has
 * already passed `isSameOriginRedirectTarget` (`@/lib/redirects`), so this
 * fallback is defensive, not load-bearing.
 */
function resolvedPathname(path: string): string {
  try {
    return new URL(path, 'https://edge-site-map.invalid').pathname;
  } catch {
    return path;
  }
}

/**
 * True when the resolved redirect `target` normalises equal to the request
 * `fromPath` — resolving it would loop the request back to itself. Middleware
 * resolves at most one hop and never follows chains, exactly as the page
 * layer does today (`[slug]/page.tsx:177-179`).
 *
 * Compares RESOLVED pathnames, not the raw strings: a raw string compare lets
 * an authored `to` that is an absolute URL pointing at this same site (e.g.
 * `https://thissite.com/contact`) bypass the loop guard against a plain
 * `/contact` request. `isSameOriginRedirectTarget` (`@/lib/redirects`)
 * already rejects any absolute-URL target before this runs in
 * `middleware.ts`, but this helper stays correct on its own regardless of
 * call-site ordering.
 */
export function isSelfRedirectLoop(fromPath: string, target: string): boolean {
  return (
    normalizeForCompare(resolvedPathname(fromPath)) === normalizeForCompare(resolvedPathname(target))
  );
}

/**
 * Read a billing-freeze verdict off a non-2xx siteDetails response.
 *
 * FAIL-OPEN IN EVERY BRANCH, and that is deliberate. A false positive here
 * takes a PAYING customer's site down and shows their visitors an "unavailable"
 * page, which is far worse than a frozen site serving for another minute. So
 * this only ever sets `frozen: true` on the one unambiguous signal (a 400
 * carrying the exact `GroupFrozen` code) and otherwise leaves `frozenState`
 * untouched, letting the existing verdict stand or age out on its own.
 *
 * Leaving it untouched rather than clearing it also matters: a transient 500
 * in the middle of a real freeze must not un-freeze the site.
 *
 * Never throws. A throw out of here reaches `fetchSiteMap`'s catch, but this
 * runs on every document request of every site, so it is guarded at its own
 * level too.
 */
async function recordFrozenVerdictFromError(state: SiteMapState, res: Response): Promise<boolean> {
  // Only a 400 can be a freeze. Checking first avoids reading a body on every
  // unrelated 500 or 401.
  if (res.status !== 400) return false;
  try {
    const body = (await res.json()) as { code?: unknown } | null;
    if (body?.code === FROZEN_CODE) {
      state.frozenState = { frozen: true, observedAt: Date.now() };
      return true;
    }
  } catch {
    // Unreadable or non-JSON body. Cannot confirm a freeze, so do not claim
    // one.
  }
  return false;
}

/**
 * Is this site's owner account currently frozen? (T6: `site`'s verdict, never another site's.)
 *
 * A PURE READ of the verdict `getEdgeSiteMap()` refreshes as a side effect of
 * the fetch it already makes. It performs no network call and never blocks, so
 * `middleware.ts` can consult it on every request for free.
 *
 * Returns false unless a freeze was positively observed AND that observation
 * is still fresh. Both "never observed" and "observed too long ago" read as
 * not frozen, because every ambiguous state on this path must fail open.
 *
 * DETECTION LATENCY, stated plainly: up to `TTL_MS` (300s). While the redirect
 * map is fresh, `getEdgeSiteMap()` returns early without fetching, so a freeze
 * that begins in that window is not seen until the map goes stale. That is an
 * accepted tradeoff, not an oversight: the alternative is a fetch every 30s on
 * every healthy site in the fleet, which is real load on the exact upstream
 * whose saturation prompted this work. It is also not the binding constraint,
 * because CloudFront can still be serving the pre-freeze page for up to an
 * hour regardless (there is no invalidation API for an Amplify-managed
 * distribution). Once a freeze IS observed the map stops refreshing, so the
 * negative-cache path rechecks every 30s and UNFREEZING is fast, which is the
 * direction the customer is actually waiting on.
 */
export function isSiteFrozen(site?: EdgeSite | null): boolean {
  const frozenState = site?.siteId ? STATES.get(site.siteId)?.frozenState : null;
  if (!frozenState || !frozenState.frozen) return false;
  return Date.now() - frozenState.observedAt < FROZEN_SIGNAL_TTL_MS;
}

/**
 * One read of the upstream site map.
 *
 * `controller` is owned by the CALLER (`startRefresh`) rather than created
 * here, so there are two independent ways to stop this fetch: the awake-time
 * budget below, and `abandonInFlight()` when a caller's wall-clock deadline
 * blows. Before the deadline existed there was only the awake timer, and a
 * fetch it failed to stop was unstoppable.
 *
 * Total by construction: it returns `null` for every failure and never throws.
 * `getEdgeSiteMap()` is awaited directly by middleware on a cold instance, so
 * a throw escaping here would 500 every route on the site.
 */
async function fetchSiteMap(state: SiteMapState, controller: AbortController): Promise<EdgeSiteMap | null> {
  // Read call-time, not hoisted to a module-scope const -- see the comment
  // above CLIENT_API_URL.
  const { apiKey, siteId, version } = state.site;

  // Guard the env before fetching (review pass 1 hardening note): a
  // misconfigured Amplify env would otherwise pay a permanent per-request
  // FETCH_TIMEOUT_MS-bounded 401 against the real upstream on every single
  // document request. There is nothing recoverable to log here beyond what
  // the Amplify buildSpec's own env allowlist already surfaces at build
  // time -- this makes the miss inert instead of a standing per-request cost.
  if (!apiKey || !siteId) {
    return null;
  }

  // COLD vs WARM budget (review-templates-183.md, item 4). Measured
  // 2026-10-04, Logs Insights over `/aws/amplify/d3j2nl4ojlmhy7` (vivreal-help)
  // and `/aws/amplify/d37nvwe48pi1dx` (The Comedy Collective): every
  // "[edgeSiteMap] fetch failed, failing open: AbortError" line logs
  // `attempt: 1` -- `fetchWithReconnect`'s own retry/backoff never ran,
  // because the abort fires before the first `fetch()` call settles on its
  // own, which makes `init.signal.aborted` already true by the time the catch
  // block asks `isTransientNetworkError` whether to retry. So the single
  // FIRST attempt -- DNS, TLS and the siteDetails round trip -- is what is too
  // slow here, not a failing retry chain.
  //
  // This is not only a Lambda cold start. One log stream
  // (`stable/2026/10/05/305c07f3bcdc4b7588604286c5aafb52`, vivreal-help) shows
  // the SAME container failing twice: request `b4990f6b...` is the
  // container's first invocation ever (`Init Duration: 2074.18 ms` on its
  // REPORT line, elapsedMs 810), and request `e29500eb...`, four minutes
  // later after a ~237 s idle gap with NO Init Duration (an ordinary warm
  // re-invoke), failed the identical way (elapsedMs 838). Both left `cache`
  // null, so both paid for a brand-new connection: the trigger is the absence
  // of a live connection to client.vivreal.io, which a genuinely fresh
  // container never has and an idled-out one loses for the same reason this
  // file's dead-socket handling already assumes
  // (idle-dead-socket-research-2026-10-04.md).
  //
  // Fix: give ONLY the cold branch (`cache === null`, the same condition
  // `getEdgeSiteMap()` uses to decide whether a caller blocks at all) the same
  // budget as `COLD_FETCH_DEADLINE_MS`, the WALL-CLOCK ceiling
  // `awaitWithDeadline` already applies to that same call. Reusing that value,
  // rather than inventing a third number, means the worst case a visitor can
  // already be made to wait on this branch is unchanged: a connection that
  // lands between 800 ms and 1500 ms now succeeds and populates `cache`,
  // instead of being killed for nothing and leaving every later call on this
  // instance -- cold or warm -- to pay for the same connection setup again
  // with nothing to show for it (no redirect map, no frozen-account check) in
  // the meantime. A background refresh (`cache !== null`) is unaffected:
  // nothing blocks on it, and it already has a stale map to fall back on, so
  // it keeps the cheaper 800 ms budget.
  const isColdLookup = state.cache === null;
  const timeout = startAwakeTimeout(
    isColdLookup ? COLD_FETCH_DEADLINE_MS : FETCH_TIMEOUT_MS,
    () => controller.abort(),
  );
  try {
    // A pooled socket that died while the process was frozen fails fast;
    // `fetchWithReconnect` tries a fresh connection inside the same budget.
    // P3-F1 (release D; research-signup-drop-and-api-nags.md P3-F1): this
    // refresh is our own read of the site record, not a visitor's, so it carries
    // the same `x-vivreal-internal` render token the page renders send (the Web
    // Crypto core; never the server-only `internalToken.ts`). Without it the
    // fleet cache probe's two runs an hour were metered as each owner's billable
    // API calls. No key on the app, or a mint that fails: no header, metered as
    // before; the read itself is never held back for it.
    // Site-server capacity T8: the render's own read path (`siteDetailsPath` plus the site version as
    // `v`, `contentReadPath`), with the same Authorization and no Origin, so the render's read of this
    // version is answered by the Client API's edge copy of this one (its key: Authorization, Origin and
    // the whole query string). Version 0 or none: the bare path, as before.
    const barePath = siteDetailsPath(siteId);
    const path = contentReadPath(barePath, version ?? '');
    let internal: string | null = null;
    try {
      // Release E: the site's own derived key (EdgeSite.meter), never a process value; TPL-F416-4's server token.
      internal = await serverCallToken(state.site.meter ?? null, Date.now());
    } catch {
      internal = null;
    }
    const read = (readPath: string) =>
      fetchWithReconnect(
        `${CLIENT_API_URL}${readPath}`,
        {
          headers: { Authorization: apiKey, ...(internal ? { [INTERNAL_METER_HEADER]: internal } : {}) },
          signal: controller.signal,
          cache: 'no-store',
        },
        { label: 'edgeSiteMap', backoffMs: EDGE_BACKOFF_MS },
      );
    let res = await read(path);
    if (res.status === 400 && path !== barePath) {
      // A 400 to the versioned read: the frozen verdict first, as for any 400. Frozen, no second read
      // (the verdict is the answer); otherwise the Client refused `v` itself, so one bare read, the
      // shell's D-77 shape (`./cacheInvalidation.ts`).
      if (await recordFrozenVerdictFromError(state, res)) {
        console.error('[edgeSiteMap] 400 (GroupFrozen) fetching siteDetails');
        return null;
      }
      console.error('[edgeSiteMap] versioned siteDetails refused (400), reading the bare path');
      res = await read(barePath);
    }
    if (!res.ok) {
      // Deliberate fail-open (matches clientFetchSafe's posture,
      // src/lib/api/client.ts:170-176): an upstream error here must never
      // take the whole request down. Log for visibility; the caller falls
      // back to the last-known cached value, or null if there is none.
      console.error(`[edgeSiteMap] ${res.status} ${res.statusText} fetching siteDetails`);
      await recordFrozenVerdictFromError(state, res);
      return null;
    }
    const json = (await res.json()) as ApiEnvelope;
    if (!json?.success || !json.data) {
      console.error('[edgeSiteMap] siteDetails envelope missing success/data');
      return null;
    }
    const raw = json.data;
    const slugs = new Set<string>();
    for (const page of raw.pages ?? []) {
      if (page?.slug) slugs.add(page.slug);
    }
    // Dual-source read — the same one src/lib/api/siteData/index.tsx:186-190
    // performs. Today only the `siteDetails.values` copy is ever populated
    // by the migrator; reading only the top-level field yields an
    // always-empty map.
    const redirects = raw.redirects ?? raw.siteDetails?.values?.redirects ?? [];
    // `isDemoSite` tells an ABSENT key (every pre-lifecycle site: not a demo)
    // from a present `null` (a demo), so the key's presence is carried through
    // rather than collapsed by `?.`. JSON keeps an explicit null, so this sees
    // exactly what `getSiteData()` sees.
    const values = raw.siteDetails?.values;
    const lifecycleState =
      values && Object.prototype.hasOwnProperty.call(values, 'lifecycleState')
        ? values.lifecycleState
        : undefined;
    // The value is untyped JSON; `isDemoSite` compares it to the literal 'live'
    // and nothing else, so any other shape (null, '', 'Demo') reads as a demo.
    const isDemo = isDemoSite({ lifecycleState: lifecycleState as 'live' | 'demo' | undefined });
    // The one origin construction every origin decision uses (`toOriginSource`),
    // so checkout returns a buyer to the address the canonical and the sitemap
    // name. The values are untyped JSON: the resolver reads only its four
    // candidates and checks each against its HTTPS-origin allowlist.
    const origin = resolveSiteOrigin(
      toOriginSource({
        siteDetails: { values: (values ?? {}) as SiteData },
        domainName: raw.domainName,
        domainInformation: raw.domainInformation,
      }),
      { surface: 'durable' },
    );
    // A 2xx is a definitive NOT-frozen verdict, and recording it here is what
    // makes unfreezing fast: the first successful read after the owner fixes
    // their billing clears the gate on this instance immediately, with no
    // separate signal and no webhook required.
    state.frozenState = { frozen: false, observedAt: Date.now() };
    return { slugs, redirects, isDemo, origin };
  } catch (err) {
    // Deliberate fail-open: a network error that survived the reconnect
    // retries, the awake-time abort (800ms warm / 1500ms cold), or a
    // malformed body must never throw out of middleware — a throw there
    // takes the whole request down on EVERY route. Log and fall back.
    console.error('[edgeSiteMap] fetch failed, failing open:', err);
    return null;
  } finally {
    timeout.cancel();
  }
}

/**
 * Arm the one shared refresh, and return it.
 *
 * Synchronous: `inFlight`, `inFlightStartedAt` and `inFlightAbort` are all set
 * before this returns, so a caller can rely on the module state immediately.
 */
function startRefresh(state: SiteMapState, now: number): Promise<EdgeSiteMap | null> {
  const controller = new AbortController();
  const generation = (state.fetchGeneration += 1);
  const promise: Promise<EdgeSiteMap | null> = fetchSiteMap(state, controller)
    .then((value) => {
      // Only the most recently STARTED fetch may write shared state. Before
      // abandonment existed there could only ever be one fetch at a time, so
      // this was implicit; an abandoned fetch can now settle after a newer one
      // has already answered, and must not overwrite it with older data.
      if (generation !== state.fetchGeneration) return value;
      if (value) {
        state.cache = { value, fetchedAt: Date.now() };
        state.lastFailureAt = null;
      } else {
        state.lastFailureAt = Date.now();
      }
      return value;
    })
    .catch((err) => {
      // Unreachable today: fetchSiteMap() catches every failure and returns
      // null. It stays because middleware awaits this promise DIRECTLY on a
      // cold instance, so a rejection escaping here throws out of middleware
      // and 500s every route on the site, which is the precise failure this
      // whole module is built to avoid.
      console.error('[edgeSiteMap] in-flight refresh rejected, failing open:', err);
      if (generation === state.fetchGeneration) state.lastFailureAt = Date.now();
      return null;
    })
    .finally(() => {
      // Guarded: an abandoned fetch settling late must not clear a NEWER
      // in-flight promise that has since replaced it.
      if (state.inFlight === promise) {
        state.inFlight = null;
        state.inFlightAbort = null;
      }
    });
  state.inFlight = promise;
  state.inFlightStartedAt = now;
  state.inFlightAbort = controller;
  return promise;
}

/**
 * Give up on the shared in-flight fetch.
 *
 * This is the line the help.vivreal.io outage turned on. `inFlight` used to be
 * cleared ONLY by `.finally()`, so a promise that never settled was handed to
 * every subsequent request on the instance forever. Clearing it here means the
 * worst a stuck fetch can do is cost ONE request its deadline.
 *
 * No-op unless `pending` is still the current promise, so a caller whose
 * deadline blew after someone else already replaced it cannot clobber the
 * replacement.
 */
function abandonInFlight(state: SiteMapState, pending: Promise<EdgeSiteMap | null>): void {
  if (state.inFlight !== pending) return;
  // Release the socket too. A fetch nobody is waiting on must not keep running
  // against the upstream whose slowness caused this.
  state.inFlightAbort?.abort();
  state.inFlight = null;
  state.inFlightAbort = null;
  // Count it as a failure so the negative cache absorbs the next
  // NEGATIVE_CACHE_MS. Without this, request 2 would immediately start another
  // fetch against the same sick upstream and pay the same deadline, turning
  // one slow request into a slow request for every visitor.
  state.lastFailureAt = Date.now();
}

/** Sentinel: the deadline, not the fetch, won the race in `awaitWithDeadline`. */
const DEADLINE_EXPIRED = Symbol('edgeSiteMap.deadlineExpired');

/**
 * Await `pending`, but never past `deadlineMs`.
 *
 * On expiry it abandons the shared fetch and degrades to the last-known value,
 * or `null`. `middleware.ts` already treats `null` as "fall through, do
 * nothing", so the degrade is a behaviour that is documented and tested there
 * rather than a new failure mode.
 *
 * A one-shot `setTimeout` is the whole of the timer dependency here, and it is
 * deliberately NOT the awake-time interval in `./awakeTimeout.ts`: that one has
 * to accumulate eight 100ms ticks to reach its 800ms budget, and its own header
 * documents that it "runs somewhat long" whenever the event loop is busy. That
 * is the right tradeoff for a background refresh and the wrong one for the
 * branch a visitor is blocked on. Nothing can bound its own await without a
 * timer of some kind; the timer-FREE half of the ceiling is the `Date.now()`
 * check in `getEdgeSiteMap()`, which protects every request after the first.
 */
async function awaitWithDeadline(
  state: SiteMapState,
  pending: Promise<EdgeSiteMap | null>,
  deadlineMs: number,
): Promise<EdgeSiteMap | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof DEADLINE_EXPIRED>((resolve) => {
    timer = setTimeout(() => resolve(DEADLINE_EXPIRED), deadlineMs);
  });
  try {
    const winner = await Promise.race([pending, deadline]);
    if (winner !== DEADLINE_EXPIRED) return winner;
    console.error(`[edgeSiteMap] cold read exceeded ${deadlineMs}ms, falling through`);
    abandonInFlight(state, pending);
    return state.cache ? state.cache.value : null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Stale-while-revalidate read of the edge site map.
 *
 * - Fresh cache: return immediately, no network.
 * - Stale cache: return the stale value immediately AND kick off (at most
 *   one, deduped) background refresh for the NEXT call — the caller that
 *   creates `inFlight` does NOT await it either; it reads `cache` and
 *   returns synchronously below, same as every other stale-cache caller.
 * - Cold cache (first request on this instance, no prior `cache` entry):
 *   every concurrent caller observes `cache === null` and waits on the shared,
 *   deduped promise, but only until ONE absolute deadline,
 *   `inFlightStartedAt + COLD_FETCH_DEADLINE_MS`, shared by all of them. Past
 *   that the fetch is abandoned and aborted and the call degrades to `null`.
 *   Only a warm cache (fresh or stale) ever avoids waiting at all.
 * - Any failure: returns the last-known value, or `null` if there is none.
 *   `middleware.ts` treats `null` as "fall through, do nothing" — never as
 *   an error to propagate.
 * - Negative cache: within NEGATIVE_CACHE_MS of the last failure (a blown
 *   deadline counts as one), skips the network call entirely and returns the
 *   last-known value, or `null`, rather than re-attempting and re-blocking.
 *
 * The property the whole file exists to hold, stated once: NO request may
 * inherit another request's stuck promise, and no request may block past the
 * deadline. One stuck fetch costs at most one slow request per
 * NEGATIVE_CACHE_MS window; it can never take the instance down.
 */
export async function getEdgeSiteMap(site?: EdgeSite | null): Promise<EdgeSiteMap | null> {
  const state = stateFor(site);
  if (!state) return null;
  const { cache } = state;
  const now = Date.now();

  if (cache && now - cache.fetchedAt < TTL_MS) {
    return cache.value;
  }

  // THE TIMER-FREE CEILING. A plain clock comparison, so this holds even if no
  // timer in the middleware sandbox ever fires.
  //
  // Scoped to `!cache` on purpose: that is exactly the state in which a caller
  // BLOCKS on `inFlight` (every warm caller returns `cache.value` below without
  // awaiting it), and a cold caller is awake for the whole wait, so wall clock
  // is the right clock. A background refresh is never abandoned here, because
  // it can legitimately span a Lambda freeze and be minutes old in wall clock
  // while having had almost no awake time. Abandoning those would undo the
  // 2026-09-16 awake-timeout fix and stop quiet sites refreshing at all.
  if (!cache && state.inFlight && now - state.inFlightStartedAt >= COLD_FETCH_DEADLINE_MS) {
    abandonInFlight(state, state.inFlight);
  }

  if (
    !state.inFlight &&
    state.lastFailureAt !== null &&
    now - state.lastFailureAt < NEGATIVE_CACHE_MS
  ) {
    // Sustained upstream failure -- skip the network call for this window.
    // Still fail-open to the last-known value if one exists.
    return cache ? cache.value : null;
  }

  const pending = state.inFlight ?? startRefresh(state, now);

  if (cache) {
    // Stale-while-revalidate: serve the stale value now. The in-flight
    // refresh's `.then` above updates `cache` for the NEXT call once it
    // resolves — this call does not await it.
    return cache.value;
  }

  // Cold cache: this call (and every concurrent call sharing `pending`) does
  // have to wait for the network, but only until the shared absolute deadline.
  // The subtraction is positive here: a `pending` older than that was already
  // abandoned above, and a `pending` created by startRefresh() started at `now`.
  return awaitWithDeadline(state, pending, state.inFlightStartedAt + COLD_FETCH_DEADLINE_MS - now);
}

/**
 * The edge map WITHOUT ever waiting for the network.
 *
 * For the requests middleware lets through before its blocking read
 * (`isSkippablePath`: `/api/*`, llms.txt, sitemap.xml, OG cards, the IndexNow
 * key file), which today never touch the map and must not start blocking on
 * it now: a cold `/api/checkout` waiting up to `COLD_FETCH_DEADLINE_MS` for a
 * header is a regression the header is not worth.
 *
 * Returns whatever is cached, fresh or stale, or `null`. When the cache is
 * stale or cold it arms the same deduplicated refresh `getEdgeSiteMap()` would
 * (respecting the negative cache), so the NEXT request sees a warm map, but it
 * never awaits that refresh. The route handlers that matter for indexing stamp
 * the header themselves, which covers the cold case (`demoRobotsHeader.ts`).
 */
export function peekEdgeSiteMap(site?: EdgeSite | null): EdgeSiteMap | null {
  const state = stateFor(site);
  if (!state) return null;
  const now = Date.now();
  if (state.cache && now - state.cache.fetchedAt < TTL_MS) return state.cache.value;
  const inNegativeWindow = state.lastFailureAt !== null && now - state.lastFailureAt < NEGATIVE_CACHE_MS;
  if (!state.inFlight && !inNegativeWindow) startRefresh(state, now);
  return state.cache ? state.cache.value : null;
}

/**
 * Test-only escape hatch: clears the module-scope cache + in-flight promise.
 * `edgeSiteMap.test.ts` runs every case in one process (Node's test runner
 * isolates by FILE, not by individual `test()`), and this module's cache is
 * intentionally cross-request/instance-scoped — without a reset, only the
 * FIRST test's mocked `fetch` would ever be observed. Never called from
 * `middleware.ts` or any production path.
 */
export function __resetEdgeSiteMapCacheForTests(): void {
  // Bump each generation too, so a never-settling fetch left behind by an
  // earlier case cannot write into the next one if it ever does settle.
  for (const state of STATES.values()) state.fetchGeneration += 1;
  STATES.clear();
}

/**
 * Test-only escape hatch: rewinds the frozen verdict's `observedAt` so the
 * next `isSiteFrozen()` treats it as expired, without waiting out the real
 * 90s TTL. Makes the fail-open-on-staleness branch reachable in a fast unit
 * test. No-op if nothing has been observed. Never called from `middleware.ts`
 * or any production path.
 */
export function __setFrozenObservedAtForTests(observedAt: number): void {
  for (const state of STATES.values()) {
    if (state.frozenState) state.frozenState = { frozen: state.frozenState.frozen, observedAt };
  }
}

/**
 * Test-only escape hatch: rewinds the negative-cache timestamp so the next
 * `getEdgeSiteMap()` actually hits the network again, without waiting out the
 * real NEGATIVE_CACHE_MS.
 *
 * Needed to test UNFREEZING. A freeze leaves `cache` empty and `lastFailureAt`
 * fresh, so the very next call short-circuits before `fetch` and the verdict
 * cannot change in-process. That 30s recheck cadence is the real production
 * behaviour and the reason unfreezing takes up to ~30s to be seen; this hook
 * lets a fast test cross that window. Never called from `middleware.ts` or any
 * production path.
 */
export function __setLastFailureAtForTests(at: number | null): void {
  for (const state of STATES.values()) state.lastFailureAt = at;
}

/**
 * Test-only escape hatch: rewinds the already-populated cache entry's
 * `fetchedAt` so the NEXT `getEdgeSiteMap()` call treats it as stale, without
 * waiting for the real 300s TTL to elapse. This is what makes the
 * stale-cache + failing-refresh fail-open path (review pass 1, Item 3a)
 * testable in a fast unit test — a freshly-populated cache (the common case)
 * always returns before any network call, so that path is otherwise
 * unreachable in-process. No-op if nothing is cached yet. Never called from
 * `middleware.ts` or any production path.
 */
export function __setCacheFetchedAtForTests(fetchedAt: number): void {
  for (const state of STATES.values()) {
    if (state.cache) state.cache = { value: state.cache.value, fetchedAt };
  }
}
