/**
 * The shared server's front gate (release E, hosting design 6.1, 6.3 and 6.6 boundaries 1 to 3; plan
 * 7.2 and delta 5's TPL-ORIGIN-AUTH). Pure: every source is injected, so `node --test` drives the whole
 * decision; `src/middleware.ts` wires the real sources and runs today's guards on a site answer.
 *
 * Shared mode, in order, each decided before the next runs:
 *  1. `/_next/static/*` and the files of `public/` pass with no check: the same build bytes for every
 *     site. Only the bare path: under `/_h/<host>` a public file is a host's request, checked as any.
 *  2. The edge secret, on every other path: `x-vivreal-edge` must equal the secret, else 403
 *     `no-store` (the function URL takes no other admission: auth type NONE, no origin access control,
 *     DROP-AMPLIFY-ORIGIN). A secret this server cannot read is 503 `no-store`: fail closed.
 *  3. The host, from `/_h/<host>` only (plan 7.2). A viewer path under an internal prefix (`/_h/`,
 *     `/sr/`, `/pk/`) is 400; a request with no `/_h/` is the image optimiser's `/_next/*` (no site),
 *     else 404.
 *  4. The resolution: unknown 404 with noindex, unavailable 503, a redirect 301 to the canonical
 *     address, parked per R-PARK 3.3 (the holding page at `/`, the parked signup, the static mark at
 *     `/icon` and `/apple-icon` (TPL-3), 404 for the rest),
 *     else the site.
 *
 * Fixed mode (the two front-door builds): no host is ever read from the path and no resolver is called;
 * a viewer path under an internal prefix answers 404, anything else is the one fixed site.
 *
 * Every shared answer carries `x-vivreal-served-by: shared` (plan 7.2), and every page answer of a site
 * its `SITE_MARKER_HEADER` (SITE-MARKER-HEADER). A site answer carries that site's
 * script policy (the resolver's `scriptPolicy`), and a picture route its sandbox, set on the viewer
 * path, because next.config's own picture rule matches the path as it reached the server.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { publicSearch } from '../redirects.ts';
import { FRAME_ANCESTORS_DIRECTIVE, IMAGE_CONTENT_SECURITY_POLICY, IMAGE_ROUTE_SOURCES } from '../securityHeaders.ts';
import { trimEndSlashes } from '../trimSlashes.ts';
import { normalizeHost } from './fleetAnswer.ts';
import type { Resolution, SiteResolution } from './resolverCore.ts';

export const EDGE_HEADER = 'x-vivreal-edge';
export const SERVED_BY_HEADER = 'x-vivreal-served-by';
export const SERVED_BY = 'shared';
export const ROBOTS_HEADER = 'x-robots-tag';
/**
 * SITE-MARKER-HEADER (release E, hq's "Site marker contract"): every page answer of a site on the shared
 * server names that site, from the gate's own resolution of this request's host, never from anything
 * the page draws. hq's canary and cross-tenant probe read it with `x-vivreal-served-by: shared`. Root
 * routes (APIs, pictures, feeds, the sitemap) and files carry none. The same name as the request header
 * the middleware stamps for root routes (`SITE_ID_HEADER`); this is the RESPONSE header.
 */
export const SITE_MARKER_HEADER = 'x-vivreal-site-id';
export const NOINDEX = 'noindex, nofollow';
/** Set by the middleware on a parked host's `POST /api/subscribe` (every incoming copy deleted): its canonical host. */
export const PARKED_HOST_HEADER = 'x-vivreal-parked-host';
export const SUBSCRIBE_PATH = '/api/subscribe';
/**
 * TPL-3 (release E walk, W1-D-B5): the two icon paths the root icon files link on every page, the
 * parked holding page included. A parked host answers them with the static Vivreal mark
 * (`src/lib/parked/parkedMark.ts`), never the site's icon and never a site read.
 */
