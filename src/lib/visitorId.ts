/**
 * `vr_vid`, the visitor id Vivreal's own experiments read to keep one visitor on
 * one version of a page while two are tried (release E, VR-VID-IN-E).
 *
 * WHERE IT IS SET, AND WHY THERE. In the browser, at the Accept press, on
 * Vivreal's own sites only (marketing and help), and nowhere else: no server
 * and no middleware writes it. vivreal.io's front door forwards no cookies to
 * the marketing build and caches its pages, so a server could see neither the
 * accept nor an existing id; it would mint on every cache miss, and a cached
 * answer carrying a cookie could hand one id to many visitors. The browser
 * holds both cookies, so the press is the one place that can get it right.
 *
 * WHAT IT IS. 32 lowercase hex characters, kept a year, `Path=/`,
 * `SameSite=Lax`, `Secure` on https, never HttpOnly (this script writes and
 * deletes it). `Domain=.vivreal.io` on vivreal.io and its subdomains, so the id
 * a visitor got on vivreal.io is the one the app reads on app.vivreal.io;
 * host-only on any other host (localhost, a local stack's plain names), where a
 * `Domain` the browser would refuse means nothing at all.
 *
 * A present value is never replaced: a second Accept, a reload or another
 * Vivreal host keeps it. It is deleted, in both scopes, wherever the consent
 * controller deletes `vr_attr` and the accept mirror for want of consent
 * (`lib/consent.ts`). It is never set under Global Privacy Control.
 *
 * Only an Accept PRESSED under the banner sentence that names it sets one
 * (owner answer, 2026-12-10, "New Accepts only"): a stored accept from before
 * keeps what it turned on and gets no id until the visitor chooses again, which
 * is why the mount never calls `mintVisitorId`.
 *
 * React-free so it runs under `node --test` against `__testing__/domHarness.ts`.
 */

export const VISITOR_ID_COOKIE = 'vr_vid';

/** The only shape a minted id has. */
export const VISITOR_ID_PATTERN = /^[0-9a-f]{32}$/;

/** A year, in seconds. */
export const VISITOR_ID_MAX_AGE = 31_536_000;

const APEX_DOMAIN = 'vivreal.io';

/**
 * `; Domain=.vivreal.io` when the page's host is vivreal.io or one of its
 * subdomains, else `''` (host-only). The same host rule `attribution.ts` uses
 * for `vr_attr`. Callers apply it on Vivreal's own sites only: on a customer's
 * `*.vivreal.io` site a cookie this wide would reach every other site.
 */
export function vivrealCookieDomainAttr(): string {
  if (typeof window === 'undefined') return '';
  const host = (window.location?.hostname ?? '').toLowerCase();
  return host === APEX_DOMAIN || host.endsWith(`.${APEX_DOMAIN}`) ? `; Domain=.${APEX_DOMAIN}` : '';
}

function hasVisitorId(): boolean {
  let cookies = '';
  try {
    cookies = document.cookie;
  } catch {
    // Cookies blocked: report one present, so nothing is written over a value we cannot see.
    return true;
  }
  return cookies.split(';').some((pair) => {
    const trimmed = pair.trim();
    return trimmed.startsWith(`${VISITOR_ID_COOKIE}=`) && trimmed.length > VISITOR_ID_COOKIE.length + 1;
  });
}

/** 32 lowercase hex from the platform's secure random source, or null when it has none. */
function newVisitorId(): string | null {
  const c = globalThis.crypto;
  if (!c) return null;
  if (typeof c.randomUUID === 'function') return c.randomUUID().replace(/-/g, '');
  if (typeof c.getRandomValues !== 'function') return null;
  const bytes = new Uint8Array(16);
  c.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The Accept press, on one of Vivreal's own sites: write a new `vr_vid` unless
 * one is already there. A no-op on a customer site, under GPC, on the server,
 * and wherever no secure random source exists. Never throws.
 */
export function mintVisitorId(vivrealOwnSite: boolean): void {
  if (!vivrealOwnSite) return;
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if ((navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl === true) return;
  if (hasVisitorId()) return;
  const id = newVisitorId();
  if (!id || !VISITOR_ID_PATTERN.test(id)) return;
  const secure = window.location?.protocol === 'https:' ? '; Secure' : '';
  try {
    document.cookie = `${VISITOR_ID_COOKIE}=${id}${vivrealCookieDomainAttr()}; Path=/; Max-Age=${VISITOR_ID_MAX_AGE}; SameSite=Lax${secure}`;
  } catch {
    // Cookies blocked: no id, so the visitor sees the page's default version. Nothing else depends on it.
  }
}

/**
 * Delete `vr_vid` on the host and, on a vivreal.io host, on `.vivreal.io`, on
 * one of Vivreal's own sites. A no-op on a customer site, so a customer's
 * `*.vivreal.io` site never touches Vivreal's cookie. Never throws.
 */
export function deleteVisitorId(vivrealOwnSite: boolean): void {
  if (!vivrealOwnSite) return;
  if (typeof document === 'undefined') return;
  const expired = `${VISITOR_ID_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
  try {
    document.cookie = expired;
    const domain = vivrealCookieDomainAttr();
    if (domain) document.cookie = `${expired}${domain}`;
  } catch {
    // Cookies blocked: nothing could have been written either.
  }
}
