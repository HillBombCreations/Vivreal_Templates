import 'server-only';
import { cache } from 'react';
import { getSiteData } from '@/lib/api/siteData';
import { isDegradedSiteData } from '@/lib/api/siteData/degraded';
import { boundSiteIdForTags } from '@/lib/site/currentSite';
import { isVivrealOwnSite } from '@/lib/vivrealApex';
import { deadMenuPaths } from './deadMenuPaths';
import { getHiddenPaths } from './getSeedOnlyPaths';
import { combineHiddenPaths } from './seedOnlyPaths';

/**
 * MENU-LINKS-NO-PAGE: what the header and the footer do not link to, once per request: the hidden pages
 * (`getHiddenPaths`) and the menu links that match no page (`deadMenuPaths`). It reads nothing the header
 * has not read. The sitemap and the privacy link keep `getHiddenPaths`: they only ever name stored pages.
 */
export const getMenuHiddenPaths = cache(async (): Promise<string[]> => {
  const siteData = await getSiteData();
  if (isDegradedSiteData(siteData)) return [];
  return combineHiddenPaths(await getHiddenPaths(), deadMenuPaths(siteData, isVivrealOwnSite(boundSiteIdForTags())));
});
