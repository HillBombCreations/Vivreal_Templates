import type { MetadataRoute } from 'next';
import type { SiteData } from '@/types/SiteData';
// Explicit .ts extension (not the `@/` alias): imported directly by
// robotsPolicy.test.ts / demoSafety.test.ts under
// `node --experimental-strip-types --test`, which has no tsconfig `paths`
// resolution. Same convention routeMetadata.ts / rootMetadata.ts follow.
import { isDemoSite } from './demoSafety.ts';
import { isDegradedSiteData, refuseDegradedClaim } from '../api/siteData/degraded.ts';
import { resolveSiteOrigin, resolveSitePublicBase } from '../og/siteOrigin.ts';

/**
 * Release D SEO fold, B1: the sites another app serves under a path of this
 * site's host (vivreal.io's `/help`), from `SITE_PATH_SITES`, which
 * `next.config.ts` checks and inlines into every bundle at BUILD time as
 * `VIVREAL_SITE_PATH_SITES`. Never read from the run-time environment: Amplify
 * compute gets only the names its stored buildSpec copies (CLAUDE.md, the
 * stored-buildSpec trap). Empty on every site that does not set it.
 */
export const SITE_PATH_SITES: readonly string[] = (process.env.VIVREAL_SITE_PATH_SITES ?? '').split(',').filter((entry) => entry !== '');

type RobotsSiteData = Pick<
  SiteData,
  'canonicalUrl' | 'domainName' | 'domainInformation' | 'lifecycleState' | 'degraded'
>;

/**
 * Compose the site-wide robots policy from an already-fetched `siteData`.
 *
 * Lives here rather than inline in `src/app/robots.txt/route.ts` for one
 * reason: that route's site read cannot load in the plain-Node test runner, and
 * mutation testing proved the demo gate below could be deleted with the whole
 * suite still green (review-templates-106.md B2). The gate is single-sourced
 * in this function so `demoSafety.test.ts` can call the real thing instead of
 * asserting on its source text.
 *
 * Distinguishes live-action agent classes (allowed, including the `/mcp`
 * endpoint) from training crawlers (denied), following each vendor's
 * documented bot taxonomy:
 *   - Anthropic: `Claude-User` (live), `Claude-Web` (live), `ClaudeBot` + `anthropic-ai` (training)
 *   - OpenAI: `ChatGPT-User` + `OAI-SearchBot` (live), `GPTBot` (training)
 *   - Perplexity: `PerplexityBot` (live)
 *   - Common Crawl: `CCBot` (training / dataset)
 *   - Apple: `Applebot-Extended` (training opt-out token; `Applebot` itself,
 *     the search crawler, stays on the wildcard)
 *   - Meta: `meta-externalagent` (training). Meta documents this agent as
 *     training AND product indexing, so blocking it may cost Meta shopping
 *     surfaces; the owner accepted that (2026-10-22, D2). `Meta-WebIndexer`,
 *     `facebookexternalhit` and `Meta-ExternalFetcher` stay on the wildcard.
 *   - Google: `Google-Extended` is deliberately NOT listed, so it falls
 *     through to the wildcard rule like any normal crawler. It was denied
 *     (2026-05-25, d8c7acb) as a training opt-out, but Google's crawler docs
 *     (updated 2026-10-15) say the same token also controls grounding in the
 *     Gemini app and Vertex AI, so denying it kept every site out of Gemini
 *     answers. Owner decision 2026-10-22: allow it on every site (customer
 *     sites, vivreal.io, help.vivreal.io), accepting the training trade-off.
 *
 * Crawlers not listed fall through to the wildcard `*` rule, which allows
 * indexing of public content and disallows `/private/` + agent endpoints
 * (so generic search crawlers don't try to follow `/mcp` or `/llms.txt`).
 */
