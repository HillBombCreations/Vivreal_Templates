/**
 * `currentSite()`: the one site context, server half (R-SPIKE-SERVER T1). Every read that used to be
 * the process-wide SITE_ID or API_KEY environment value goes through here.
 *
 * - A page, layout or `generateMetadata` under `/sr/[site]/[v]` calls `bindSiteFromParams(params)`
 *   first; the site is held for the rest of that render in a React `cache()` slot (one per request).
 *   Every entry point binds its own params, because Next renders layouts and pages in parallel, so a
 *   page must never depend on its layout having bound first. Reading params keeps the page ISR.
 * - A root route or API route has no params: its site is the three request headers the middleware
 *   set (./siteContextCore.ts), which makes it dynamic, as design 1.3 T3 wants.
 * - Outside a request (a build step, a unit test) there is no site: null, never a process value.
 *
 * Keys: `currentSiteCredentials()` reads the site's keys through the spike resolver (T11), loaded on
 * first use so a module that imports this one stays loadable where the resolver's `server-only`
 * import is not (plain `node --test`). Nothing here logs a key.
 */
import { cache } from 'react';
// `.js` specifiers: Next has no ESM export map for the bare names, so plain Node (the unit specs)
// needs the file; the bundler resolves the same module either way (src/lib/api/previewToken.test.ts).
import { headers } from 'next/headers.js';
import { unstable_rethrow } from 'next/navigation.js';
import type { SiteCredentials } from '../spike/hostMap.ts';
import { parseSiteParams, readSiteHeaders, type CurrentSite } from './siteContextCore.ts';

const renderSlot = cache((): { site: CurrentSite | null } => ({ site: null }));

/** Binds this render's site from `/sr/[site]/[v]` params; null when they are not a site (answer 404). */
export function bindSiteFromParams(params: { site?: unknown; v?: unknown } | null | undefined): CurrentSite | null {
  const site = parseSiteParams(params);
  if (site) renderSlot().site = site;
  return site;
}

/** The site this render or request serves, or null when there is none. */
export async function currentSite(): Promise<CurrentSite | null> {
  const bound = renderSlot().site;
  if (bound) return bound;
  try {
    return readSiteHeaders(await headers());
  } catch (err) {
    // Next signals a dynamic bail-out by throwing from `headers()`; that must reach Next.
    unstable_rethrow(err);
    // Anything else means no request scope (a build step or a unit test): there is no site.
    return null;
  }
}

/**
 * The site id this render bound, read synchronously, or '' when none is bound (a root or API route,
 * or no request). For a synchronous Sentry tag or log field only: anything that decides or reads
 * data awaits `currentSite()`, which also reads the request headers.
 */
export function boundSiteIdForTags(): string {
  return renderSlot().site?.siteId ?? '';
}

/** The site id, or '' when there is none (the value an unset process-wide SITE_ID used to give). */
export async function currentSiteId(): Promise<string> {
  return (await currentSite())?.siteId ?? '';
}

/** The current site's keys, or null when there is no site or the resolver holds none for it. */
export async function currentSiteCredentials(): Promise<SiteCredentials | null> {
  const site = await currentSite();
  if (!site) return null;
  const { getSpikeResolver } = await import('../spike/resolver.ts');
  return getSpikeResolver().credentialsFor(site.siteId);
}

/** The current site's API key, or '' when there is none. */
export async function currentApiKey(): Promise<string> {
  return (await currentSiteCredentials())?.apiKey ?? '';
}

/** Site id and API key together, for a route that sends both upstream. */
export async function currentSiteAndKey(): Promise<{ siteId: string; apiKey: string }> {
  const site = await currentSite();
  if (!site) return { siteId: '', apiKey: '' };
  const { getSpikeResolver } = await import('../spike/resolver.ts');
  const creds = await getSpikeResolver().credentialsFor(site.siteId);
  return { siteId: site.siteId, apiKey: creds?.apiKey ?? '' };
}
