/**
 * The two names a stored consent choice lives under, in a leaf module with no
 * imports.
 *
 * WHY A LEAF. `gaInitScript.ts` has to read the stored choice (the GA init sets
 * its consent default from it), and `gaInitScript.ts` is also imported by the
 * server component <SiteAnalytics>. Importing the client consent controller
 * (`consent.ts`) from there would pull it into the server graph. Both modules
 * import these from here, and `consent.ts` re-exports them so every existing
 * importer keeps working unchanged.
 */

/** localStorage key holding the visitor's choice (`'accepted'` or `'rejected'`). */
export const COOKIE_CONSENT_KEY = 'cookie_consent_v2';

/**
 * Cookie mirroring an ACCEPT, derived from the effective choice on every mount
 * and press. On Vivreal's own sites on vivreal.io or a subdomain it is written
 * at `Domain=.vivreal.io` (release E, TPL-CONSENT-DOMAIN), so the app reads it;
 * elsewhere, and on every customer site, it is host-only. Since DS-CONSENT
 * (release E) the lead routes and the GA init read the consent record `vr_cc`
 * (`consentRecord.ts`, also a leaf) instead; this mirror is kept for one release
 * so a rolled back app still reads an accept, then retires (ds-consent.md 7.6).
 * A customer site's own GA and Ads init (`adsTag.ts`) still reads it there.
 */
export const CONSENT_COOKIE_NAME = 'vr_consent';
