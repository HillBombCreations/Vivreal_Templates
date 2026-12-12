import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Release E TPL-HEADERS-GATE (phase 0 fix 3 after part A5, `db683635`; F-SS-13): every page under
// /sr/[site]/[v] that is ISR returns no static params, so its first request is an on-demand
// prerender, where a request read (`headers()`, `cookies()`, `connection()` or `searchParams`)
// answers 500 "Page changed from static to dynamic at runtime". Each such read in these pages runs
// only behind the gate (`mayReadQuery()`). The product read's `headers()` is
// `src/lib/api/botVerdictRead.test.ts`; the served proof is the walk's (a shop and a product page
// 200, then HIT).

const DIR = new URL('./[site]/[v]/', import.meta.url);
/** Source without comments, so a comment that names a read never counts. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'`])\/\/.*$/gm, '$1');

/** The ISR pages (book and booking/manage are per request: every read is allowed there). */
const ISR_PAGES = ['page.tsx', '[slug]/page.tsx', '[slug]/[itemId]/page.tsx', '[...segments]/page.tsx', 'domains/page.tsx'];

/** The request reads in `source` that are not behind the gate, each named. */
function ungatedReads(source: string): string[] {
  const c = code(source);
  const out: string[] = [];
  const all = (re: RegExp) => [...c.matchAll(re)].length;
  const sp = all(/await searchParams\b/g);
  const spGated = all(/mayReadQuery\(\) \? \(\(await searchParams\) \?\? \{\}\) : \{\}/g);
  if (sp > spGated) out.push(`searchParams x${sp - spGated}`);
  const conn = all(/await connection\(\)/g);
  const connGated = all(/if \(mayReadQuery\(\)\) await connection\(\);/g);
  if (conn > connGated) out.push(`connection() x${conn - connGated}`);
  for (const name of ['headers', 'cookies']) {
    const n = all(new RegExp(`\\b${name}\\(\\)`, 'g'));
    if (n > 0) out.push(`${name}() x${n}`);
  }
  return out;
}

for (const rel of ISR_PAGES) {
  test(`ALLOW: /sr/[site]/[v]/${rel} reads the request only behind mayReadQuery()`, () => {
    assert.deepEqual(ungatedReads(fs.readFileSync(new URL(rel, DIR), 'utf8')), []);
  });
}

test('the item page holds the two gated redirect reads (show and team)', () => {
  const c = code(fs.readFileSync(new URL('[slug]/[itemId]/page.tsx', DIR), 'utf8'));
  for (const who of ['resolvedShow', 'resolvedMember']) {
    assert.match(c, new RegExp(`readableRedirectTarget\\(slug, ${who}\\.segment, mayReadQuery\\(\\) \\? \\(\\(await searchParams\\) \\?\\? \\{\\}\\) : \\{\\}\\)`));
  }
});

test('REFUSE: the check refuses the ungated shapes (redirect query, connection, headers() and cookies())', () => {
  assert.deepEqual(
    ungatedReads('permanentRedirect(readableRedirectTarget(slug, resolvedShow.segment, (await searchParams) ?? {}));'),
    ['searchParams x1'],
  );
  assert.deepEqual(ungatedReads('await connection();'), ['connection() x1']);
  assert.deepEqual(ungatedReads('const h = await headers();\nconst j = await cookies();'), ['headers() x1', 'cookies() x1']);
  assert.deepEqual(ungatedReads('// await connection();\n/* await headers() */'), [], 'a comment is not a read');
  assert.deepEqual(
    ungatedReads('const sp = pageReadsQuery(p) && mayReadQuery() ? ((await searchParams) ?? {}) : {};\nif (mayReadQuery()) await connection();'),
    [],
    'the gated forms pass',
  );
});
