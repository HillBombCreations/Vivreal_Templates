import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { MetadataRoute } from 'next';

/**
 * Release D SEO fold, B1 (vivreal-hq `audits/ai-search-universal-design.md`
 * (b) Templates): a site lists the sitemaps of the sites it serves under a
 * path. `SITE_PATH_SITES` (a comma list, each entry the base path grammar) is
 * read and checked in `next.config.ts` beside `SITE_BASE_PATH` and inlined as
 * `VIVREAL_SITE_PATH_SITES`; `robotsPolicy` reads only the inlined value.
 *
 * The policy is serialised by Next's own robots writer (`resolveRobots`; the
 * `robots.txt` route's writer answers the same bytes, pinned in
 * `src/app/robots.txt/route.test.ts`), so each assertion is on the
 * `robots.txt` text a crawler reads. The env write on the vivreal app
 * is a separate step under its own GO at D13 (no Amplify change here).
 */

const nodeRequire = createRequire(import.meta.url);
const { resolveRobots } = nodeRequire('next/dist/build/webpack/loaders/metadata/resolve-route-data.js') as { resolveRobots: (data: MetadataRoute.Robots) => string }; // Next's CJS writer, typed by hand

type Policy = (siteData: Record<string, unknown>) => MetadataRoute.Robots;

/** `buildRobotsPolicy` from a fresh module instance, built as a build with `VIVREAL_SITE_PATH_SITES` inlined as `value`. */
async function policyBuiltWith(value: string | undefined): Promise<{ build: Policy; inlined: readonly string[] | undefined }> {
  const prior = process.env.VIVREAL_SITE_PATH_SITES;
  if (value === undefined) delete process.env.VIVREAL_SITE_PATH_SITES;
  else process.env.VIVREAL_SITE_PATH_SITES = value;
  try {
    const fresh = (await import(`./robotsPolicy.ts?pathSites=${encodeURIComponent(value ?? 'unset')}`)) as Record<string, unknown>; // fields checked by the assertions
    return { build: fresh.buildRobotsPolicy as Policy, inlined: fresh.SITE_PATH_SITES as readonly string[] | undefined };
  } finally {
    if (prior === undefined) delete process.env.VIVREAL_SITE_PATH_SITES;
    else process.env.VIVREAL_SITE_PATH_SITES = prior;
  }
}

const VIVREAL = { canonicalUrl: 'https://vivreal.io', lifecycleState: 'live' };
const sitemapLines = (text: string) => text.split('\n').filter((line) => line.startsWith('Sitemap:'));

test('B1 ALLOW: built with /help, a live site lists two Sitemap: lines, its own and the help site\'s', async () => {
  const { build, inlined } = await policyBuiltWith('/help');
  assert.deepEqual(inlined, ['/help'], 'the inlined value is read');
  assert.deepEqual(sitemapLines(resolveRobots(build(VIVREAL))), ['Sitemap: https://vivreal.io/sitemap.xml', 'Sitemap: https://vivreal.io/help/sitemap.xml']);
});

test('B1 REFUSE: a demo site built with the setting lists none', async () => {
  const { build } = await policyBuiltWith('/help');
  for (const lifecycleState of ['demo', null]) {
    assert.deepEqual(sitemapLines(resolveRobots(build({ ...VIVREAL, lifecycleState }))), [], String(lifecycleState));
  }
});

test('B1 CONTROL: unset, robots.txt is byte for byte today\'s (one Sitemap: line, the same rules)', async () => {
  const { build } = await policyBuiltWith(undefined);
  const policy = build(VIVREAL);
  assert.equal(policy.sitemap, 'https://vivreal.io/sitemap.xml', 'the single string form, as before');
  assert.equal(
    resolveRobots(policy),
    [
      'User-Agent: *', 'Allow: /', 'Disallow: /private/', 'Disallow: /mcp', 'Disallow: /.well-known/mcp.json', 'Disallow: /.well-known/llms.txt', '',
      'User-Agent: ChatGPT-User', 'Allow: /', '', 'User-Agent: OAI-SearchBot', 'Allow: /', '', 'User-Agent: PerplexityBot', 'Allow: /', '',
      'User-Agent: Claude-User', 'Allow: /', '', 'User-Agent: Claude-Web', 'Allow: /', '',
      'User-Agent: GPTBot', 'Disallow: /', '', 'User-Agent: ClaudeBot', 'Disallow: /', '', 'User-Agent: anthropic-ai', 'Disallow: /', '',
      'User-Agent: CCBot', 'Disallow: /', '', 'User-Agent: Applebot-Extended', 'Disallow: /', '', 'User-Agent: meta-externalagent', 'Disallow: /', '',
      'Sitemap: https://vivreal.io/sitemap.xml', '',
    ].join('\n'),
  );
});

