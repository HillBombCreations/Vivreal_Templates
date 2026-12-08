/**
 * The server's site mode (release E, hosting design 6.3 and 6.12; plan 7.2 "Front-door site mode").
 *
 * - `shared` (unset): the shared site server. Every request's site comes from the resolver, through
 *   the `/_h/<host>` path the edge writes.
 * - `fixed`: the two front-door builds only (the marketing site and the help centre, their own Amplify
 *   apps behind the vivreal.io front door). Each serves its one site from the four values those apps
 *   already hold (./fixedSite.ts), never calls the resolver and never reads a host from the path.
 *
 * The mode is BAKED IN AT BUILD: `next.config.ts` reads the app's `VIVREAL_SITE_MODE` build setting
 * and inlines it through Next's `env`, as it does the base path, because a name reaches the running
 * server through the environment only if the app's stored build spec copies it into `.env.production`,
 * and this one is not among the names those specs copy. Any other value fails the build. There is no
 * dual mode (HOSTING-FAST-CUTOVER): the per-site apps are never built with this code.
 */

export type SiteMode = 'shared' | 'fixed';

export const SITE_MODE_ENV = 'VIVREAL_SITE_MODE';
export const FIXED_SITE_MODE = 'fixed';

export class SiteModeError extends Error {
  constructor() {
    super(`${SITE_MODE_ENV} must be unset or '${FIXED_SITE_MODE}'`);
    this.name = 'SiteModeError';
  }
}

/** The mode a build setting names; throws `SiteModeError` (failing the build) on any other value. */
export function readSiteMode(raw: string | undefined): SiteMode {
  if (raw === undefined || raw === '') return 'shared';
  if (raw === FIXED_SITE_MODE) return 'fixed';
  throw new SiteModeError();
}

/** This build's mode, as `next.config.ts` inlined it. */
export function currentSiteMode(): SiteMode {
  return readSiteMode(process.env.VIVREAL_SITE_MODE);
}
