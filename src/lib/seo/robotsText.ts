/**
 * The robots.txt body and its cache lifetime (TPL-COST-1).
 *
 * WHY A ROUTE AND NOT NEXT'S `robots.ts`. Next writes the metadata route's
 * Cache-Control itself (`public, max-age=0, must-revalidate`) and gives the
 * file no way to change it, so no edge ever kept an answer and two uptime
 * checks alone reached the server about 9,000 times a day.
 *
 * The text is written the way Next wrote it, so a crawler reads the same bytes;
 * `src/app/robots.txt/route.test.ts` compares it with Next's own writer. Only
 * the fields `buildRobotsPolicy` sets are written.
 *
 * Pure, so it runs under `node --test`.
 */
import type { MetadataRoute } from 'next';

/**
 * Five minutes at the edge. Never leave the header off instead: no publish
 * clears the edge, and vivreal.io's front door keeps an answer that names no
 * lifetime for a day (its cache policy's DefaultTTL). `max-age=0`: a crawler or
 * a browser still asks every time. No `stale-while-revalidate`, which would let
 * an old answer outlive the five minutes. `stale-if-error=0`: without it
 * CloudFront answers an outage with the expired copy as a 200, and this file is
 * most of vivreal.io's requests, so its 5xx alarm would count too few to fire.
 */
export const ROBOTS_CACHE_CONTROL = 'public, max-age=0, s-maxage=300, stale-if-error=0';

/** What Next sent: stored by no edge. For an answer built from a kept copy because the live read failed. */
export const ROBOTS_UNSTORED_CACHE_CONTROL = 'public, max-age=0, must-revalidate';

const list = (value: string | string[] | undefined): string[] => (value === undefined ? [] : Array.isArray(value) ? value : [value]);

export function robotsText({ rules, sitemap }: Pick<MetadataRoute.Robots, 'rules' | 'sitemap'>): string {
  const groups = (Array.isArray(rules) ? rules : [rules]).map((rule) =>
    [
      ...list(rule.userAgent ?? '*').map((agent) => `User-Agent: ${agent}\n`),
      ...list(rule.allow).map((path) => `Allow: ${path}\n`),
      ...list(rule.disallow).map((path) => `Disallow: ${path}\n`),
      '\n',
    ].join(''),
  );
  return [...groups, ...list(sitemap).map((url) => `Sitemap: ${url}\n`)].join('');
}
