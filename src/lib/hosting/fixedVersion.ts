/**
 * The fixed site's version (release E, hosting design 6.3 and 6.4), for the two front-door builds:
 * their pages live under `/sr/<site>/<version>` like every other site's, so a save gives them a new
 * cache key too. Read from the Client API's version route with the fixed site's own key, held about
 * 5 s; on a failed read the last good one for at most 15 minutes, then `0` (the page still renders,
 * under the no-version key). Pure core plus a lazily wired reader, so `node --test` reaches the core.
 */
import { versionToken } from './fleetAnswer.ts';
import type { ServedSite } from './gate.ts';

export const FIXED_VERSION_TTL_MS = 5_000;
export const FIXED_VERSION_LAST_KNOWN_MS = 15 * 60_000;

/** The host a fixed site's request headers name: the build serves one site and reads no host. */
export const FIXED_SITE_HOST = 'fixed.site.invalid';

export interface FixedVersionDeps {
  site: () => { siteId: string; apiKey: string } | null;
  readVersion: (siteId: string, apiKey: string) => Promise<string | null>;
  now: () => number;
  log: (line: string) => void;
}

export function createFixedSiteReader(deps: FixedVersionDeps): () => Promise<ServedSite | null> {
  let held: { value: string; at: number } | null = null;
  let inFlight: Promise<void> | null = null;
  return async () => {
    const site = deps.site();
    if (!site) return null;
    if (!held || deps.now() - held.at >= FIXED_VERSION_TTL_MS) {
      inFlight ??= (async () => {
        try {
          held = { value: versionToken(await deps.readVersion(site.siteId, site.apiKey)), at: deps.now() };
        } catch (err) {
          deps.log(`[fixedSite] version read failed (${err instanceof Error ? err.name : typeof err})`);
        } finally {
          inFlight = null;
        }
      })();
      await inFlight;
    }
    const version = held && deps.now() - held.at < FIXED_VERSION_LAST_KNOWN_MS ? held.value : '0';
    return { siteId: site.siteId, version, host: FIXED_SITE_HOST };
  };
}
