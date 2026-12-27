import 'server-only';
import { cache } from 'react';
import { getSiteData } from '@/lib/api/siteData';
import { isDegradedSiteData } from '@/lib/api/siteData/degraded';
import { currentSiteId } from '@/lib/site/currentSite';
import { isVivrealOwnSite } from '@/lib/vivrealApex';
import { deadMenuPaths } from './deadMenuPaths';
import { getHiddenPaths } from './getSeedOnlyPaths';
import { combineHiddenPaths } from './seedOnlyPaths';

/** MENU-LINKS-NO-PAGE: the menu links that match no page (`deadMenuPaths`), once per request. */
export const getDeadMenuPaths = cache(async (): Promise<string[]> => {
  const siteData = await getSiteData();
  if (isDegradedSiteData(siteData)) return [];
  return deadMenuPaths(siteData, isVivrealOwnSite(await currentSiteId()));
});

/**
 * MENU-LINKS-NO-PAGE: what the header and the footer do not link to, once per request: the hidden pages
 * (`getHiddenPaths`) and the menu links that match no page. It reads nothing the header
 * has not read. The sitemap and the privacy link keep `getHiddenPaths`: they only ever name stored pages.
 */
export const getMenuHiddenPaths = cache(async (): Promise<string[]> => {
  if (isDegradedSiteData(await getSiteData())) return [];
  return combineHiddenPaths(await getHiddenPaths(), await getDeadMenuPaths());
});
