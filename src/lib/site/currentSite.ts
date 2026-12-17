/**
 * `currentSite()`: the one site context, server half (release E, hosting design 6.3). One server
 * serves many sites, so no code reads a process-wide `SITE_ID` or `API_KEY`: every read that used to
 * goes through here.
 *
 * - A page, layout or `generateMetadata` under `/sr/[site]/[v]` calls `bindSiteFromParams(params)`
 *   first; the site is held for the rest of that request, keyed by Next's own per-request work store
 *   in a process-wide WeakMap, so every bundled copy of this module sees the same binding. Anything
 *   that reads the site before its route has bound it falls back to the request headers and turns an
 *   ISR page dynamic (DYNAMIC_SERVER_USAGE), so the chrome not-found lives under the site layout.
 *   Every entry point binds its own params, because Next renders layouts and pages in parallel, so a
 *   page must never depend on its layout having bound first. Reading params keeps the page ISR.
 * - A root route or API route has no params: its site is the three request headers the middleware
 *   set (./siteContextCore.ts), which makes it dynamic, as design 6.3 wants for root routes.
 * - Outside a request (a build step, a unit test) there is no site: null, never a process value.
 *
 * Keys: on the shared server, the resolver's (one per process, src/lib/hosting/resolver.ts); on a
 * front-door build, the fixed site's (src/lib/hosting/fixedSite.ts), and only for that one site.
 * Both load on first use, so a module importing this one stays loadable under plain `node --test`.
 * Nothing here logs a key.
 */
import type { EdgeSite } from '../edgeSiteMap.ts';
import type { SiteCredentials } from '../hosting/resolverCore.ts';
import { parseSiteParams, readSiteHeaders, type CurrentSite } from './siteContextCore.ts';

/** The sites bound per request, keyed by Next's work store; on the process global, so every bundled copy of this module shares it. */
const BOUND_SLOT = Symbol.for('vivreal.hosting.boundSites');
const boundSlot = globalThis as unknown as Record<symbol, WeakMap<object, CurrentSite> | undefined>; // a symbol-keyed slot on the process global
const BOUND: WeakMap<object, CurrentSite> = (boundSlot[BOUND_SLOT] ??= new WeakMap());

interface WorkStorage {
  getStore(): object | undefined;
}
/** Next's per-request work store: undefined until first loaded, null where it cannot load (plain Node, the unit specs). */
let workStorage: WorkStorage | null | undefined;

async function loadWorkStorage(): Promise<WorkStorage | null> {
  if (workStorage === undefined) {
    try {
      workStorage = (await import('next/dist/server/app-render/work-async-storage.external')).workAsyncStorage;
    } catch {
      // Not inside a Next server: there is no request to key a site on.
      workStorage = null;
    }
  }
  return workStorage;
}

/** This request's work store, the key a bound site is held under, or undefined outside a request. */
function requestKey(storage: WorkStorage | null | undefined): object | undefined {
  return storage?.getStore() ?? undefined;
}

/** Binds this render's site from `/sr/[site]/[v]` params; null when they are not a site (answer 404). */
export async function bindSiteFromParams(params: { site?: unknown; v?: unknown } | null | undefined): Promise<CurrentSite | null> {
  const site = parseSiteParams(params);
  const key = requestKey(await loadWorkStorage());
  if (site && key) BOUND.set(key, site);
  return site;
}

/** The site this render or request serves, read from its binding or the request headers. */
async function readCurrentSite(): Promise<CurrentSite | null> {
  const key = requestKey(await loadWorkStorage());
  const bound = key ? BOUND.get(key) : undefined;
  if (bound) return bound;
  // Loaded on use, by their bare names: the bundler gives each layer its own copy of these two (a
  // `.js` specifier bypasses that and broke the route handlers' build), and plain Node, where the
  // unit specs run, cannot resolve the bare names at all, which means there is no request.
  let readHeaders: typeof import('next/headers').headers;
  try {
    ({ headers: readHeaders } = await import('next/headers'));
  } catch {
    return null;
  }
  try {
    return readSiteHeaders(await readHeaders());
  } catch (err) {
    // Next signals a dynamic bail-out by throwing from `headers()`; that must reach Next.
    const { unstable_rethrow } = await import('next/navigation');
    unstable_rethrow(err);
    // Anything else means no request scope (a build step): there is no site.
    return null;
  }
}

/**
 * The site id this render bound, read synchronously, or '' when none is bound (a root or API route,
 * or no request). For a synchronous Sentry tag or log field only: anything that decides or reads
 * data awaits `currentSite()`, which also reads the request headers.
 */
export function boundSiteIdForTags(): string {
  const key = requestKey(workStorage);
  return (key && BOUND.get(key)?.siteId) || '';
}

/** The site this render or request serves, or null when there is none. */
export async function currentSite(): Promise<CurrentSite | null> {
  return siteSource.currentSite();
}

/** The site id, or '' when there is none (the value an unset process-wide SITE_ID used to give). */
export async function currentSiteId(): Promise<string> {
  return (await currentSite())?.siteId ?? '';
}

/** The keys of `siteId`: the fixed site's on a front-door build, else the resolver's. */
async function credentialsForSite(siteId: string): Promise<SiteCredentials | null> {
  const { currentSiteMode } = await import('../hosting/siteMode.ts');
  if (currentSiteMode() === 'fixed') {
    const { fixedSite } = await import('../hosting/fixedSite.ts');
    const fixed = fixedSite();
    if (!fixed || fixed.siteId !== siteId) return null;
    return { groupID: fixed.meter?.groupID ?? '', apiKey: fixed.apiKey, internalMeterKey: fixed.meter?.key ?? null };
  }
  const { getSiteResolver } = await import('../hosting/resolver.ts');
  return getSiteResolver().credentialsFor(siteId);
}

/**
 * The two reads every helper here goes through. A unit spec gives the code under test a site by
 * swapping them with node:test's `mock.method(siteSource, ...)` (src/testSupport/giveSite.ts), the
 * same path a request takes from here on; no process value stands in for a site. Sealed: nothing
 * adds a read beside these two.
 */
export const siteSource = Object.seal({
  currentSite: readCurrentSite,
  credentialsFor: credentialsForSite,
});

/** The current site's keys, or null when there is no site or none are held for it. */
export async function currentSiteCredentials(): Promise<SiteCredentials | null> {
  const site = await siteSource.currentSite();
  return site ? siteSource.credentialsFor(site.siteId) : null;
}

/** The current site's API key, or '' when there is none. */
export async function currentApiKey(): Promise<string> {
  return (await currentSiteCredentials())?.apiKey ?? '';
}

/**
 * The current site for the edge site map: id, key and its own internal-meter config, or null.
 * Kept apart from `currentSiteAndKey`, whose result some routes spread into an upstream request:
 * the meter key never travels.
 */
export async function currentEdgeSite(): Promise<EdgeSite | null> {
  const site = await siteSource.currentSite();
  if (!site) return null;
  const creds = await siteSource.credentialsFor(site.siteId);
  if (!creds) return null;
  const { meterConfigFor } = await import('../api/internalTokenCore.ts');
  return { siteId: site.siteId, apiKey: creds.apiKey, meter: meterConfigFor(creds) };
}

/** Site id and API key together, for a route that sends both upstream. */
export async function currentSiteAndKey(): Promise<{ siteId: string; apiKey: string }> {
  const site = await siteSource.currentSite();
  if (!site) return { siteId: '', apiKey: '' };
  const creds = await siteSource.credentialsFor(site.siteId);
  return { siteId: site.siteId, apiKey: creds?.apiKey ?? '' };
}
