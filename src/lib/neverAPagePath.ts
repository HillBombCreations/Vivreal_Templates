/**
 * Scanner probe paths, answered 404 by middleware so an upstream outage
 * cannot turn them into 5xx.
 *
 * WHY: during a VR_Client_API outage `getSiteData()` holds
 * `FALLBACK_SITE_DATA`, and the page layer deliberately answers 5xx rather
 * than 404 (`./api/siteData/degraded.ts`), so an outage can never deindex a
 * live page. Correct for a plausible slug. For a scanner probe such as
 * `/ebkid.php` it turns a harmless miss into a 500: on 2026-10-17 two customer
 * sites answered 131 probes with 500 in one 17 minute outage
 * (vivreal-hq docs/projects/next-release-v7/research-site-5xx-2026-10-17.md).
 *
 * TWO RULES, because only one of them is data-free:
 *   - `isNeverAPagePath`: directory and dot-file names, lockfiles and source
 *     maps outside `/_next/static/`. These can never be a
 *     page or a redirect worth keeping, so middleware 404s them before any
 *     site data is read.
 *   - `hasProbeExtension`: a segment ending `.php/.asp/.aspx/.jsp/.cgi`. This
 *     is NOT data-free. Site_Migrator's `buildRedirectMap` writes
 *     `{ from: '/about.php', to: '/about' }` for a migrated legacy site, the
 *     301 that keeps its inbound links, so middleware reads the edge map's
 *     redirects first and 404s only when none matches (or the map is
 *     unavailable). See `middleware.ts`.
 *
 * WHAT IS SAFE TO LIST, and why every rule is exact rather than a substring:
 * neither the site schema (`slug: String`), VR_Secure_API (`slug:
 * Joi.string()`) nor the portal's manual slug field constrains a slug's
 * characters, so the guarantee comes from this list being narrow, not from
 * validation upstream. Hence:
 *   - Extensions match the END of a segment, any segment, because probes put
 *     the script mid-path too (`/magento/index.php/admin` was one of the
 *     2026-10-17 500s). No Templates route has a segment ending in one
 *     (`robots.txt`, `sitemap.xml`, `sitemaps/<n>.xml`, `llms.txt`,
 *     `favicon.ico`, `feeds/schedule.ics`, `.well-known/*`), and no stored
 *     page slug contains one (census 2026-10-19: 511 slugs across all 24 site
 *     documents, zero with a `.` at all).
 *   - Directory names match the WHOLE first segment, so a page slugged
 *     `wp-engine-review` or `cgi-bin-guide` still renders. `/wp-*` is
 *     deliberately not a blanket prefix: `nameToSlug("WP Engine")` is
 *     `wp-engine`, a slug the portal will produce. A page named exactly
 *     "WP Admin" or "cgi-bin" would also produce a listed name; the fleet has
 *     none (same census), and that trade is accepted, not impossible.
 *   - Prefixes match the START of the first segment and each ends in or
 *     starts with a `.`, which the portal's `nameToSlug` never emits (it
 *     emits `[a-z0-9-]` only). Hence `wp-config.` with the dot: bare
 *     `wp-config` would catch `/wp-configuration-guide`. `.well-known` is not
 *     listed, it is a real route.
 *   - An extension written with an encoded dot (`/x%2Ephp`) matches neither rule
 *     and keeps the page layer's behaviour. That fails safe.
 *
 * Plain `.ts`, no Next import, so the node test runner loads it directly.
 */

const PROBE_EXTENSIONS: readonly string[] = Object.freeze(['.php', '.asp', '.aspx', '.jsp', '.cgi']);

const PROBE_FIRST_SEGMENTS: ReadonlySet<string> = new Set([
  'wp-admin',
  'wp-content',
  'wp-includes',
  'wp-json',
  'cgi-bin',
  'phpmyadmin',
]);

// `wp-config.` covers `wp-config.php.bak` and the other backup suffixes
// scanners try. Dot-file names (`.env*`, `.git`, `.aws`) are the dot-segment
// rule below, at any depth.
const PROBE_FIRST_SEGMENT_PREFIXES: readonly string[] = Object.freeze(['wp-config.']);

/**
 * TEMPLATES-5 R1 (vivreal-hq triage-sentry-clickup-2026-10-22.md): one scanner
 * burst sent `/html/.git/config`, lockfiles and `*.js.map` to a site, each
 * read site data and each fallback render was a Sentry event. Every rule here
 * names a thing no Templates route, public file or page slug can be:
 *   - a segment starting with `.` at ANY depth, except `.well-known` (a real
 *     route: llms.txt, mcp.json). The portal's `nameToSlug` emits
 *     `[a-z0-9-]` only and the 2026-10-19 census found zero stored slugs with
 *     a `.` at all, so a leading dot is never a page. Covers `.env*`,
 *     `.git/`, `.DS_Store` and the rest without listing them, the dot plain or
 *     encoded (`%2e`). A part that is only dots never gets this far: the server
 *     judges the address as the visitor sent it, which the adapter's header still
 *     holds, and refuses it (`scripts/origin-serve.cjs`, `refuseDotSegments`).
 *   - a segment ending `.lock`, or named as a package-manager manifest or
 *     lockfile (npm, pnpm, yarn, bun, composer, bundler). They live in the
 *     repo, never in `public/`, so no site serves one at any depth.
 *   - a last segment ending `.map` anywhere but `/_next/static/`, the only
 *     place Next emits source maps. Checked against the original-case
 *     pathname, because Next's own path is case-sensitive.
 */
