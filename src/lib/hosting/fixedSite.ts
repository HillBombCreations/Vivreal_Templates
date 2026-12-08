/**
 * The fixed site (release E, hosting design 6.3 and 6.12; plan 7.2 "Front-door site mode"): the ONE
 * module that reads `SITE_ID`, `API_KEY`, `INTERNAL_METER_KEY`, `INTERNAL_METER_GROUP_ID` and
 * `NEXT_PUBLIC_SITE_URL` from the environment. Only the two front-door builds (the marketing site and the help centre, built with
 * `VIVREAL_SITE_MODE=fixed`) serve their one site from these four values, which their apps already
 * hold and their stored build specs already copy into the running server's environment.
 *
 * In shared mode this answers null even when the variables are set: the shared server's site always
 * comes from the request, never from the process. ESLint bans these reads, and `SITE_LIFECYCLE`,
 * everywhere else under `src/` (eslint.config.mjs, "hosting boundaries").
 */
import { readInternalMeterConfig, type InternalMeterConfig } from '../api/internalTokenCore.ts';
import { currentSiteMode, type SiteMode } from './siteMode.ts';

export interface FixedSite {
  siteId: string;
  /** Server-only, never logged. */
  apiKey: string;
  /** This group's internal-meter config, or null when the app holds none. */
  meter: InternalMeterConfig | null;
}

const SITE_ID = /^[0-9a-f]{24}$/i;

/** The fixed site of a `fixed` build from its environment; null in shared mode, or when the values are not a site. */
export function readFixedSite(mode: SiteMode, env: Readonly<Record<string, string | undefined>>): FixedSite | null {
  if (mode !== 'fixed') return null;
  const siteId = (env.SITE_ID ?? '').trim().toLowerCase();
  const apiKey = (env.API_KEY ?? '').trim();
  if (!SITE_ID.test(siteId) || !apiKey) return null;
  return { siteId, apiKey, meter: readInternalMeterConfig(env) };
}

/** This server's fixed site, or null (shared mode, or a fixed build missing its values). */
export function fixedSite(): FixedSite | null {
  return readFixedSite(currentSiteMode(), {
    SITE_ID: process.env.SITE_ID,
    API_KEY: process.env.API_KEY,
    INTERNAL_METER_KEY: process.env.INTERNAL_METER_KEY,
    INTERNAL_METER_GROUP_ID: process.env.INTERNAL_METER_GROUP_ID,
  });
}

/**
 * A front door's published origin, `NEXT_PUBLIC_SITE_URL` (release B SW-B-H4: the help centre is
 * published under `https://vivreal.io/help` while its record's live_url names its own host). Read as
 * the literal `process.env.NEXT_PUBLIC_SITE_URL` so Next inlines it at build, as before. Undefined in
 * shared mode: one process serves every site, so a process-wide origin would name one site's address
 * on every other (hosting design 6.3).
 */
export function fixedPublicOrigin(): string | undefined {
  return currentSiteMode() === 'fixed' ? process.env.NEXT_PUBLIC_SITE_URL : undefined;
}
