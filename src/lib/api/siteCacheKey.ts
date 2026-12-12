/**
 * The keys a VR_Client_API read is held under (Release E (hosting design 6.3)). One server serves
 * many sites, and a read's path does not always name its site (an integration read,
 * `/tenant/integrationObjects?type=instagram`, carries only the key), so a key of the path alone
 * would hand one site's answer to another. Both keys are built here and nowhere else.
 */

/** The data cache key: `['vr-client-api', siteId, version, path]`. */
export function dataCacheKey(siteId: string, version: string, path: string): string[] {
  return ['vr-client-api', siteId, version, path];
}

/** The failure memo's and the in-flight join's key: one site's read of `readKey` only. */
export function siteReadKey(siteId: string, readKey: string): string {
  return `${siteId}|${readKey}`;
}

/** The three content reads that carry the site version (plan 7.2 "Content read version"). */
const CONTENT_READ_PATHS: ReadonlySet<string> = new Set(['/tenant/siteDetails', '/tenant/collectionObjects', '/tenant/integrationObjects']);

/**
 * `path` with `v=<version>` when it is a content read (siteDetails, collectionObjects,
 * integrationObjects) and carries no `v` of its own (plan 7.2, hosting design 6.4): the Client API's
 * 60 s cache then never hands an old answer to a new version. `version` is the `[v]` token (epoch
 * milliseconds); `0` (a site with no version) or anything unreadable adds nothing.
 */
export function contentReadPath(path: string, version: string): string {
  const ms = /^\d{1,16}$/.test(version) ? Number(version) : 0;
  if (!ms) return path;
  const url = new URL(path, 'http://client.invalid');
  if (!CONTENT_READ_PATHS.has(url.pathname) || url.searchParams.has('v')) return path;
  return `${path}${path.includes('?') ? '&' : '?'}v=${encodeURIComponent(new Date(ms).toISOString())}`;
}