test('B1: unset or empty, the inlined list is empty', async () => {
  assert.deepEqual((await policyBuiltWith(undefined)).inlined, []);
  assert.deepEqual((await policyBuiltWith('')).inlined, []);
});

/** The SHIPPED config evaluated with `SITE_PATH_SITES` as given; a fresh module instance each time. */
async function shippedConfigWith(value: string | undefined): Promise<{ env?: Record<string, unknown> }> {
  const prior = process.env.SITE_PATH_SITES;
  if (value === undefined) delete process.env.SITE_PATH_SITES;
  else process.env.SITE_PATH_SITES = value;
  try {
    const fresh: { default: { env?: Record<string, unknown> } } = await import(`../../../next.config.ts?pathSites=${encodeURIComponent(value ?? 'unset')}`);
    return fresh.default;
  } finally {
    if (prior === undefined) delete process.env.SITE_PATH_SITES;
    else process.env.SITE_PATH_SITES = prior;
  }
}

test('B1 ALLOW: next.config reads the setting beside SITE_BASE_PATH and inlines it; unset inlines an empty value', async () => {
  assert.equal((await shippedConfigWith('/help')).env?.VIVREAL_SITE_PATH_SITES, '/help');
  assert.equal((await shippedConfigWith('/help,/guides')).env?.VIVREAL_SITE_PATH_SITES, '/help,/guides');
  assert.equal((await shippedConfigWith(undefined)).env?.VIVREAL_SITE_PATH_SITES, '');
});

test('B1 REFUSE: a malformed value fails next.config, so the build fails', async () => {
  for (const value of ['help', '/HELP', '/help/', '/a/b', '/help, /guides', '/help,', ',/help', '/app', '/help,/api']) {
    await assert.rejects(shippedConfigWith(value), { message: `SITE_PATH_SITES must be a comma list of lowercase path segments such as /help, got ${value}` }, value);
  }
});

test('B1: robots reads the inlined name only, never the run-time SITE_PATH_SITES', () => {
  const code = readFileSync(new URL('./robotsPolicy.ts', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(code, /process\.env\.VIVREAL_SITE_PATH_SITES/);
  assert.doesNotMatch(code, /process\.env\.SITE_PATH_SITES/);
});

// REVIEW-NOTES-LATE-D (Templates #233 note 1): one Sitemap: line per site; a repeat, or this site's own base path, fails the build.
test('B1 ALLOW: each listed site gives one Sitemap: line, no line twice', async () => {
  const { readSitePathSites } = await import('../siteBasePath.ts');
  assert.deepEqual(readSitePathSites('/help,/guides'), ['/help', '/guides']);
  assert.deepEqual(readSitePathSites('/guides', '/help'), ['/guides'], 'another path than its own passes on a base path site');
  assert.equal((await shippedConfigWith('/help,/guides')).env?.VIVREAL_SITE_PATH_SITES, '/help,/guides');
});

test('B1 REFUSE: a site named twice, or this site\'s own base path, fails next.config, so the build fails', async () => {
  for (const value of ['/help,/help', '/guides,/help,/guides']) {
    await assert.rejects(shippedConfigWith(value), /^Error: SITE_PATH_SITES names \/[a-z]+ twice, got /, value);
  }
  const { readSitePathSites } = await import('../siteBasePath.ts');
  assert.throws(() => readSitePathSites('/help', '/help'), { message: "SITE_PATH_SITES names this site's own base path /help, got /help" });
  const prior = process.env.SITE_BASE_PATH;
  process.env.SITE_BASE_PATH = '/help';
  try {
    await assert.rejects(shippedConfigWith('/guides,/help'), { message: "SITE_PATH_SITES names this site's own base path /help, got /guides,/help" });
  } finally {
    if (prior === undefined) delete process.env.SITE_BASE_PATH;
    else process.env.SITE_BASE_PATH = prior;
  }
});
