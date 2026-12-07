/**
 * The keys a VR_Client_API read is held under (R-SPIKE-SERVER T6, design 1.3 T6). One server serves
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
