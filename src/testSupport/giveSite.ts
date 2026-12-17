/**
 * Gives the code under test a site, the way a request does since the hosting move (release E, design
 * 6.3): through the one site context, `src/lib/site/currentSite.ts`, never a process value. It swaps
 * the context's two reads with node:test mocks, so every helper (currentSiteId, currentApiKey,
 * currentEdgeSite, the upstream headers) answers for this site, and the tracker restores them.
 *
 * `mock` is the test's own tracker (`t.mock`, restored after that test) or node:test's `mock` for a
 * whole file. Ids and keys here are invented demo values.
 */
import type { MockTracker } from 'node:test';
import { siteSource } from '../lib/site/currentSite.ts';
import type { CurrentSite } from '../lib/site/siteContextCore.ts';
import type { SiteCredentials } from '../lib/hosting/resolverCore.ts';

/** An invented site id, built so no literal id sits in the source. */
export const TEST_SITE_ID = 'a1'.repeat(12);
export const TEST_API_KEY = 'test-api-key';

export interface GivenSite {
  siteId?: string;
  version?: string;
  host?: string | null;
  /** The site's keys; null means none are held for it (an unknown site). */
  credentials?: Partial<SiteCredentials> | null;
}

/** Serves `given` (or the default test site) from the site context until the tracker restores it. */
export function giveSite(mock: MockTracker, given: GivenSite = {}): CurrentSite {
  const site: CurrentSite = {
    siteId: given.siteId ?? TEST_SITE_ID,
    version: given.version ?? '0',
    host: given.host === undefined ? null : given.host,
  };
  const credentials: SiteCredentials | null =
    given.credentials === null
      ? null
      : { groupID: '', apiKey: TEST_API_KEY, internalMeterKey: null, ...given.credentials };
  mock.method(siteSource, 'currentSite', async () => site);
  mock.method(siteSource, 'credentialsFor', async (siteId: string) => (siteId === site.siteId ? credentials : null));
  return site;
}

/** No site at all, as outside a request: every helper answers its empty value. */
export function giveNoSite(mock: MockTracker): void {
  mock.method(siteSource, 'currentSite', async () => null);
  mock.method(siteSource, 'credentialsFor', async () => null);
}
