import 'server-only';
import { serverCallToken, type InternalMeterConfig } from './internalTokenCore.ts';

/**
 * The server-only half of the internal-meter token (next release 2026-11, plan 3.F0, T4), minting
 * per call through `./internalTokenCore.ts`.
 *
 * Release E: the config is the resolved site's (`currentMeterConfig`, src/lib/hosting/siteUpstream.ts,
 * from the site's credentials), passed in by the caller, never read from this process's env: one
 * server serves many sites. TPL-F416-4: every Client API call carries it, not only render reads; the
 * Client API's meter still counts only a render read as internal.
 *
 * Called from `clientFetchCached` in `./client.ts`, inside its data-cache closure, so the token is
 * minted when a cached read goes upstream, whichever route triggered the fill.
 */

/**
 * The `x-vivreal-internal` value, or null. Never throws: a minting failure only means this read is
 * metered as a direct call, which must never cost the page its data.
 */
export async function internalTokenFor(config: InternalMeterConfig | null): Promise<string | null> {
  try {
    return await serverCallToken(config, Date.now());
  } catch (err) {
    // Deliberately not rethrown and not captured: the read proceeds metered.
    // One log line so a fleet-wide failure is countable without a Sentry event.
    console.error(`[internalToken] mint failed, read is metered: ${err instanceof Error ? err.name : 'unknown'}`);
    return null;
  }
}
