import type { Metadata } from 'next';
import type { SiteData } from '@/types/SiteData';
// Explicit .ts extension (not the `@/` alias): imported directly by
// rootMetadata.test.ts under `node --experimental-strip-types --test`, which
// has no tsconfig `paths` resolution — same convention routeMetadata.ts /
// siteOrigin.ts already follow.
import { isDemoSite } from './demoSafety.ts';
import { isDegradedSiteData } from '../api/siteData/degraded.ts';
import { resolveSitePublicBase } from '../og/siteOrigin.ts';
import { resolveServableFavicon } from './faviconGuard.ts';
import { SITE_BASE_PATH } from '../sitePath.ts';
import { withSitePath } from '@hillbombcreations/site-renderer/bindings';

/**
 * F582 (release D; R-C5, reads-sweep-2026-11-26.md section 3): a site served
 * under a base path (the help centre, `/help`) links its icons under that path.
 * Next 16.4.5's Turbopack build writes the convention icon links (`/icon`,
 * `/apple-icon`) WITHOUT the base path, so the help head linked the root app's
 * icons. An explicit metadata `icons` entry replaces both convention links
 * (`resolve-metadata.js`: convention icons only `if (!resolvedMetadata.icons)`),
 * and its href is written as given, so the base path appears once. With no base
 * path this is `undefined`: every other site keeps no `icons` key and Next's
 * convention links, byte for byte. The type and sizes are the routes' own
 * (`src/app/icon.tsx` 32 by 32, `src/app/apple-icon.tsx` 180 by 180, PNG).
 */
/**
 * Release E (hosting design 6.3): the root icon routes, declared in `metadata.icons` so every page under
 * `/sr/[site]/[v]` links `/icon` and `/apple-icon` at the root, where the dynamic, request-scoped
 * routes answer for the host (never an `/sr/` or `/_h/` address in a head link). A site's own
 * favicon, when it has one, is kept.
 */
export const ROOT_ICON_LINKS: Metadata['icons'] = {
  icon: [{ url: '/icon', type: 'image/png', sizes: '32x32' }],
  apple: [{ url: '/apple-icon', type: 'image/png', sizes: '180x180' }],
};

export function withRootIconLinks(metadata: Metadata): Metadata {
  return metadata.icons ? metadata : { ...metadata, icons: ROOT_ICON_LINKS };
}

export function basePathIcons(basePath: string): Metadata['icons'] | undefined {
  if (!basePath) return undefined;
  return {
    icon: [{ url: withSitePath(basePath, '/icon'), type: 'image/png', sizes: '32x32' }],
    apple: [{ url: withSitePath(basePath, '/apple-icon'), type: 'image/png', sizes: '180x180' }],
  };
}

/**
 * Discovery batch 3.7: the code from Google Search Console's "HTML tag" choice,
 * as VR_Secure_API stores it (bare, already extracted from a pasted tag). The
 * same shape Secure validates; anything else is never put in the page.
 */
const GOOGLE_VERIFICATION_CODE = /^[A-Za-z0-9_-]{20,100}$/;

/** `{ verification: { google } }` for a well-formed code, else nothing at all. */
export function googleVerificationMetadata(code: unknown): Pick<Metadata, 'verification'> {
  return typeof code === 'string' && GOOGLE_VERIFICATION_CODE.test(code) ? { verification: { google: code } } : {};
}

