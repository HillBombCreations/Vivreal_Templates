/**
 * The spike server's front gate (R-SPIKE-SERVER T4; design 1.3 T4, 2.5, 3.1 to 3.3). Pure: every
 * source is injected, so `node --test` drives the whole decision; `src/middleware.ts` wires the
 * real sources and runs today's guards on a site answer.
 *
 * In order, each decided before the next runs:
 *  1. `/_next/static/*` and the files of `public/` pass with no check: the same build bytes for
 *     every site (design 3.3). Only the bare path: under `/_h/<host>` a public file is a host's
 *     request and is checked like any other.
 *  2. The edge secret, on every other path (B2): `x-vivreal-edge` must equal the secret, else 403
 *     `no-store`. A secret this server cannot read is 503 `no-store`: fail closed.
 *  3. The host, from `/_h/<host>` only (design 2.5). A viewer path under an internal prefix
 *     (`/_h/`, `/sr/`, `/pk/`) that this gate did not write is 400, as v2's router answers it; a
 *     request with no `/_h/` is the image optimiser's `/_next/*` (no site), else 404.
 *  4. Writes on a `spike-*` host: 405 to anything but GET or HEAD, decided from the host, before
 *     any resolution and so before any Client call (B3). The one exception is `POST /api/subscribe`
 *     on a host the map holds as parked (read from the map alone).
 *  5. The resolution (T11): unknown 404 with noindex, unavailable 503, `www` or a non-canonical
 *     host 301, parked per R-PARK 3.3's table, else a site.
 *
 * Answer headers, decided from the host, never the map (design 3): `x-vivreal-served-by: shared`
 * on every answer; on a `spike-*` host `x-vivreal-spike: <build>` and `X-Robots-Tag: noindex,
 * nofollow`; on any other host a site entry's `Content-Security-Policy*` headers, with any
 * `report-uri` or `report-to` directive dropped (fix pass B7: either would send real visitors'
 * reports to Sentry). A parked answer carries noindex on any host (R-PARK 3.3).
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { publicSearch } from '../redirects.ts';
import { FRAME_ANCESTORS_DIRECTIVE, IMAGE_CONTENT_SECURITY_POLICY, IMAGE_ROUTE_SOURCES } from '../securityHeaders.ts';
import { isSpikeHost, normalizeHost } from './hostMap.ts';
import type { SpikeResolution } from './resolverCore.ts';

export const EDGE_HEADER = 'x-vivreal-edge';
export const SERVED_BY_HEADER = 'x-vivreal-served-by';
export const SERVED_BY = 'shared';
export const SPIKE_BUILD_HEADER = 'x-vivreal-spike';
export const ROBOTS_HEADER = 'x-robots-tag';
export const NOINDEX = 'noindex, nofollow';
/** Set by the middleware on a parked host's `POST /api/subscribe` (every incoming copy deleted): its canonical host. */
export const PARKED_HOST_HEADER = 'x-vivreal-parked-host';
export const SUBSCRIBE_PATH = '/api/subscribe';

const HOST_PREFIX = '/_h/';
const INTERNAL_PREFIXES = ['/_h', '/sr', '/pk'] as const;

/**
 * The first path segments a root route answers (design 1.3 T3), served at the root with the site
 * headers rather than under `/sr/`. `gate.test.ts` pins this set to the app directory, so a new
 * root route cannot be left out.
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
export type SiteResolution = Extract<SpikeResolution, { kind: 'site' }>;
export type AnswerHeaders = Record<string, string>;

export interface GateRequest {
  method: string;
  /** The path as it reached this server (`/_h/<host>/...` from the edge). */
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
  resolve: (host: string) => Promise<SpikeResolution>;
  /** Whether the map holds `host` as a parked canonical host (the map alone: no Client call). */
  isParked: (host: string) => Promise<boolean>;
  /** The `x-vivreal-spike` value, `server-<short sha>`. */
  buildLabel: string;
}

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
  /** A site host: today's guards, then a rewrite. `viewerPath` is what the visitor asked for. */
  | { kind: 'site'; site: SiteResolution; viewerPath: string; headers: AnswerHeaders };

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

/** The path a site host's request is served from: a root route at the root, a page under `/sr/<site>/<version>`. */
export function siteRewritePath(site: { siteId: string; version: string }, viewerPath: string, isPublicFile: (pathname: string) => boolean): string {
  if (isRootPath(viewerPath, isPublicFile)) return viewerPath;
  return `/sr/${site.siteId}/${site.version}${viewerPath === '/' ? '' : viewerPath}`;
}

const CSP_DROPPED_DIRECTIVES = new Set(['report-uri', 'report-to']);

/** A policy with its `report-uri` and `report-to` directives dropped. */
export function withoutReporting(policy: string): string {
  return policy
    .split(';')
    .map((directive) => directive.trim())
    .filter((directive) => directive && !CSP_DROPPED_DIRECTIVES.has(directive.split(/\s+/)[0].toLowerCase()))
    .join('; ');
}

