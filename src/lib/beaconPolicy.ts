/**
 * Should <SiteBeacon> send this page view? (marketing-measurement T3)
 *
 * The beacon is cookieless and aggregated server-side, so our own traffic can
 * only be kept out of Vivreal's own visit counts by not sending it. On
 * Vivreal's own sites (`vivrealOwnSite`, the server-resolved site id gate) the
 * beacon is NOT sent when:
 *  - the `vr_internal` staff cookie is set (exact name),
 *  - the host is not `vivreal.io` or `help.vivreal.io` (the `next.vivreal.io`
 *    staging host above all),
 *  - the referrer's host is `next.vivreal.io` (a click through from staging).
 *
 * Release E, F842 (UPG-VC, the visitor count fixed): on EVERY site the beacon
 * is also not sent
 *  - from a platform address no visitor is given (`*.amplifyapp.com`,
 *    `*.cloudfront.net`, `*.on.aws`): open checks 1.3 found 27 of 67 counted
 *    visitor-days came through Amplify addresses;
 *  - for the owner: the same `vr_internal` cookie, which a site sets for
 *    itself when the app opens it with `?vr_internal=1` (`ownerMarkCookie`;
 *    the app cannot set a cookie on a customer's own domain any other way).
 * Pure, so it runs under `node --test`.
 */

export const OWN_SITE_HOSTS: readonly string[] = Object.freeze(['vivreal.io', 'help.vivreal.io']);

const STAGING_HOST = 'next.vivreal.io';
const STAFF_COOKIE = /(^|;[ ]*)vr_internal=/;

/** F842: hosting platform addresses a visitor is never given; a page view there is ours or a scanner's. */
const PLATFORM_HOST = /(?:^|\.)(?:amplifyapp\.com|cloudfront\.net|on\.aws)$/i;

/** F842: the link marker the app opens a site with, so the owner's own browser stops counting itself. */
export const OWNER_MARK_PARAM = 'vr_internal';

/**
 * F842: the cookie to set when the page was opened with `?vr_internal=1`, or
 * null. First-party, a year, every path, never sent cross-site; it only stops
 * this browser's own beacon (and GA's `traffic_type`), so a visitor setting it
 * on themselves changes nothing for anyone else.
 */
export function ownerMarkCookie(search: string): string | null {
  let marked = false;
  try {
    marked = new URLSearchParams(search).get(OWNER_MARK_PARAM) === '1';
  } catch {
    return null; // an unreadable query marks nothing
  }
  return marked ? `${OWNER_MARK_PARAM}=1; Max-Age=31536000; Path=/; SameSite=Lax; Secure` : null;
}

export interface BeaconPolicyInput {
  /** `currentSiteId()` from the layout. */
  siteId: string;
  /** `isVivrealOwnSite(currentSiteId())` from the layout. */
  vivrealOwnSite: boolean;
  /** `window.location.hostname`. */
  hostname: string;
  /** `document.referrer`, or `''`. */
  referrer: string;
  /** `document.cookie`, or `''` when it cannot be read. */
  cookie: string;
  /** `window.location.search`, or `''` (F842: the owner's marker link). */
  search?: string;
}

function referrerHost(referrer: string): string | null {
  if (!referrer) return null;
  try {
    return new URL(referrer).hostname;
  } catch {
    return null; // a malformed referrer names no host, so it cannot be the staging host
  }
}

export function shouldSendBeacon(input: BeaconPolicyInput): boolean {
  if (!input.siteId || input.siteId === 'preview') return false;
  // F842, every site: a platform address, the owner's cookie, or the owner's marker link.
  if (PLATFORM_HOST.test(input.hostname)) return false;
  if (STAFF_COOKIE.test(input.cookie)) return false;
  if (ownerMarkCookie(input.search ?? '') !== null) return false;
  if (!input.vivrealOwnSite) return true;
  if (!OWN_SITE_HOSTS.includes(input.hostname.toLowerCase())) return false;
  if (referrerHost(input.referrer) === STAGING_HOST) return false;
  if (STAFF_COOKIE.test(input.cookie)) return false;
  return true;
}
