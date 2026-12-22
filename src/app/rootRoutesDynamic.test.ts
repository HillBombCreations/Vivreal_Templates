import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT_ICON_LINKS, withRootIconLinks } from '../lib/seo/rootMetadata.ts';

// Release E (hosting design 6.3): the root routes stay at the app root, dynamic, and read their site from the
// request through the one site context (T1): none is ISR, none calls the render-mode gate, none
// builds params ahead. The head's icon links are the root routes, declared in metadata.icons.

const APP = path.dirname(fileURLToPath(import.meta.url));
const ROUTE_FILE = /^(route\.tsx?|icon\.tsx|apple-icon\.tsx)$/;

function rootRouteFiles(dir = APP): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (full === path.join(APP, 'sr')) continue;
      out.push(...rootRouteFiles(full));
    } else if (ROUTE_FILE.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'`])\/\/.*$/gm, '$1');

/** Why a root route's source is not a dynamic, request-scoped route (empty: it is one). */
function rootRouteFaults(source: string): string[] {
  const c = code(source);
  const faults: string[] = [];
  if (/export const revalidate\b/.test(c)) faults.push('declares revalidate');
  if (/enforceDynamicUnlessIsr\s*\(/.test(c)) faults.push('calls the render-mode gate');
  if (/generateStaticParams/.test(c)) faults.push('builds params ahead');
  if (/process\.env\.(SITE_ID|API_KEY)\b/.test(c)) faults.push('reads a process-wide site');
  return faults;
}

const files = rootRouteFiles();

test('the root route set is the one design 1.3 T3 names (and none moved under /sr)', () => {
  const rel = files.map((f) => path.relative(APP, f).split(path.sep).join('/')).sort();
  for (const expected of ['icon.tsx', 'apple-icon.tsx', 'robots.txt/route.ts', 'feeds/schedule.ics/route.ts', 'favicon.ico/route.ts', 'sitemap.xml/route.ts', 'sitemaps/[file]/route.ts', 'og/[slug]/route.tsx', 'img/[slug]/[itemId]/route.ts', 'brand/logo/route.ts', 'llms.txt/route.ts', '.well-known/llms.txt/route.ts', '.well-known/mcp.json/route.ts', 'mcp/route.ts', 'api/contact/route.ts', 'api/subscribe/route.tsx']) {
    assert.ok(rel.includes(expected), `${expected} is not at the app root`);
  }
  assert.ok(files.length >= 30, `only ${files.length} root routes found`);
});

for (const file of files) {
  const rel = path.relative(APP, file).split(path.sep).join('/');
  test(`ALLOW: ${rel} is dynamic and request-scoped`, () => {
    assert.deepEqual(rootRouteFaults(fs.readFileSync(file, 'utf8')), []);
  });
}

test('the four that were cached (icon, apple-icon, robots 300 s; the schedule feed 3600 s) now say force-dynamic', () => {
  for (const rel of ['icon.tsx', 'apple-icon.tsx', 'robots.txt/route.ts', 'feeds/schedule.ics/route.ts']) {
    assert.match(code(fs.readFileSync(path.join(APP, rel), 'utf8')), /export const dynamic = ['"]force-dynamic['"]/, rel);
  }
});

test('REFUSE: the same check refuses the base shapes (revalidate, gate, static params, process site)', () => {
  assert.deepEqual(rootRouteFaults("export const revalidate = 300\nexport default async function Icon() {\n  await enforceDynamicUnlessIsr()\n}"), ['declares revalidate', 'calls the render-mode gate']);
  assert.deepEqual(rootRouteFaults('export async function generateStaticParams() { return []; }'), ['builds params ahead']);
  assert.deepEqual(rootRouteFaults('const id = process.env.SITE_ID;'), ['reads a process-wide site']);
  assert.deepEqual(rootRouteFaults('// export const revalidate = 300\nexport const dynamic = "force-dynamic";'), [], 'a comment is not a declaration');
});

test('ALLOW: a site with no favicon of its own links the root icon routes; none names /sr/ or /_h/', () => {
  const meta = withRootIconLinks({ title: 'x' });
  assert.deepEqual(meta.icons, ROOT_ICON_LINKS);
  assert.doesNotMatch(JSON.stringify(meta.icons), /\/sr\/|\/_h\/|\/pk\//);
});

test("REFUSE: a site's own favicon is never replaced by the root links", () => {
  const own = { icon: [{ url: 'https://media.example.test/fav.png' }] };
  assert.deepEqual(withRootIconLinks({ icons: own }).icons, own);
});
