/**
 * The one site context's pure half (R-SPIKE-SERVER T1, design 1.3 and 2.5). One server serves many
 * sites, so no code reads a process-wide `SITE_ID` or `API_KEY`: a render's site comes from its
 * route params (`/sr/[site]/[v]`), and a root route's or API route's from three request headers the
 * middleware sets after deleting any incoming copy. Pure (no Next import), so `node --test` reaches it;
 * ./currentSite.ts is the server half.
 */

export const SITE_ID_HEADER = 'x-vivreal-site-id';
export const SITE_VERSION_HEADER = 'x-vivreal-site-version';
export const SITE_HOST_HEADER = 'x-vivreal-site-host';
export const SITE_CONTEXT_HEADERS = [SITE_ID_HEADER, SITE_VERSION_HEADER, SITE_HOST_HEADER] as const;

export interface CurrentSite {
  siteId: string;
  /** The site version token (`[v]`, epoch milliseconds of the site's `updatedAt`, `0` for none). */
  version: string;
  /** The host the request came in on: set for root and API routes, null for a page render (its params carry no host). */
  host: string | null;
}

const SITE_ID = /^[0-9a-f]{24}$/i;
const VERSION = /^\d{1,16}$/;
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The site of a `/sr/[site]/[v]` render, or null when the params are not one (the caller answers 404). */
export function parseSiteParams(params: { site?: unknown; v?: unknown } | null | undefined): CurrentSite | null {
  const siteId = typeof params?.site === 'string' ? params.site.toLowerCase() : '';
  const version = typeof params?.v === 'string' ? params.v : '';
  if (!SITE_ID.test(siteId) || !VERSION.test(version)) return null;
  return { siteId, version, host: null };
}

/** The site the middleware stamped on this request, or null when there is none or any part is malformed. */
export function readSiteHeaders(headers: { get(name: string): string | null }): CurrentSite | null {
  const siteId = (headers.get(SITE_ID_HEADER) ?? '').toLowerCase();
  const version = headers.get(SITE_VERSION_HEADER) ?? '';
  const host = (headers.get(SITE_HOST_HEADER) ?? '').toLowerCase();
  if (!SITE_ID.test(siteId) || !VERSION.test(version) || !HOST.test(host)) return null;
  return { siteId, version, host };
}

/**
 * The request headers the middleware forwards: every incoming copy of the three deleted first (a
 * visitor can never choose the site), then this request's site when it has one.
 */
export function withSiteHeaders(incoming: Headers, site: { siteId: string; version: string; host: string } | null): Headers {
  const out = new Headers(incoming);
  for (const name of SITE_CONTEXT_HEADERS) out.delete(name);
  if (site) {
    out.set(SITE_ID_HEADER, site.siteId);
    out.set(SITE_VERSION_HEADER, site.version);
    out.set(SITE_HOST_HEADER, site.host);
  }
  return out;
}
