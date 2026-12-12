import 'server-only';
import * as Sentry from '@sentry/nextjs';
import type { MetadataRoute } from 'next';
import { getSiteMap } from '@/lib/api/siteData';
import { DegradedUpstreamError } from '@/lib/api/siteData/degraded';
import { DOMAINS_PAGE_UPDATED, withDomainsSitemapEntry } from '@/lib/domains/publicSearch';
import { SITEMAP_REFUSED, sitemapRefusedLine } from './sitemapSignals';
import { getHiddenPaths } from './getSeedOnlyPaths';
import { withoutSeedOnlyEntries } from './seedOnlyPaths';
import { currentSiteId } from '@/lib/site/currentSite';

/**
 * Every address the page list names, for `/sitemap.xml` and its parts.
 *
 * A refusal (a degraded upstream read, #149) is logged as `sitemap.refused`
 * and sent to Sentry, where the alert rule `sitemap.refused >= 3 in 15 min`
 * reads it, then re-thrown so the route answers 5xx and the crawler keeps the
 * list it already has. An empty list is never served in its place.
 */
export async function loadSitemapEntries(): Promise<MetadataRoute.Sitemap> {
  // T1: the site of this request (the one site context).
  const siteId = await currentSiteId();
  try {
    // W25 review C2: a seed-only page answers 404, so the list never names it.
    // getHiddenPaths (the seed-only and the empty pages, F815) reads getSiteData() itself (this route has no siteData).
    const siteMap = withoutSeedOnlyEntries(await getSiteMap(), await getHiddenPaths());
    // `/domains` is a route, not a CMS page, so the CMS-built map never lists
    // it. Gated to the Vivreal marketing deployment like the page itself.
    return withDomainsSitemapEntry(siteMap, siteId, (url) => ({
      url,
      // Discovery batch 3.3: its own date, bumped with its copy.
      lastModified: DOMAINS_PAGE_UPDATED,
      changeFrequency: 'monthly',
      priority: 0.8,
    }));
  } catch (err) {
    if (err instanceof DegradedUpstreamError) {
      console.error(sitemapRefusedLine({ siteId, cause: err.whatIsUnknown }));
      Sentry.captureMessage(SITEMAP_REFUSED, {
        level: 'error',
        fingerprint: ['templates.sitemap.refused', siteId || 'unknown'],
        tags: { siteId: siteId || 'unknown', cause: err.whatIsUnknown },
      });
    }
    throw err;
  }
}
