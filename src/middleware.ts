import { NextResponse, NextRequest } from 'next/server'
import { computeBotVerdict, BOT_VERDICT_HEADER } from '@/lib/botVerdict'
import {
  getEdgeSiteMap,
  peekEdgeSiteMap,
  isSiteFrozen,
  isSkippablePath,
  isLiveContentPath,
  isSelfRedirectLoop,
  type EdgeSite,
} from '@/lib/edgeSiteMap'
import { FROZEN_HEADERS, FROZEN_STATUS, renderFrozenPage } from '@/lib/frozenGate'
import {
  NEVER_A_PAGE_BODY,
  NEVER_A_PAGE_HEADERS,
  NEVER_A_PAGE_STATUS,
  UNREADABLE_ADDRESS_HEADERS,
  hasProbeExtension,
  neverAPageReason,
  unreadableAddressPage,
} from '@/lib/neverAPagePath'
import { publicSearch, resolveMissingItemRedirect } from '@/lib/redirects'
import { applyDemoRobotsHeader, stampsDemoRobotsHeader } from '@/lib/seo/demoRobotsHeader'
import {
  PREVIEW_QUERY_PARAM,
  PREVIEW_TOKEN_COOKIE,
  buildPreviewEnableUrl,
  isWellFormedPreviewToken,
} from '@/lib/api/previewToken'
import { doClientFetch } from '@/lib/api/clientFetchCore'
import { meterConfigFor, type InternalMeterConfig } from '@/lib/api/internalTokenCore'
import { VIEWER_HEADER } from '@/lib/hosting/viewerToken'
import { readSiteVersion, siteVersionPath } from '@/lib/cacheInvalidation'
import { scriptPolicyHeaders, scriptPolicyMode } from '@/lib/scriptPolicy'
import { FRAME_ANCESTORS_DIRECTIVE } from '@/lib/securityHeaders'
import { SITE_BASE_PATH, sitePath } from '@/lib/sitePath'
import { withSiteHeaders } from '@/lib/site/siteContextCore'
import { checkEdgeSecret } from '@/lib/hosting/edgeSecret'
import { fixedSite } from '@/lib/hosting/fixedSite'
import { takeForced500 } from '@/lib/hosting/forced500'
import { createFixedSiteReader } from '@/lib/hosting/fixedVersion'
import {
  EDGE_HEADER,
  PARKED_HOST_HEADER,
  SERVED_BY,
  SERVED_BY_HEADER,
  decideFixedGate,
  decideGate,
  siteRedirectOrigin,
  siteRewritePath,
  type AnswerHeaders,
  type GateDecision,
  type ServedSite,
} from '@/lib/hosting/gate'
import { isPublicFile } from '@/lib/hosting/publicFiles'
import { PARKED_MARK_HEADERS, readParkedMark } from '@/lib/parked/parkedMark'
import { getSiteResolver } from '@/lib/hosting/resolver'
import { currentSiteMode } from '@/lib/hosting/siteMode'

/**
 * Release E (hosting design 6.3; TPL-MW-RUNTIME): the middleware runs on Node, the render's own realm,
 * because the resolver reads Secrets Manager through the function's role and shares one process-wide
 * cache with every page (TPL-ONE-RESOLVER), which an edge middleware cannot. `middlewareRuntime.test.ts`
 * pins it.
 */
export const config = { runtime: 'nodejs' }

const CLIENT_API_URL = process.env.NEXT_PUBLIC_CLIENT_API || 'https://client.vivreal.io'

/** The fixed site and its version, for the two front-door builds (one reader per process). */
const readFixedServedSite = createFixedSiteReader({
  site: () => {
    const fixed = fixedSite()
    return fixed ? { siteId: fixed.siteId, apiKey: fixed.apiKey } : null
  },
  readVersion: async (siteId, apiKey) =>
    readSiteVersion(await doClientFetch<unknown>({ baseUrl: CLIENT_API_URL, apiKey }, siteVersionPath(siteId), null), siteId),
  now: Date.now,
  log: (line) => console.log(line),
})

