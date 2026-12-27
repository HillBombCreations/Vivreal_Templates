import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Release E (hosting design 6.3): the pages under /sr/[site]/[v] are ISR with no render-mode gate
// call, and each binds its site from its params before it reads anything. Read from each page's own
// route segment config and entry points, the things Next decides the render mode from; the served
// proof (a second GET answers x-nextjs-cache: HIT) is SS-5's on each origin.

const DIR = new URL('./[site]/[v]/', import.meta.url);
const read = (rel: string) => fs.readFileSync(new URL(rel, DIR), 'utf8');
/** Source without comments, so a comment that names the gate never counts as a call. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'`])\/\/.*$/gm, '$1');

const READS_REQUEST = /import\s*\{[^}]*\b(headers|cookies)\b[^}]*\}\s*from ["']next\/headers(\.js)?["']/;

interface Verdict {
  isr: boolean;
  why: string[];
}

/**
 * Whether a page's source declares an ISR route: revalidate 300, no render-mode gate, nothing that
 * forces it dynamic, `generateStaticParams` returning nothing when the file sits in its own dynamic
 * segment (U-SS-4: a layout's alone leaves a child dynamic segment dynamic), and its site bound from
 * its params (`enterSiteRoute`) before its first site read.
 */
function isrVerdict(source: string, opts: { ownDynamicSegment: boolean }): Verdict {
  const c = code(source);
  const why: string[] = [];
  if (!/export const revalidate = 300;/.test(c)) why.push('no revalidate = 300');
  if (/enforceDynamicUnlessIsr\s*\(/.test(c)) why.push('calls the render-mode gate');
  if (/export const dynamic\s*=\s*["']force-dynamic["']/.test(c)) why.push('force-dynamic');
  if (/export const fetchCache/.test(c)) why.push('fetchCache set');
  // `draftMode()` is prerender-safe (the layout reads it); `headers()` and `cookies()` make a route dynamic.
  if (READS_REQUEST.test(c)) why.push('reads request headers or cookies');
  if (opts.ownDynamicSegment && !/export async function generateStaticParams\([^)]*\)[^\n]*\{\s*return \[\];\s*\}/.test(c)) {
    why.push('no generateStaticParams returning []');
  }
  // Each entry point (the page, its generateMetadata) binds its own site before its first site read:
  // Next renders them in parallel, so none may rely on another having bound.
  const entries = [...c.matchAll(/export default async function|export async function generateMetadata|export const generateMetadata = async/g)];
  if (entries.length === 0) why.push('no entry point found');
  for (const entry of entries) {
    const start = entry.index ?? 0;
    // The body ends at the first column-0 closing brace that ends a line (`}: {` closes the params, not the body).
    const close = c.slice(start).search(/\n\};?\n/);
    const body = c.slice(start, close < 0 ? undefined : start + close);
    const enter = body.indexOf('enterSiteRoute(');
    const firstRead = body.search(/getSiteData\(|clientFetch|getCollectionItems\(/);
    if (enter < 0) why.push(`${entry[0]} never binds its site`);
    else if (firstRead >= 0 && firstRead < enter) why.push('reads site data before binding its site');
  }
  // One allowed `connection()`: the item page's never-a-real-address sentinel, inside its own `if`.
  const connections = [...c.matchAll(/await connection\(\)/g)].length;
  const sentinel = /if \(isDetailSentinel\([^)]*\)\) \{\s*await connection\(\);/.test(c) ? 1 : 0;
  if (connections - sentinel > 0) why.push('calls connection()');
  return { isr: why.length === 0, why };
}

const ISR_PAGES: [string, boolean][] = [
  ['page.tsx', false],
  ['[slug]/page.tsx', true],
  ['[slug]/[itemId]/page.tsx', true],
  ['[...segments]/page.tsx', true],
  ['domains/page.tsx', false],
];

for (const [rel, ownDynamicSegment] of ISR_PAGES) {
  test(`ALLOW: /sr/[site]/[v]/${rel} is ISR with no gate call and binds its site first`, () => {
    const verdict = isrVerdict(read(rel), { ownDynamicSegment });
    assert.deepEqual(verdict.why, []);
    assert.equal(verdict.isr, true);
  });
}

test('ALLOW: the HTML root layout binds its site, declares no static params and calls no gate', () => {
  const c = code(read('layout.tsx'));
  assert.match(c, /export async function generateStaticParams\(\)[^\n]*\{\s*return \[\];\s*\}/);
  assert.equal([...c.matchAll(/await enterSiteRoute\(params\)/g)].length, 2, 'the layout and its generateMetadata each bind');
  assert.doesNotMatch(c, /enforceDynamicUnlessIsr\s*\(|force-dynamic/);
  assert.doesNotMatch(c, READS_REQUEST);
});

for (const rel of ['book/page.tsx', 'booking/manage/page.tsx']) {
  test(`/sr/[site]/[v]/${rel} stays per request (plan 3.8) and still binds its site first`, () => {
    const c = code(read(rel));
    assert.match(c, /export const dynamic = "force-dynamic";/);
    assert.doesNotMatch(c, /enforceDynamicUnlessIsr\s*\(/);
    assert.equal([...c.matchAll(/await enterSiteRoute\(params\);\s*await connection\(\);/g)].length, 2);
  });
}

for (const [twin, page] of [['~q/page.tsx', 'page'], ['~q/[slug]/page.tsx', '[slug]/page'], ['~q/[slug]/[itemId]/page.tsx', '[slug]/[itemId]/page']]) {
  test(`TPL-F794 ALLOW: /sr/[site]/[v]/${twin} is the per-request twin of ${page}.tsx: force-dynamic, its entry points re-exported`, () => {
    const c = code(read(twin));
    assert.match(c, /export const dynamic = "force-dynamic";/);
    assert.match(c, new RegExp(`export \\{ default, generateMetadata \\} from "@/app/sr/\\[site\\]/\\[v\\]/${page.replace(/[[\]]/g, (ch) => `\\${ch}`)}";`));
    assert.equal(isrVerdict(read(twin), { ownDynamicSegment: false }).isr, false, 'REFUSE: the twin is never an ISR page');
  });
}

test('REFUSE: the same check refuses the base shape (gate first), force-dynamic, a missing static params and a read before the bind', () => {
  const gated = 'export const revalidate = 300;\nexport default async function P({ params }) {\n  await enforceDynamicUnlessIsr();\n  await enterSiteRoute(params);\n}';
  assert.deepEqual(isrVerdict(gated, { ownDynamicSegment: false }).why, ['calls the render-mode gate']);
  const forced = 'export const dynamic = "force-dynamic";\nexport default async function P({ params }) {\n  await enterSiteRoute(params);\n}';
  assert.deepEqual(isrVerdict(forced, { ownDynamicSegment: false }).why, ['no revalidate = 300', 'force-dynamic']);
  const noParams = 'export const revalidate = 300;\nexport default async function P({ params }) {\n  await enterSiteRoute(params);\n}';
  assert.deepEqual(isrVerdict(noParams, { ownDynamicSegment: true }).why, ['no generateStaticParams returning []']);
  const readFirst = 'export const revalidate = 300;\nexport default async function P({ params }) {\n  const d = await getSiteData();\n  await enterSiteRoute(params);\n}';
  assert.deepEqual(isrVerdict(readFirst, { ownDynamicSegment: false }).why, ['reads site data before binding its site']);
  const metadataUnbound = 'export const revalidate = 300;\nexport default async function P({ params }) {\n  await enterSiteRoute(params);\n}\nexport async function generateMetadata() {\n  return getSiteData();\n}';
  assert.deepEqual(isrVerdict(metadataUnbound, { ownDynamicSegment: false }).why, ['export async function generateMetadata never binds its site']);
  const headersRead = "import { headers } from 'next/headers';\nexport const revalidate = 300;\nexport default async function P({ params }) {\n  await enterSiteRoute(params);\n}";
  assert.deepEqual(isrVerdict(headersRead, { ownDynamicSegment: false }).why, ['reads request headers or cookies']);
  const commentOnly = '// await enforceDynamicUnlessIsr();\nexport const revalidate = 300;\nexport default async function P({ params }) {\n  await enterSiteRoute(params);\n}';
  assert.equal(isrVerdict(commentOnly, { ownDynamicSegment: false }).isr, true, 'a comment naming the gate is not a call');
});

test('ALLOW: the site chrome not-found lives under the site layout; REFUSE: the root not-found reads no site', () => {
  // Next renders the root boundary into every page's payload before the site layout binds its site;
  // a site read there fell back to the request headers and made every ISR page DYNAMIC_SERVER_USAGE.
  assert.match(code(read('not-found.tsx')), /<Navbar\b/);
  const root = code(fs.readFileSync(new URL('../not-found.tsx', import.meta.url), 'utf8'));
  assert.doesNotMatch(root, /getSiteData|currentSite|Navbar|Footer|@\/lib\/api/);
});

test('no page is left at the app root: the seven pages and the root layout moved under /sr/[site]/[v]', () => {
  const root = new URL('../', import.meta.url);
  for (const gone of ['page.tsx', 'layout.tsx', '[slug]', '[...segments]', 'book', 'booking', 'domains']) {
    assert.equal(fs.existsSync(new URL(gone, root)), false, `${gone} is still at the app root`);
  }
});
