/**
 * Default titles and search summaries (release E, SEO-E's Templates half and
 * TPL-WORDS, VP-E-4a): the engine's ONE builder, `searchTextFor`, so a live
 * page and Studio's search preview say the same thing. This replaces
 * `pageMetaText.ts`, whose rungs and words moved into the engine (1.104.0)
 * with the voice pass's fixes ("Menu: Cobalt & Crumb", "Order confirmed",
 * "Checkout canceled", no comma before "in {town}", no "Welcome to" filler).
 *
 * Templates' part is only what the engine leaves to its caller: the business
 * kind in words (`resolveSiteBusinessType`, Templates' table, the template
 * industry when no type is saved) and the page's fields. The page body's
 * first lines rung (`composed`) is not passed: the metadata is built before
 * the page is composed, so a page with no owner words and no business facts
 * gets no summary (it had its title repeated before, the filler SEO-E drops).
 *
 * Pure (no Next import), so it runs under `node --test`.
 */
import { searchFactsFor, searchTextFor } from '@hillbombcreations/site-renderer/bindings';
import type { Businessinfo, PageConfig } from '@/types/SiteData';
import { resolveSiteBusinessType } from './businessTypeSchema.ts';

export type SearchFacts = ReturnType<typeof searchFactsFor>;
export type SearchText = ReturnType<typeof searchTextFor>;

/** The facts a default may use, from the site record, with what the business is in words. */
export function siteSearchFacts(
  businessInfo: Businessinfo | undefined,
  fallbackName: string | undefined,
  // Design 3.6: the template industry names the kind when no type is saved.
  siteInfo?: Record<string, unknown>,
): SearchFacts {
  return searchFactsFor(businessInfo, fallbackName, resolveSiteBusinessType(businessInfo?.businessType, siteInfo)?.words);
}

/** The `<title>` and summary for a `[slug]` page. */
export function pageSearchText(
  page: Pick<PageConfig, 'name' | 'format' | 'labels' | 'seo'> | undefined,
  slug: string,
  facts: SearchFacts,
): SearchText {
  return searchTextFor({ slug, name: page?.name, format: page?.format, labels: page?.labels, seo: page?.seo }, facts);
}

/** The `<title>` and summary for the home page. */
export function homeSearchText(seo: PageConfig['seo'] | undefined, facts: SearchFacts): SearchText {
  return searchTextFor({ isHome: true, seo }, facts);
}
