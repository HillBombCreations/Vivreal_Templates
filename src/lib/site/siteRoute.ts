/**
 * Entry to a page under `/sr/[site]/[v]` (Release E (hosting design 6.3)). The middleware rewrites a site host's
 * page to `/sr/<siteId>/<version>/<path>`, so the site is in the route params, not in a header: a
 * page that reads only its params stays ISR (design 1.3 T2, review B5: no render-mode gate call).
 *
 * `enterSiteRoute(params)` is the FIRST statement of every page, layout and `generateMetadata`
 * there: it binds the site for the render (./currentSite.ts) and answers 404 for params that are
 * not a site. Every `generateStaticParams` there returns nothing: no page is built ahead, each
 * renders on its first request and is then cached (each dynamic segment declares its own, U-SS-4: a
 * layout's alone leaves a child dynamic segment dynamic).
 */
import { notFound } from 'next/navigation';
import { bindSiteFromParams } from './currentSite';
import type { CurrentSite } from './siteContextCore';

export interface SiteRouteParams {
  site: string;
  v: string;
}

export async function enterSiteRoute(params: Promise<SiteRouteParams> | SiteRouteParams): Promise<CurrentSite> {
  const site = await bindSiteFromParams(await params);
  if (!site) notFound();
  return site;
}

