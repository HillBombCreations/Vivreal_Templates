/**
 * Where Vivreal's first-party page view beacon sends (`<SiteBeacon>`), and so
 * where its link taps go too (`lib/siteEvents.ts` takes the same address).
 *
 * A module of its own, with no `next/*` and no React, because two places read
 * it: the browser code that sends, and `lib/scriptPolicy.ts`, which names its
 * origin in Vivreal's own sites' `connect-src` (SEC-1 F455) when
 * `next.config.ts` is evaluated. One resolver for both means an override moves
 * the policy with the code, rather than leaving the policy naming an address
 * the browser no longer uses.
 */

import { isSpikeHost } from './spike/hostMap.ts';

export const DEFAULT_BEACON_ENDPOINT = 'https://collect.vivreal.io/e';

/**
 * Where a page on a `spike-*` host sends (R-SPIKE-SERVER design 2.5): an address that never
 * resolves, so the spike's test traffic never reaches production analytics.
 */
export const SPIKE_BEACON_ENDPOINT = 'https://beacon.spike.invalid/e';

/** The override when one is set, else the live collector. */
export function beaconEndpoint(raw: string | undefined = process.env.NEXT_PUBLIC_ANALYTICS_ENDPOINT): string {
  return raw || DEFAULT_BEACON_ENDPOINT;
}

/**
 * The address for a page served on `hostname`: a host with any label starting `spike-` gets
 * `SPIKE_BEACON_ENDPOINT`, any other host `beaconEndpoint()` (design 2.5, 3.2). Decided from the
 * host the browser shows, not by the server, because one ISR page serves every host of a site
 * (SS-3 review B1).
 */
export function beaconEndpointForHost(hostname: string): string {
  return isSpikeHost(hostname) ? SPIKE_BEACON_ENDPOINT : beaconEndpoint();
}