export const PARKED_ICON_PATHS: ReadonlySet<string> = new Set(['/icon', '/apple-icon']);

const HOST_PREFIX = '/_h/';
const INTERNAL_PREFIXES = ['/_h', '/sr', '/pk'] as const;

/**
 * The first path segments a root route answers (design 6.3), served at the root with the site headers
 * rather than under `/sr/`. `gate.test.ts` pins this set to the app directory, so a new root route
 * cannot be left out.
 */
export const ROOT_ROUTE_SEGMENTS: ReadonlySet<string> = new Set([
  '.well-known',
  '_next',
  'api',
  'apple-icon',
  'brand',
  'favicon.ico',
  'feeds',
  'icon',
  'img',
  'llms.txt',
  'mcp',
  'og',
  'robots.txt',
  'sitemap.xml',
  'sitemaps',
]);

/** The IndexNow key file, which next.config's `KEY_FILE_REWRITE` answers from `/api/indexnow/key/`. */
const INDEXNOW_KEY_FILE = /^\/[0-9a-f]{32}\.txt$/;

export type EdgeCheck = 'ok' | 'mismatch' | 'unavailable';
export type AnswerHeaders = Record<string, string>;

/** The site a request is served for, in either mode: the fields the rewrite and the guards need. */
export interface ServedSite {
  siteId: string;
  version: string;
  /** The host the request came in on (shared), or the fixed site's marker host (fixed). */
  host: string;
}

export interface GateRequest {
  method: string;
  /** The path as it reached this server (`/_h/<host>/...` from the edge on the shared server). */
  pathname: string;
  /** `?...` or ''. */
  search: string;
  /** The `x-vivreal-edge` value, or null. */
  edgeHeader: string | null;
}

export interface GateDeps {
  checkEdgeSecret: (presented: string | null) => Promise<EdgeCheck>;
  /** True for a file of `public/` at exactly this path. */
  isPublicFile: (pathname: string) => boolean;
  resolve: (host: string) => Promise<Resolution>;
  /** One log line per answer that names it (`UNKNOWN_HOST_EVENT`); the origin stack counts it. */
  log: (line: string) => void;
}

/**
 * The line an unknown host's 404 writes, the origin stack's metric filter source (alarm
 * `vivreal-sites-unknown-host-spike`, plan 9.3 row 3). It names no host: a scanner's made-up names
 * are not worth a log byte each, and the count is the signal.
 */
export const UNKNOWN_HOST_EVENT = 'site.host.unknown';

export type GateDecision =
  /** No check and no site: serve it as built. */
  | { kind: 'static'; headers: AnswerHeaders }
  /** The gate's own answer: a refusal or a redirect. */
  | { kind: 'answer'; status: number; headers: AnswerHeaders }
  /** `/_next/*` with the secret and no host (the image optimiser): no site. */
  | { kind: 'hostless'; headers: AnswerHeaders }
  /** A parked host's holding page: rewrite to `/pk/<host>`. */
  | { kind: 'parked-page'; host: string; headers: AnswerHeaders }
  /** A parked host's `POST /api/subscribe`: the parked branch, told the host by `PARKED_HOST_HEADER`. */
  | { kind: 'parked-subscribe'; host: string; headers: AnswerHeaders }
  /** A parked host's read of `/icon` or `/apple-icon` (TPL-3): the static Vivreal mark, no site read. */
  | { kind: 'parked-icon'; headers: AnswerHeaders }
  /** A site: today's guards, then a rewrite. `viewerPath` is what the visitor asked for. */
  | { kind: 'site'; site: ServedSite; resolution: SiteResolution | null; viewerPath: string; headers: AnswerHeaders };