/** The keys of a site this request serves: the fixed site's on a front-door build, else the resolver's. */
async function siteCredentials(siteId: string): Promise<{ apiKey: string; meter: InternalMeterConfig | null } | null> {
  if (currentSiteMode() === 'fixed') {
    const fixed = fixedSite()
    return fixed && fixed.siteId === siteId ? { apiKey: fixed.apiKey, meter: fixed.meter } : null
  }
  const credentials = await getSiteResolver().credentialsFor(siteId)
  return credentials ? { apiKey: credentials.apiKey, meter: meterConfigFor(credentials) } : null
}

/** The script policy for a site answer: the resolver's stored mode on the shared server, the build setting on a front door. */
function scriptPolicyFor(decision: Extract<GateDecision, { kind: 'site' }>): AnswerHeaders {
  const mode = decision.resolution ? scriptPolicyMode(decision.resolution.scriptPolicy) : scriptPolicyMode(process.env.VIVREAL_SCRIPT_POLICY_BUILD || undefined)
  const out: AnswerHeaders = {}
  for (const { key, value } of scriptPolicyHeaders(process.env.NEXT_PUBLIC_SENTRY_DSN, decision.site.siteId, mode, FRAME_ANCESTORS_DIRECTIVE)) {
    out[key.toLowerCase()] = value
  }
  return out
}

/** Every answer of this request carries the gate's headers. */
function finish<T extends NextResponse>(response: T, headers: AnswerHeaders): T {
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value)
  return response
}

/**
 * The request headers a route sees: the edge secret, the site headers and the parked marker deleted
 * from the incoming request first (a visitor can never set one), the bot verdict computed.
 */
function forwardedHeaders(request: NextRequest, site: ServedSite | null): Headers {
  const headers = withSiteHeaders(request.headers, site)
  headers.delete(EDGE_HEADER)
  headers.delete(PARKED_HOST_HEADER)
  // TPL-F416-2: a visitor never sends its own visitor token; the server mints one per upstream call.
  headers.delete(VIEWER_HEADER)
  // Task 14 item 2 (dashboard-insights-phase-3-capture/plan.md, D7) --
  // compute the visitor bot verdict ONCE, here, where the inbound request
  // still carries the real user-agent. lib/api/client.ts relays the VERDICT
  // (never the raw UA) on the product read.
  headers.set(BOT_VERDICT_HEADER, computeBotVerdict(request.headers.get('user-agent')))
  return headers
}

