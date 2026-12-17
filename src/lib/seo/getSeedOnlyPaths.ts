import 'server-only';
import { boundSiteIdForTags } from '@/lib/site/currentSite';
import { cache } from 'react';
import { unstable_rethrow } from 'next/navigation';
import * as Sentry from '@sentry/nextjs';
import { isSeedOnlyPage, mayBeSeedOnlyPage } from '@hillbombcreations/site-renderer';
import type { PageConfig as RendererPageConfig } from '@hillbombcreations/site-renderer';
import { getSiteData } from '@/lib/api/siteData';
import { isDegradedSiteData } from '@/lib/api/siteData/degraded';
import { buildPageContext } from '@/lib/api/composition/buildPageContext';
import type { PageConfig } from '@/types/SiteData';
import { pageMustDecideEmptiness } from '@/lib/api/composition/pageEmptiness';
import {
  combineHiddenPaths,
  findEmptyPagePaths,
  findSeedOnlyPaths,
  HIDDEN_CANDIDATE_CAP,
  type SeedOnlyErrorReport,
  type SeedOnlyRules,
} from './seedOnlyPaths';

// Casts: Templates' PageConfig and the renderer's are the same stored page under two
// declarations (buildPageContext casts the same way); the rule reads it raw.
const RULES: SeedOnlyRules = {
  mayBeSeedOnlyPage: (page, opts) => mayBeSeedOnlyPage(page as unknown as RendererPageConfig, opts),
  isSeedOnlyPage: (page, data, opts) =>
    isSeedOnlyPage(page as unknown as RendererPageConfig, data as Parameters<typeof isSeedOnlyPage>[1], opts),
};

/** One page's list reads, once per request: the seed-only and the empty-page checks share them. */
const readPageContext = cache(async (slug: string) => {
  const siteData = await getSiteData();
  const page = (siteData.pageConfigs ?? []).find((p) => p.slug === slug);
  if (!page) throw new Error(`no page ${slug}`);
  return buildPageContext({ siteData, page, isHome: false });
});

function failOpenReporter(area: string): SeedOnlyErrorReport {
  let reported = false;
  return (err, slug) => {
    unstable_rethrow(err);
    if (reported) return;
    reported = true;
    console.error(`[${area}] check failed open, nothing hidden (page ${slug ?? 'all'})`, err);
    Sentry.captureException(err, { tags: { area, siteId: boundSiteIdForTags() || 'unknown' } });
  };
}

/**
 * The seed-only page paths of this site (see `seedOnlyPaths.ts`), once per
 * request: the page route, its metadata, the Navbar and the Footer all ask,
 * and `cache` makes that one computation. The reads under it are the same
 * `getSiteData()` and collection reads the pages make, cached under the same
 * `site:<id>` and collection tags, so a Studio save that replaces the seed
 * text revalidates this answer with the page.
 *
 * A degraded site read answers `[]`: nothing is hidden on data that was not
 * read (the routes refuse that state on their own).
 *
 * FAILS OPEN. A throw from a list read or from the renderer's rule hides
 * nothing (see `findSeedOnlyPaths`), so the header, the footer, the page list
 * and every page still render with every link. It is logged once per
 * computation. Next's own control-flow throws (`notFound`, a dynamic bail)
 * are rethrown first, never swallowed.
 */
export const getSeedOnlyPaths = cache(async (): Promise<string[]> => {
  const siteData = await getSiteData();
  if (isDegradedSiteData(siteData)) return [];
  return findSeedOnlyPaths(
    siteData.pageConfigs ?? [],
    RULES,
    async (page: PageConfig) => {
      const { input, listReadFailed, emptinessUnknown, listReadFromFloor } = await readPageContext(page.slug);
      return { getItems: input.data.getItems, listReadFailed, emptinessUnknown, listReadFromFloor };
    },
    failOpenReporter('seed-only-paths'),
  );
});

/**
 * F815 OQ-3 (release D, SV-D27-2): the paths whose links leave the Navbar, the
 * Footer, the sitemap and the privacy link: the seed-only paths plus every own
 * page that answers the empty 404 (`findEmptyPagePaths`, at most 8 candidates
 * per request; the rest keep their links and one log line counts them). Once per
 * request (`cache`), on the same tagged reads the pages make. Fails open: a
 * failed, floor or unknown read keeps the link; a throw hides nothing.
 */
export const getHiddenPaths = cache(async (): Promise<string[]> => {
  const siteData = await getSiteData();
  if (isDegradedSiteData(siteData)) return [];
  const seedOnly = await getSeedOnlyPaths();
  const empty = await findEmptyPagePaths(
    siteData.pageConfigs ?? [],
    (page) => pageMustDecideEmptiness(page as { format?: string; blocks?: unknown; hero?: unknown }),
    async (page) => {
      const { isEmpty, listReadFailed, emptinessUnknown, listReadFromFloor } = await readPageContext(page.slug);
      return { isEmpty, listReadFailed, emptinessUnknown, listReadFromFloor };
    },
    failOpenReporter('hidden-paths'),
    (skipped) =>
      console.info(JSON.stringify({ event: 'site.hiddenPaths.capped', siteId: boundSiteIdForTags() || 'unknown', cap: HIDDEN_CANDIDATE_CAP, skipped })),
  );
  return combineHiddenPaths(seedOnly, empty);
});