/**
 * Compose the root layout's `generateMetadata()` result from an already-
 * fetched `siteData`. Extracted out of `layout.tsx` (which contains JSX and
 * so cannot be `import`ed by the plain-Node test runner) so this composition
 * is genuinely unit-testable — see rootMetadata.test.ts.
 *
 * Deliberately does NOT set a route canonical here. `page.tsx` (home) already
 * emits its own via `buildRouteCanonicalMetadata(siteData, '/')`, so doing it
 * again at the layout level was redundant on every route that sets its own
 * `alternates` and harmful on every route that doesn't — every 404/error
 * boundary (`not-found.tsx`, `[...segments]/page.tsx`, `error.tsx`) inherited
 * a canonical pointing at the homepage, a soft-404/URL-consolidation signal
 * to Google. See canonical-emission-review.md CONCERN 1.
 *
 * Brand-asset hardening: `icons` is set from `siteData.favicon` ONLY when
 * present. Absent `favicon` ⇒ no `icons` key at all — byte-identical to
 * before this field existed. An inline `data:` favicon over
 * MAX_INLINE_FAVICON_CHARS counts as absent (V7.250, see ./faviconGuard.ts),
 * so Next's /icon and /apple-icon convention routes serve instead.
 *
 * SEO demo-safety: a pre-cutover demo (or prospect) emits `noindex, nofollow`
 * on every page and NO canonical (owner decision 2026-10-10, W25-12a: no
 * canonical to another host). It used to point the canonical at `sourceUrl`,
 * meant to be the prospect's original site; on our own kit demos that field
 * held `https://vivreal.io` (an old site-loader write of the kit blueprint's
 * `meta.sourceUrl` placeholder, which the loader now nulls for a kit), so four
 * demos named our home page as the canonical of their content. The noindex
 * already withholds the demo, and a self canonical on a noindex page says
 * nothing, so none is emitted: comparing hosts would trust the stored
 * `canonicalUrl` the origin resolver reads first, which is the field a demo
 * carries stale. A non-demo adds neither key and is byte-identical to before.
 *
 * Search Console verification (discovery batch 3.7): the owner's code becomes
 * `<meta name="google-site-verification">` on every page (Google checks the
 * home page; Next escapes the attribute). No code, or a malformed one, adds no
 * key, byte-identical to before.
 */
export function buildRootMetadata(siteData: SiteData, basePath: string = SITE_BASE_PATH): Metadata {
  // F270 (TP-5): with a base path, `metadataBase` carries it, and Next joins
  // its pathname onto every relative metadata URL (resolve-url.js).
  const origin = resolveSitePublicBase(siteData, { surface: 'deployed' });
  // DEGRADED READ ⇒ ASSERT NOTHING ABOUT INDEXING.
  //
  // Unlike robots.txt and the sitemap this does NOT throw, and the difference
  // is deliberate. Those two are whole routes whose entire content is a durable
  // claim, so refusing them costs nothing that was worth serving. This function
  // supplies metadata for a page that may still render usefully, and the page
  // route makes its own availability decision (`assertUpstreamHealthy`).
  // Throwing here would take the decision away from it.
  //
  // Omitting the key is the honest answer, and it is the pattern
  // `pageIndexing.ts` already establishes for exactly this reason: `{}` rather
  // than `{ robots: undefined }`, because an absent directive means "whatever
  // you already knew about this page" while a present one is a fresh
  // instruction. `noindex` is a REMOVAL directive, so emitting it from data we
  // failed to read is how a five-minute wobble turns into a deindexing.
  //
  // The `alternates` canonical is dropped with it: a degraded read has no
  // `sourceUrl`, and pointing a canonical anywhere from unknown data would be
  // the same class of mistake.
  if (isDegradedSiteData(siteData)) {
    return {
      ...(origin && { metadataBase: new URL(origin) }),
    };
  }
  const demo = isDemoSite(siteData);
  const favicon = resolveServableFavicon(siteData.favicon);
  // F582: a stored favicon wins as before; a base-path site with none links its
  // own convention routes under its path.
  const pathIcons = favicon ? undefined : basePathIcons(basePath);
  return {
    ...(origin && { metadataBase: new URL(origin) }),
    ...(favicon && { icons: { icon: favicon } }),
    ...(pathIcons && { icons: pathIcons }),
    ...(demo && { robots: { index: false, follow: false } }),
    ...googleVerificationMetadata(siteData.googleSiteVerification),
  };
}