export async function middleware(request: NextRequest) {
  // TPL-FORCED-500: the walk's one armed 500, shared mode only, with the header set every gate refusal
  // carries. Production never sets the file variable, so this reads nothing there (./lib/hosting/forced500.ts).
  if (takeForced500()) return finish(new NextResponse(null, { status: 500 }), { [SERVED_BY_HEADER]: SERVED_BY, 'cache-control': 'no-store' })
  // TPL-HELP-404: Next runs this middleware for paths outside the base path too, and hands them over
  // with no base taken off (`nextUrl.basePath` is then ''). A base path build (the help centre) serves
  // only under its base, so such a request passes through untouched and Next answers it 404, as it
  // did before the shared server; without this, the rewrite below would put it under the base and
  // serve the help pages at the root as well. Every other build has the empty base and skips this.
  if (SITE_BASE_PATH && request.nextUrl.basePath !== SITE_BASE_PATH) return NextResponse.next()
  const gateRequest = {
    method: request.method,
    pathname: request.nextUrl.pathname,
    search: request.nextUrl.search,
    edgeHeader: request.headers.get(EDGE_HEADER),
  }
  const decision =
    currentSiteMode() === 'fixed'
      ? await decideFixedGate(gateRequest, { fixedSite: readFixedServedSite })
      : await decideGate(gateRequest, {
          checkEdgeSecret,
          isPublicFile,
          resolve: (host) => getSiteResolver().resolve(host),
          log: (line) => console.log(line),
        })

  switch (decision.kind) {
    case 'static':
      return finish(NextResponse.next(), decision.headers)
    case 'answer': {
      // Next's middleware adapter reads a Location as an absolute URL, and answers a same-origin
      // one relative, so a viewer path (the trailing slash 308) goes out as `/about`. A viewer path
      // is the path without the base (Next takes `/help` off `nextUrl`), so it goes back under the
      // base here (TPL-HELP-404); an absolute location (the shared server's 301) is left as written.
      const { location, ...headers } = decision.headers
      const response = finish(new NextResponse(null, { status: decision.status }), headers)
      if (location) response.headers.set('location', new URL(sitePath(location), request.url).href)
      return response
    }
    case 'hostless':
      return finish(NextResponse.next({ request: { headers: forwardedHeaders(request, null) } }), decision.headers)
    case 'parked-page':
      // R-PARK 3.3: the holding page renders from the resolver answer for this host alone.
      return finish(
        NextResponse.rewrite(new URL(`/pk/${decision.host}`, request.url), {
          request: { headers: forwardedHeaders(request, null) },
        }),
        decision.headers,
      )
    case 'parked-subscribe': {
      // The parked branch of POST /api/subscribe (R-PARK 3.4): the host it signs up for is the
      // parked entry's canonical host, set here and nowhere else.
      const headers = forwardedHeaders(request, null)
      headers.set(PARKED_HOST_HEADER, decision.host)
      return finish(
        NextResponse.rewrite(new URL('/api/subscribe', request.url), { request: { headers } }),
        decision.headers,
      )
    }
    case 'parked-icon': {
      // TPL-3 (W1-D-B5): the root icon files link /icon and /apple-icon on the holding page too. A
      // parked host answers both with the static Vivreal mark from public/, the same bytes for every
      // parked host, with no site read; a mark that cannot be read is the parked 404 it was before.
      const mark = await readParkedMark()
      if (!mark) return finish(new NextResponse(null, { status: 404 }), { ...decision.headers, 'cache-control': 'no-store' })
      return finish(new NextResponse(mark, { status: 200, headers: PARKED_MARK_HEADERS }), decision.headers)
    }
    case 'site':
      return finish(await serveSite(request, decision.site, decision.viewerPath, siteRedirectOrigin(decision, request.nextUrl.origin)), {
        ...scriptPolicyFor(decision),
        ...decision.headers,
      })
  }
}

function neverAPageResponse() {
  return new NextResponse(NEVER_A_PAGE_BODY, {
    status: NEVER_A_PAGE_STATUS,
    headers: NEVER_A_PAGE_HEADERS,
  })
}

/** TPL-2 (D-W2-16): an address that cannot be decoded gets MK-WF-2's small page, still 404 and data-free. */
function unreadableAddressResponse() {
  return new NextResponse(unreadableAddressPage(sitePath('/')), {
    status: NEVER_A_PAGE_STATUS,
    headers: UNREADABLE_ADDRESS_HEADERS,
  })
}

/**
 * A legacy `*.php/.asp/.aspx/.jsp/.cgi` address. Before the probe 404 these
 * skipped middleware (`isSkippablePath`, a dot in the last segment) and
 * reached `[slug]/page.tsx` or `[slug]/[itemId]/page.tsx`, where
 * `resolveMissingItemRedirect` + `permanentRedirect(target)` answered 308 to
 * the bare target. This answers the same thing here: same lookup, same 308,
 * no query carried, because Site_Migrator's `buildRedirectMap` writes exactly
 * this shape (`{ from: '/about.php', to: '/about' }`) for a migrated legacy
 * site.
 *
 * Everything else is the probe 404, including a null map (cold fetch failed or
 * the upstream is down), so an outage still gives a probe 404 and never 5xx.
 * Two cases the page layer would have mishandled also 404: a target that
 * resolves back to the same path (the page layer looped), and a resolved
 * target on another origin (unreachable after `resolveMissingItemRedirect`,
 * checked against the real request as the 301 path below does).
 */
async function legacyExtensionResponse(viewer: URL, edgeSite: EdgeSite) {
  const { pathname } = viewer
  const siteMap = await getEdgeSiteMap(edgeSite)
  const target = siteMap ? resolveMissingItemRedirect(siteMap.redirects, pathname) : undefined
  if (!target || isSelfRedirectLoop(pathname, target)) {
    return neverAPageResponse()
  }

  // An authored target is a site path without the base; Next does not prefix
  // a middleware redirect, so `sitePath` does (F270, TP-7). The same-origin
  // check below runs on the resolved URL either way.
  const redirectUrl = new URL(sitePath(target), viewer)
  if (redirectUrl.origin !== viewer.origin) {
    return neverAPageResponse()
  }
  return NextResponse.redirect(redirectUrl, 308)
}