export function buildRobotsPolicy(siteData: RobotsSiteData, pathSites: readonly string[] = SITE_PATH_SITES): MetadataRoute.Robots {
  // DEGRADED READ ⇒ REFUSE. Checked FIRST, before the demo gate below, because
  // `robots.txt` is the single most damaging thing in this app to get wrong
  // from missing data: a `Disallow: /` served with a 200 is an authoritative,
  // cacheable, site-wide instruction, and the upstream recovering does not
  // retract it from a crawler that already read it.
  //
  // Throwing makes the route 5xx. Google keeps using the last robots.txt it
  // successfully fetched when the current one errors, so a transient wobble
  // leaves the site's real policy in force instead of replacing it with a
  // wrong one. That is strictly better than every 200 we could serve here:
  // a permissive policy would un-gate a real demo, and a restrictive one is
  // the deindexing bug.
  if (isDegradedSiteData(siteData)) refuseDegradedClaim('robots.txt');

  // SEO demo-safety: a pre-cutover demo site is a near-duplicate of the
  // prospect's real site, so it must never be indexed. Discovery batch 3.4
  // (2026-10-22): crawlers are now ALLOWED to fetch a demo, and every demo
  // response answers `X-Robots-Tag: noindex, nofollow` (middleware plus the
  // non-HTML route handlers, see `demoRobotsHeader.ts`) beside the page's own
  // robots meta. A `Disallow: /` did the opposite of what it meant: a crawler
  // that may not fetch a page never sees its noindex, so a demo URL linked
  // from elsewhere could still be listed. Still no `Sitemap:` line, so a demo
  // advertises nothing. Cutover flips lifecycleState to 'live' and this reverts
  // to the normal policy below. Fail-safe: a lifecycleState that is present but
  // is not the literal 'live' counts as a demo (see demoSafety.ts).
  if (isDemoSite(siteData)) {
    return { rules: [{ userAgent: '*', allow: '/' }] };
  }

  // `durable`, not `deployed`: a robots.txt `Sitemap:` directive sits in
  // crawler caches for days, so it must never advertise an Amplify build host.
  const siteOrigin = resolveSitePublicBase(siteData, { surface: 'durable' });
  // B1: each site served under a path of this host lists its own sitemap here
  // too, at the host's origin (never under this site's own base path). Live
  // sites only: the demo branch above returned already. With none, the one
  // line below is exactly today's string.
  const hostOrigin = siteOrigin ? resolveSiteOrigin(siteData, { surface: 'durable' }) : '';
  const sitemaps = siteOrigin ? [`${siteOrigin}/sitemap.xml`, ...pathSites.map((entry) => `${hostOrigin}${entry}/sitemap.xml`)] : [];

  return {
    rules: [
      // Default policy for every other crawler. `/llms.txt` is ALLOWED (v5,
      // search R4, seo-visibility gap 24): the site served it with a 200 while
      // this list told every crawler to stay off it, a contradiction. It is a
      // plain index of the site's own public pages, written for AI tools, so
      // there is nothing on it to keep from a crawler. `/mcp` and the MCP
      // descriptor stay disallowed: they are a tool endpoint, not a document.
      // `/.well-known/llms.txt` is the pre-#123 path, now a 301 onto
      // `/llms.txt`; it stays listed so crawlers read the file at its one
      // address.
      {
        userAgent: '*',
        allow: '/',
        disallow: [
          '/private/',
          '/mcp',
          '/.well-known/mcp.json',
          '/.well-known/llms.txt',
        ],
      },

      // Live-action agent classes — allowed everywhere including agent endpoints.
      { userAgent: 'ChatGPT-User', allow: '/' },
      { userAgent: 'OAI-SearchBot', allow: '/' },
      { userAgent: 'PerplexityBot', allow: '/' },
      { userAgent: 'Claude-User', allow: '/' },
      { userAgent: 'Claude-Web', allow: '/' },

      // Training crawlers — denied. These hoover content into training datasets;
      // owners opt into search-time agent discovery via the live-action rules above.
      { userAgent: 'GPTBot', disallow: '/' },
      { userAgent: 'ClaudeBot', disallow: '/' },
      { userAgent: 'anthropic-ai', disallow: '/' },
      { userAgent: 'CCBot', disallow: '/' },
      { userAgent: 'Applebot-Extended', disallow: '/' },
      { userAgent: 'meta-externalagent', disallow: '/' },
    ],
    // A subdomain-only site has no custom domainName, which is the fleet
    // majority; before the resolver took over this line those sites advertised
    // `https://undefined/sitemap.xml` (observed live) or nothing at all, and
    // their sitemaps were empty. Resolving through the shared chain gives them
    // `https://<sub>.vivreal.io/sitemap.xml`. Still conditional: an unknown or
    // refused origin must emit NO directive, because a relative `Sitemap:` value
    // is invalid per the sitemaps.org robots.txt extension.
    ...(sitemaps.length === 1 ? { sitemap: sitemaps[0] } : sitemaps.length > 1 ? { sitemap: sitemaps } : {}),
  };
}
