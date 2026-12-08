import type { SiteAvailability } from '@hillbombcreations/site-renderer';

/**
 * Release E, TPL-F52 (the engine's F52, F941 note 1): the site's new-client
 * status, `availability`, from the TOP LEVEL of VR_Client_API's site details
 * (CL-F52 serves it as stored). `getSiteData` copies top-level fields by name,
 * so without this reader the field is dropped and the booking pages never say
 * they are for existing clients.
 *
 * Only a plain object passes; absent (every site today) or any other value
 * stays absent (spread `{}`), so a site without one carries exactly the site
 * data it carried before. The engine's `resolveAvailability` validates every
 * field it reads (the three state words, the note's cap, a safe link), so no
 * field is trusted here. Pure.
 */
export function readAvailability(raw: { availability?: unknown }): { availability?: SiteAvailability } {
  const a = raw?.availability;
  if (typeof a !== 'object' || a === null || Array.isArray(a)) return {};
  // Cast: a plain object handed on whole; the engine checks each field it reads (above).
  return { availability: a as SiteAvailability };
}
