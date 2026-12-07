import 'server-only';
import { internalTokenForRequest, type InternalMeterConfig } from './internalTokenCore.ts';

/**
 * The server-only half of the internal-meter token (next release 2026-11,
 * plan 3.F0, T4), minting per request through `./internalTokenCore.ts`.
 *
 * R-SPIKE-SERVER T7: the config is the resolved site's (`meterConfigForSite`,
 * src/lib/spike/siteMeter.ts, from the site's credentials), passed in by the
 * caller, never read from this process's env: one server serves many sites.
 *
 * Called from exactly one place, `clientFetchCached` in `./client.ts`, inside
 * its data-cache closure, so a token is minted only when a cached read goes
 * upstream, whichever route triggered the fill (a page build or regeneration,
 * a revalidation, or the sitemap, OG, icon and IndexNow routes, which read the
 * same cached site data). The uncached `clientFetch` / `clientFetchSafe` never
 * mint. `internalToken.test.ts` pins both.
 */

/**
 * The `x-vivreal-internal` value for this request, or null. Never throws: a
 * minting failure only means this read is metered as today, which must never
 * cost the page its data.
 */
export async function internalTokenFor(config: InternalMeterConfig | null, path: string, init?: RequestInit): Promise<string | null> {
  try {
    return await internalTokenForRequest(config, path, init?.method, Date.now());
  } catch (err) {
    // Deliberately not rethrown and not captured: the read proceeds metered.
    // One log line so a fleet-wide failure is countable without a Sentry event.
    console.error(`[internalToken] mint failed, read is metered: ${err instanceof Error ? err.name : 'unknown'}`);
    return null;
  }
}