/** Constant-time comparison of two secrets of any lengths (both hashed first, so length leaks nothing). */
export function secretsEqual(presented: string, expected: string): boolean {
  const a = createHash('sha256').update(presented, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

/** `/_h/<host>/<rest>` split into its host and the viewer path; null when the path is not one. */
export function splitHostPath(pathname: string): { rawHost: string; viewerPath: string } | null {
  if (!pathname.startsWith(HOST_PREFIX)) return null;
  const after = pathname.slice(HOST_PREFIX.length);
  const slash = after.indexOf('/');
  const rawHost = slash === -1 ? after : after.slice(0, slash);
  const viewerPath = slash === -1 ? '/' : after.slice(slash);
  return { rawHost, viewerPath };
}

/** True for a path under one of the internal prefixes (the prefix itself included). */
export function isInternalPath(pathname: string): boolean {
  return INTERNAL_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/** True when a root route answers this viewer path (or a file of `public/` does). */
export function isRootPath(viewerPath: string, isPublicFile: (pathname: string) => boolean): boolean {
  const first = viewerPath.split('/')[1] ?? '';
  return ROOT_ROUTE_SEGMENTS.has(first) || INDEXNOW_KEY_FILE.test(viewerPath) || isPublicFile(viewerPath);
}

/**
 * The per-request twin of the `[slug]` and `[slug]/[itemId]` pages (TPL-F794). Those pages are ISR,
 * and Next answers 500 for an ISR render that reads the address query ("Page changed from static to
 * dynamic at runtime", `next/dist/build/templates/app-page-runtime.js`), so a request that carries a
 * query is rendered by the twin, which is `force-dynamic` and reads it: a search, a shop's filters
 * and a schedule view hold on every render, a new site version included. `~` is outside the page
 * slug alphabet, so no page's address is ever taken for the twin.
 */
export const QUERY_TWIN_SEGMENT = '~q';

/**
 * The key this server's own handler adds when a stored page's list could not load and the page is rendered again, per
 * request, so the visitor sees its notice (`scripts/origin-serve.cjs`, TPL-ISR-LIST-500). The home page reads no query,
 * so this key alone gives it a twin.
 */
export const RENDER_AGAIN_KEY = 'vr-again';

/** Page segments beside `[slug]` under `/sr/<site>/<version>`, each its own route (never twinned). */
const NAMED_PAGE_SEGMENTS: ReadonlySet<string> = new Set(['book', 'booking', 'domains']);

/**
 * Ad and social tracking tags (F-TPL-7, TPL-TRACKING-PARAMS-CACHED). No page reads them, so a link that
 * carries only these is served the cached ISR page: an ad or a shared post must not send every
 * visitor to a per-request render. Matched without case.
 */
const TRACKING_QUERY_KEYS: ReadonlySet<string> = new Set([
  'gclid', 'gclsrc', 'gbraid', 'wbraid', 'dclid', 'fbclid', 'msclkid', 'mc_cid', 'mc_eid', 'ref',
  'igshid', 'igsh', 'ttclid', 'twclid', 'li_fat_id', 'yclid', 'srsltid', '_gl',
]);
const TRACKING_QUERY_PREFIX = 'utm_';

function isTrackingQueryKey(key: string): boolean {
  const lower = key.toLowerCase();
  return lower.startsWith(TRACKING_QUERY_PREFIX) || TRACKING_QUERY_KEYS.has(lower);
}

/**
 * True when the query holds a key a page may read. The pages read `search`, `sort`, `view`, every
 * `f_<facet>` and the lookup page's search key, which the page itself names (`lookupParamOf`, any
 * authored word, `q` by default), so the gate cannot list the read keys: every key that is not a
 * tracking tag counts. Erring that way costs a render; the other way would answer a search with the
 * whole unfiltered list.
 */
function carriesPageQuery(search: string): boolean {
  const query = new URLSearchParams(publicSearch(new URL(`http://gate.invalid${search}`)));
  for (const key of query.keys()) {
    if (!isTrackingQueryKey(key)) return true;
  }
  return false;
}

function takesQueryTwin(viewerPath: string, search: string): boolean {
  if (!carriesPageQuery(search)) return false;
  const segments = viewerPath.split('/').filter(Boolean);
  if (segments.length === 0) return new URLSearchParams(search).has(RENDER_AGAIN_KEY);
  return segments.length >= 1 && segments.length <= 2 && !NAMED_PAGE_SEGMENTS.has(segments[0]);
}

/**
 * The path a site's request is served from: a root route at the root, a page under
 * `/sr/<site>/<version>`, and a `[slug]` or `[slug]/[itemId]` page whose query holds a key a page may
 * read under that page's per-request twin (`QUERY_TWIN_SEGMENT`); tracking tags alone stay on the
 * cached page (F-TPL-7).
 */
export function siteRewritePath(
  site: { siteId: string; version: string },
  viewerPath: string,
  isPublicFile: (pathname: string) => boolean,
  search: string,
): string {
  if (isRootPath(viewerPath, isPublicFile)) return viewerPath;
  const twin = takesQueryTwin(viewerPath, search) ? `/${QUERY_TWIN_SEGMENT}` : '';
  return `/sr/${site.siteId}/${site.version}${twin}${viewerPath === '/' ? '' : viewerPath}`;
}

/** True for a picture route (`/img/*`, `/brand/logo`, `/og/*`, next.config's IMAGE_ROUTE_SOURCES). */
export function isImageRoutePath(viewerPath: string): boolean {
  return IMAGE_ROUTE_SOURCES.some((source) => {
    if (!source.endsWith('/:path*')) return viewerPath === source;
    const prefix = source.slice(0, -'/:path*'.length);
    return viewerPath === prefix || viewerPath.startsWith(`${prefix}/`);
  });
}

function refusal(status: number, headers: AnswerHeaders, extra: AnswerHeaders = {}): GateDecision {
  return { kind: 'answer', status, headers: { ...headers, 'cache-control': 'no-store', ...extra } };
}

/** Next's own trailing slash redirect is off (it would answer the internal path), so the gate answers it, relative. */
function trailingSlashRedirect(viewerPath: string, search: string, headers: AnswerHeaders): GateDecision | null {
  if (viewerPath === '/' || !viewerPath.endsWith('/')) return null;
  const trimmed = trimEndSlashes(viewerPath) || '/';
  return refusal(308, headers, { location: `${trimmed}${search}` });
}

/**
 * TPL-PREVIEW-HOST: the origin a site answer's own redirects are built on (the preview 307, an authored
 * 301, a legacy 308). On the shared server it is the site's public address, `https://<host>`, from the
 * host this gate resolved out of `/_h/<host>` behind the edge secret, so only a host the resolver
 * answered as a site. The server's own URL names its listen address, which Next normalises to
 * `localhost:8080` in `nextUrl` and then leaves absolute in a Location, so every preview link went to
 * localhost. No request header (`Host`, `X-Forwarded-Host`) is read for it. A front door (no
 * resolution) keeps the request's own origin, which Next answers relative there.
 */
export function siteRedirectOrigin(decision: Extract<GateDecision, { kind: 'site' }>, requestOrigin: string): string {
  return decision.resolution ? `https://${decision.site.host}` : requestOrigin;
}

/** A picture route keeps its sandbox over every other policy. */
function siteHeaders(viewerPath: string, headers: AnswerHeaders): AnswerHeaders {
  if (!isImageRoutePath(viewerPath)) return headers;
  return { ...headers, 'content-security-policy': `${IMAGE_CONTENT_SECURITY_POLICY}; ${FRAME_ANCESTORS_DIRECTIVE}` };
}

export async function decideGate(req: GateRequest, deps: GateDeps): Promise<GateDecision> {
  const base: AnswerHeaders = { [SERVED_BY_HEADER]: SERVED_BY };

  // 1. The same build bytes for every site: no check.
  if (req.pathname.startsWith('/_next/static/') || deps.isPublicFile(req.pathname)) {
    return { kind: 'static', headers: base };
  }

  // 2. The edge secret, before anything else on every other path (TPL-ORIGIN-AUTH).
  const edge = await deps.checkEdgeSecret(req.edgeHeader);
  if (edge === 'unavailable') return refusal(503, base);
  if (edge !== 'ok') return refusal(403, base);

  // 3. The host, from `/_h/<host>` only.
  const split = splitHostPath(req.pathname);
  if (!split) {
    if (isInternalPath(req.pathname)) return refusal(400, base);
    if (req.pathname.startsWith('/_next/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return refusal(405, base, { allow: 'GET, HEAD' });
      return { kind: 'hostless', headers: base };
    }
    return refusal(404, base);
  }
  const { viewerPath } = split;
  if (isInternalPath(viewerPath)) return refusal(400, base);
  const host = normalizeHost(split.rawHost);
  if (!host) return refusal(404, { ...base, [ROBOTS_HEADER]: NOINDEX });
  const isRead = req.method === 'GET' || req.method === 'HEAD';

  // 4. The resolution.
  const resolution = await deps.resolve(host);
  switch (resolution.kind) {
    case 'unknown':
      deps.log(JSON.stringify({ event: UNKNOWN_HOST_EVENT }));
      return refusal(404, { ...base, [ROBOTS_HEADER]: NOINDEX });
    case 'unavailable':
      return refusal(503, base, { 'retry-after': '30' });
    case 'redirect': {
      const search = publicSearch(new URL(`http://gate.invalid${req.search}`));
      // The location is an origin, or an origin with the site's authored canonical path; the request path follows it.
      const hasPath = new URL(resolution.location).pathname !== '/';
      const path = viewerPath === '/' ? (hasPath ? '' : '/') : viewerPath;
      return refusal(301, base, { location: `${resolution.location}${path}${search}` });
    }
    case 'parked': {
      const parkedHeaders = { ...base, [ROBOTS_HEADER]: NOINDEX };
      if (isRead && viewerPath === '/') return { kind: 'parked-page', host: resolution.canonicalHost, headers: parkedHeaders };
      if (isRead && PARKED_ICON_PATHS.has(viewerPath)) return { kind: 'parked-icon', headers: parkedHeaders };
      if (req.method === 'POST' && viewerPath === SUBSCRIBE_PATH) {
        return { kind: 'parked-subscribe', host: resolution.canonicalHost, headers: { ...parkedHeaders, 'cache-control': 'no-store' } };
      }
      // Every other path and method on a parked host, before any site route runs (R-PARK 3.3).
      return refusal(404, parkedHeaders);
    }
    case 'site': {
      const slash = trailingSlashRedirect(viewerPath, req.search, base);
      if (slash) return slash;
      const marker: AnswerHeaders = isRootPath(viewerPath, deps.isPublicFile) ? {} : { [SITE_MARKER_HEADER]: resolution.siteId };
      return {
        kind: 'site',
        site: { siteId: resolution.siteId, version: resolution.version, host },
        resolution,
        viewerPath,
        headers: { ...siteHeaders(viewerPath, base), ...marker },
      };
    }
  }
}

export interface FixedGateDeps {
  /** The fixed site and its current version, or null when the build holds no site. */
  fixedSite: () => Promise<ServedSite | null>;
}

/** The front-door builds' gate: never a host from the path, never the resolver; internal prefixes 404. */
export async function decideFixedGate(req: GateRequest, deps: FixedGateDeps): Promise<GateDecision> {
  if (isInternalPath(req.pathname)) return refusal(404, {});
  const site = await deps.fixedSite();
  if (!site) return refusal(503, {}, { 'retry-after': '30' });
  const slash = trailingSlashRedirect(req.pathname, req.search, {});
  if (slash) return slash;
  return { kind: 'site', site, resolution: null, viewerPath: req.pathname, headers: siteHeaders(req.pathname, {}) };
}
