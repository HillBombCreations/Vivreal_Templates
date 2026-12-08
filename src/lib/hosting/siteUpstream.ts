/**
 * What a call to the Client API carries for the current site, besides its key (release E, R-F416;
 * TPL-F416-1 and TPL-F416-4): the server token (`x-vivreal-internal`, minted with the site's own
 * derived key, so the key ceiling counts the call in its `server` lane) and, on a call a visitor made,
 * the visitor token with `x-forwarded-for` (./viewerToken.ts). Every key is the resolved site's, never
 * a process value. Never throws: without a key, a call goes as it did before.
 *
 * Not marked `server-only`: it holds no key (the keys load on use, behind `currentSite.ts`, from the
 * resolver, which is), and the route handlers that import it must stay loadable under `node --test`.
 */
import { INTERNAL_METER_HEADER, meterConfigFor, serverCallToken, type InternalMeterConfig } from '../api/internalTokenCore.ts';
import { currentSiteCredentials } from '../site/currentSite.ts';
import { viewerHeaders } from './viewerToken.ts';

/** The current site's internal-meter config, or null. */
export async function currentMeterConfig(): Promise<InternalMeterConfig | null> {
  return meterConfigFor(await currentSiteCredentials());
}

async function mintOrNull(meter: InternalMeterConfig | null): Promise<string | null> {
  try {
    return await serverCallToken(meter, Date.now());
  } catch (err) {
    // A failed mint only means the call is counted as a direct one; one line so a fleet-wide failure is countable.
    console.error(`[siteUpstream] server token mint failed: ${err instanceof Error ? err.name : 'unknown'}`);
    return null;
  }
}

/** The server token for the current site, or null. */
export async function currentServerToken(): Promise<string | null> {
  return mintOrNull(await currentMeterConfig());
}

/** The headers a visitor-keyed upstream call carries for this request: the server token and the visitor's. */
export async function siteUpstreamHeaders(request: { headers: { get(name: string): string | null } }): Promise<Record<string, string>> {
  const meter = await currentMeterConfig();
  const out = viewerHeaders(request.headers, meter, Date.now());
  const token = await mintOrNull(meter);
  if (token) out[INTERNAL_METER_HEADER] = token;
  return out;
}