/**
 * True for a picture route (`/img/*`, `/brand/logo`, `/og/*`, next.config's IMAGE_ROUTE_SOURCES).
 * next.config's rule that gives them their sandbox matches the path as it reached this server, and
 * that path is now `/_h/<host>/...`, so the site-wide frame rule would replace their own sandbox
 * (the L-C-04 trap; measured on the run 2 local proof: `/brand/logo` on spike-a carried the frame
 * rule alone). The gate sets the sandbox on the viewer path instead; a middleware header wins over
 * a config one (same proof, N3 (d)).
 */
export function isImageRoutePath(viewerPath: string): boolean {
  return IMAGE_ROUTE_SOURCES.some((source) => {
    if (!source.endsWith('/:path*')) return viewerPath === source;
    const prefix = source.slice(0, -'/:path*'.length);
    return viewerPath === prefix || viewerPath.startsWith(`${prefix}/`);
  });
}

/** The answer headers every response for `host` carries (null: the host is not known). */
export function answerHeadersFor(host: string | null, buildLabel: string): AnswerHeaders {
  const headers: AnswerHeaders = { [SERVED_BY_HEADER]: SERVED_BY };
  if (host && isSpikeHost(host)) {
    headers[SPIKE_BUILD_HEADER] = buildLabel;
    headers[ROBOTS_HEADER] = NOINDEX;
  }
  return headers;
}

function refusal(status: number, headers: AnswerHeaders, extra: AnswerHeaders = {}): GateDecision {
  return { kind: 'answer', status, headers: { ...headers, 'cache-control': 'no-store', ...extra } };
}

export async function decideGate(req: GateRequest, deps: GateDeps): Promise<GateDecision> {
  // The host only decides the answer headers here; access is decided below, after the secret.
  const split = splitHostPath(req.pathname);
  const headerHost = split ? normalizeHost(split.rawHost) : null;
  const base = answerHeadersFor(headerHost, deps.buildLabel);

  // 1. The same build bytes for every site: no check (design 3.3).
  if (req.pathname.startsWith('/_next/static/') || deps.isPublicFile(req.pathname)) {
    return { kind: 'static', headers: base };
  }

  // 2. The edge secret, before anything else on every other path (B2).
  const edge = await deps.checkEdgeSecret(req.edgeHeader);
  if (edge === 'unavailable') return refusal(503, base);
  if (edge !== 'ok') return refusal(403, base);

  // 3. The host, from `/_h/<host>` only.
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
  const host = headerHost;
  if (!host) return refusal(404, { ...base, [ROBOTS_HEADER]: NOINDEX });
  const spikeHost = isSpikeHost(host);
  const isRead = req.method === 'GET' || req.method === 'HEAD';
  const isSubscribePost = req.method === 'POST' && viewerPath === SUBSCRIBE_PATH;

  // 4. Writes on a spike host, from the host, before any resolution (B3). Only a parked entry's
  // subscribe goes on, and whether the entry is parked is read from the map alone, so a refused
  // write makes no Client call.
  if (spikeHost && !isRead && !(isSubscribePost && (await deps.isParked(host)))) {
    return refusal(405, base, { allow: 'GET, HEAD' });
  }

  // 5. The resolution.
  const resolution = await deps.resolve(host);
  switch (resolution.kind) {
    case 'unknown':
      return refusal(404, { ...base, [ROBOTS_HEADER]: NOINDEX });
    case 'unavailable':
      return refusal(503, base, { 'retry-after': '30' });
    case 'redirect': {
      const search = publicSearch(new URL(`http://gate.invalid${req.search}`));
      return refusal(301, base, { location: `${resolution.location}${viewerPath}${search}` });
    }
    case 'parked': {
      const parkedHeaders = { ...base, [ROBOTS_HEADER]: NOINDEX };
      if (isRead && viewerPath === '/') return { kind: 'parked-page', host: resolution.canonicalHost, headers: parkedHeaders };
      if (isSubscribePost) return { kind: 'parked-subscribe', host: resolution.canonicalHost, headers: { ...parkedHeaders, 'cache-control': 'no-store' } };
      // Every other path and method on a parked host, before any site route runs (R-PARK 3.3).
      return refusal(404, parkedHeaders);
    }
    case 'site': {
      // A spike site host takes no write at all; only a parked entry's subscribe is served (B3).
      if (spikeHost && !isRead) return refusal(405, base, { allow: 'GET, HEAD' });
      // Next's own trailing slash redirect is off (it would answer `/_h/<host>` to the viewer), so
      // the gate answers it on the viewer path, relative, as Next would.
      if (viewerPath !== '/' && viewerPath.endsWith('/')) {
        const trimmed = viewerPath.replace(/\/+$/, '') || '/';
        return refusal(308, base, { location: `${trimmed}${req.search}` });
      }
      const headers: AnswerHeaders = { ...base };
      if (!spikeHost && resolution.csp) {
        for (const [name, value] of Object.entries(resolution.csp)) headers[name.toLowerCase()] = withoutReporting(value);
      }
      // A picture route keeps its sandbox on every host, over the entry's policy and the frame rule.
      if (isImageRoutePath(viewerPath)) headers['content-security-policy'] = `${IMAGE_CONTENT_SECURITY_POLICY}; ${FRAME_ANCESTORS_DIRECTIVE}`;
      return { kind: 'site', site: resolution, viewerPath, headers };
    }
  }
}