const PROBE_SEGMENT_NAMES: ReadonlySet<string> = new Set([
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'composer.json',
  'composer.lock',
  'gemfile.lock',
]);
const PROBE_SEGMENT_SUFFIX = '.lock';
const SOURCE_MAP_SUFFIX = '.map';
const NEXT_STATIC_PREFIX = '/_next/static/';
const WELL_KNOWN_SEGMENT = '.well-known';

/** A dot written as its code, once or more times over (the segments are lower case). */
const ENCODED_DOT = /%(?:25)*2e/g;

function isProbeSegment(written: string): boolean {
  const segment = written.replace(ENCODED_DOT, '.');
  if (segment.startsWith('.') && segment !== WELL_KNOWN_SEGMENT) return true;
  return PROBE_SEGMENT_NAMES.has(segment) || segment.endsWith(PROBE_SEGMENT_SUFFIX);
}

function isDecodable(pathname: string): boolean {
  try {
    decodeURIComponent(pathname);
    return true;
  } catch {
    // URIError: a malformed escape or an invalid UTF-8 sequence, never a page address.
    return false;
  }
}

function pathSegments(pathname: string): string[] {
  return pathname.toLowerCase().split('/').filter(Boolean);
}

/**
 * True when `pathname` (a URL pathname, as `request.nextUrl.pathname` gives
 * it) starts with a probe directory, or holds a dot-file, lockfile or stray
 * source-map segment, which no page, code route or authored redirect can need. Data-free. Case-insensitive, since
 * scanners vary case and no real route depends on it.
 */
export function isNeverAPagePath(pathname: string): boolean {
  return neverAPageReason(pathname) !== null;
}

/**
 * Why `pathname` is never a page, or null when it may be one (release E walk, TPL-2, D-W2-16):
 * `undecodable` is an address that cannot be decoded, the one case a real visitor reaches (a
 * mangled link), answered with a small page; `probe` is a scanner's path, answered with the text.
 */
export type NeverAPageReason = 'undecodable' | 'probe';

export function neverAPageReason(pathname: string): NeverAPageReason | null {
  // Release E, F927: an address that cannot be decoded (a scanner's `/%c0`) is no page; the page
  // layer's decode would throw and answer 500, which counted as a server error.
  if (!isDecodable(pathname)) return 'undecodable';
  const segments = pathSegments(pathname);
  if (segments.length === 0) return null;

  const first = segments[0];
  if (PROBE_FIRST_SEGMENTS.has(first)) return 'probe';
  if (PROBE_FIRST_SEGMENT_PREFIXES.some((prefix) => first.startsWith(prefix))) return 'probe';
  if (segments.some(isProbeSegment)) return 'probe';
  const sourceMap = segments[segments.length - 1].endsWith(SOURCE_MAP_SUFFIX) && !pathname.startsWith(NEXT_STATIC_PREFIX);
  return sourceMap ? 'probe' : null;
}

/**
 * True when any segment of `pathname` ends in a server-script extension. Not
 * a page, but possibly an authored redirect's `from`, so the caller must
 * check the site's redirects before answering 404.
 */
export function hasProbeExtension(pathname: string): boolean {
  return pathSegments(pathname).some((segment) =>
    PROBE_EXTENSIONS.some((extension) => segment.endsWith(extension)),
  );
}

export const NEVER_A_PAGE_STATUS = 404;

/**
 * Byte for byte the `Cache-Control` the healthy not-found page carries on the
 * live fleet (measured 2026-10-19, comedycollectivechi.com `/ebkid.php` and
 * `/no-such-page-zz9`, both `private, no-cache, no-store, max-age=0,
 * must-revalidate`). Matching it keeps this 404 out of the Amplify CDN
 * exactly as the healthy one is, so a probe answer can never be served to
 * anyone else from cache.
 */
export const NEVER_A_PAGE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Content-Type': 'text/plain; charset=utf-8',
  'Cache-Control': 'private, no-cache, no-store, max-age=0, must-revalidate',
});

export const NEVER_A_PAGE_BODY = 'Not found';

/**
 * TPL-2 (release E walk, D-W2-16; OQ-WF-4 answered A, mockup MK-WF-2): an address that cannot be
 * decoded is the one never-a-page answer a person reaches (a link mangled in a message), so it gets
 * a small page with a way home instead of 9 bytes of text. Still a 404 with the same no-store
 * `Cache-Control`, and still data-free: the page is a constant (only the home link's base path
 * varies), inline styled, with no script, no font and no site read. Probe paths keep the text.
 */
export const UNREADABLE_ADDRESS_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': NEVER_A_PAGE_HEADERS['Cache-Control'],
});

/** VP-WF WF-W15, word for word. */
export const UNREADABLE_ADDRESS_HEADLINE = "This page isn't here.";
export const UNREADABLE_ADDRESS_LINE = 'The link may be broken.';
export const UNREADABLE_ADDRESS_HOME_LINK = 'Go to the home page';

function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** The page, with its home link at `homeHref` (`sitePath('/')`: `/`, or the base path's home). */
export function unreadableAddressPage(homeHref: string): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${UNREADABLE_ADDRESS_HEADLINE}</title>`,
    '</head>',
    '<body style="margin:0;font-family:Georgia,serif;color:#111827;background:#ffffff">',
    '<main style="text-align:center;padding:48px 16px">',
    `<h1 style="font-size:22px;margin:0 0 8px">${UNREADABLE_ADDRESS_HEADLINE}</h1>`,
    `<p style="margin:0">${UNREADABLE_ADDRESS_LINE} <a href="${escapeAttribute(homeHref)}" style="color:#1d4ed8">${UNREADABLE_ADDRESS_HOME_LINK}</a></p>`,
    '</main>',
    '</body>',
    '</html>',
  ].join('\n');
}