/**
 * A site host's request: today's guards, in their order, on the path the visitor asked for
 * (`viewer`, the `/_h/<host>` prefix taken off), with the edge site map and the frozen verdict of
 * this site. What would have been `NextResponse.next()` is now a rewrite: a page to
 * `/sr/<site>/<version>/<path>`, a root route (and a file of `public/`) to its own path, each with
 * the site's three request headers (T1).
 */
async function serveSite(request: NextRequest, site: ServedSite, viewerPath: string, redirectOrigin: string) {
  // The viewer's URL on the site's public origin (`siteRedirectOrigin`, TPL-PREVIEW-HOST), never naming
  // `/_h/`: every redirect below is built from it, and its same-origin checks compare against it. The
  // rewrites (`fallthrough`) stay on `request.url`, this server's own address.
  const viewer = new URL(`${viewerPath}${request.nextUrl.search}`, redirectOrigin)
  const credentials = await siteCredentials(site.siteId)
  // The edge map's own read carries this site's server token (its derived key), never a process value.
  // Site-server capacity T8: with the site's version, so the map reads the render's versioned path.
  const edgeSite: EdgeSite | null = credentials ? { siteId: site.siteId, apiKey: credentials.apiKey, meter: credentials.meter, version: site.version } : null
  const requestHeaders = forwardedHeaders(request, { siteId: site.siteId, version: site.version, host: site.host })
  const rewritePath = siteRewritePath(site, viewerPath, isPublicFile, request.nextUrl.search)
  // TPL-HELP-404: under a base path (the help centre's `/help`) Next's router matches a rewrite's
  // target only when it carries the base, and a target without it answers 404 before any route runs.
  // `viewerPath` comes from `nextUrl`, which Next hands over with the base taken off, so the target
  // goes back under the base here. The empty base (every other build) leaves it unchanged.
  const fallthrough = () =>
    NextResponse.rewrite(new URL(`${sitePath(rewritePath)}${request.nextUrl.search}`, request.url), {
      request: { headers: requestHeaders },
    })

  // Scanner probes (`/wp-admin/*`, `/.env`) can never be a page, so they get a
  // data-free 404 here, before the edge map fetch below and before the page
  // layer, which during an upstream outage would answer them 5xx. First on
  // purpose: nothing below can turn one into a page. See `neverAPagePath.ts`.
  const neverAPage = neverAPageReason(viewer.pathname)
  if (neverAPage === 'undecodable') return unreadableAddressResponse()
  if (neverAPage === 'probe') return neverAPageResponse()

  // `*.php` and friends are not a page either, but a migrated legacy site can
  // hold an authored redirect FROM one. Only these paths pay the edge map read
  // here; every other request reaches the existing read below unchanged.
  if (hasProbeExtension(viewer.pathname)) {
    return edgeSite ? legacyExtensionResponse(viewer, edgeSite) : neverAPageResponse()
  }

  // ISR migration Phase 1 -- upgrade the portal's `?vivreal_preview=<token>`
  // URL into a Next draft-mode session instead of injecting it as a request
  // header. Draft mode is readable without making a public render dynamic; a
  // request header is not. The `?vivreal_preview=` contract is deliberately
  // UNCHANGED: the same link the portal emits still starts a preview, it just
  // costs one extra 307 first. `/api/preview/enable` sets the token cookie that
  // client.ts relays to VR_Client_API as `x-vivreal-preview`.
  //
  // Loop safety: the redirect target has the preview param stripped
  // (resolvePreviewRedirectTarget), so the bounced-back request cannot land
  // here again. A malformed token skips the detour entirely.
  //
  // GET/HEAD only. A 307 preserves method and body, so redirecting a POST that
  // happened to carry the param would re-post it at /api/preview/enable.
  //
  // The URL is the viewer's (never `/_h/`), on the site's public origin on the
  // shared server (TPL-PREVIEW-HOST), so the visitor's browser goes back to the
  // address it asked for, never to this server's own listen address.
  const previewToken = viewer.searchParams.get(PREVIEW_QUERY_PARAM)
  if (
    (request.method === 'GET' || request.method === 'HEAD') &&
    isWellFormedPreviewToken(previewToken)
  ) {
    return NextResponse.redirect(
      new URL(buildPreviewEnableUrl(previewToken, `${viewer.pathname}${viewer.search}`), viewer),
      307,
    )
  }

  // isSkippablePath covers both: (a) Studio preview traffic -- must never be
  // redirected by a cached map -- and (b) non-document paths (`/_next/*`,
  // `/api/*`, extension-bearing paths), a cost optimisation only, since these
  // can never be an authored redirect's `from`. The cookie check carries (a)
  // forward for the whole preview session.
  //
  // Discovery batch 3.4: a DEMO site's response carries `X-Robots-Tag:
  // noindex, nofollow` on these paths too, read from the map WITHOUT waiting
  // for it: these paths never blocked on the map and must not start now.
  if (request.cookies.has(PREVIEW_TOKEN_COOKIE) || isSkippablePath(viewer)) {
    const response = fallthrough()
    if (stampsDemoRobotsHeader(viewer.pathname)) {
      applyDemoRobotsHeader(response.headers, peekEdgeSiteMap(edgeSite)?.isDemo)
    }
    return response
  }

  const { pathname } = viewer

  const siteMap = await getEdgeSiteMap(edgeSite)
  // Every response below this line is for a document path, so each one is
  // stamped when the site is a demo (discovery batch 3.4).
  const demoAware = <T extends NextResponse>(response: T): T => {
    applyDemoRobotsHeader(response.headers, siteMap?.isDemo)
    return response
  }

  // WHY MIDDLEWARE, and why the freeze is enforced HERE and nowhere else: three
  // independent stale-on-error layers (the data cache, Next's response cache,
  // CloudFront) each keep the last good answer, and middleware is the only layer
  // above all three whose response is not an ISR entry. See `frozenGate.ts`.
  // It sits AFTER the preview-cookie and `isSkippablePath` returns above, which
  // keeps the owner's preview, `/_next/*`, `/api/*`, robots.txt and sitemap.xml
  // working on a frozen site. `isSiteFrozen(site)` is a pure read of the verdict the
  // `getEdgeSiteMap()` call above refreshed for this site, and fails open.
  if (isSiteFrozen(edgeSite)) {
    return demoAware(
      new NextResponse(renderFrozenPage(), {
        status: FROZEN_STATUS,
        headers: FROZEN_HEADERS,
      }),
    )
  }

  if (!siteMap) {
    // Cold-and-in-flight, or the upstream fetch failed (fail-open by design
    // -- see edgeSiteMap.ts): the page layer decides.
    return fallthrough()
  }

  // NEVER shadow live content: middleware runs BEFORE the page layer that
  // normally enforces that ordering (src/lib/redirects.ts), so it has to be
  // re-established explicitly here.
  if (isLiveContentPath(pathname, siteMap.slugs)) {
    return demoAware(fallthrough())
  }

  // The composed resolveMissingItemRedirect(), the same helper every page-layer
  // call site uses, so all layers share one typeof/same-origin guard.
  const target = resolveMissingItemRedirect(siteMap.redirects, pathname)

  if (!target) {
    return demoAware(fallthrough())
  }

  // Loop guard: resolve at most one hop, never follow chains.
  if (isSelfRedirectLoop(pathname, target)) {
    return demoAware(fallthrough())
  }

  // Under the site's base path (F270, TP-7), as in `legacyExtensionResponse`.
  const redirectUrl = new URL(sitePath(target), viewer)

  // AUTHORITATIVE same-origin check on the RESOLVED URL the parser produced,
  // not the raw `target` string (an authored `to` is untrusted content).
  if (redirectUrl.origin !== viewer.origin) {
    return demoAware(fallthrough())
  }

  // publicSearch drops `_rsc`, so a router cache key can never ride a 301
  // Location (design-templates-router-header-strip, 2026-10-18).
  redirectUrl.search = publicSearch(viewer)
  return demoAware(NextResponse.redirect(redirectUrl, 301))
}
