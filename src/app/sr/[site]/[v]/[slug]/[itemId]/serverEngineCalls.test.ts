/**
 * Release E D-W2-15: every collection item page of a `products` page answered
 * 500 on the shared server. This route is a SERVER component, and F916 had it
 * call the engine's `resolveProductPageShell()`, which lives in a
 * `'use client'` module. Under React Server Components a client module's
 * exports are client references, and calling one throws "Attempted to call
 * resolveProductPageShell() from the server but resolveProductPageShell is on
 * the client". Plain `node --test` ignores the directive, so the earlier tests
 * called the real function and passed.
 *
 * Here the engine entry the route imports is loaded under the server line the
 * way Next draws it (`./testSupport/rscBoundaryLoader.mjs`: React's own client
 * module proxy, the `react-server` condition), in a child process. The route
 * is read as source for two things only: the engine names it calls, and its
 * look check expression, which the child then evaluates exactly as written.
 * F916's intent is held too: the siblings go to the browser for a look that
 * draws the page and for no other.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { stripComments } from '../../../../../../lib/source/stripComments.ts';
import { lookSiblingItems } from '../../../../../../lib/detail/lookSiblingItems.ts';

const ROUTE = stripComments(fs.readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'));
const PROBE = fileURLToPath(new URL('./testSupport/rscBoundaryProbe.mjs', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../../../../../../', import.meta.url));
/** A look that draws its own product page (a venue look reads its seasons from the siblings). */
const LOOK_SHELL = 'windward-house-storefront';

/** The runtime names the route imports from the engine entry (type imports excluded). */
function engineImports(): string[] {
  const names: string[] = [];
  for (const m of ROUTE.matchAll(/^import\s+(type\s+)?\{([^}]*)\}\s+from\s+"@hillbombcreations\/site-renderer";/gm)) {
    if (m[1]) continue;
    for (const part of m[2].split(',')) {
      const spec = part.trim();
      if (spec && !spec.startsWith('type ')) names.push(spec.split(/\s+as\s+/).pop()!.trim());
    }
  }
  return names;
}

/** Of those, the ones the route CALLS (a JSX tag or a value handed on is not a call). */
function calledOnServer(names: string[]): string[] {
  const body = ROUTE.replace(/^import\s[^;]*;/gm, '');
  return names.filter((name) => new RegExp(`(?<![\\w$.])${name}\\s*\\(`).test(body));
}

/** The look check exactly as the route passes it to `lookSiblingItems`. */
function lookCheck(): { fn: string; nullCheck: boolean } {
  const m = ROUTE.match(/collectionItems=\{lookSiblingItems\((\w+)\(storefrontConfig\?\.shell\)(\s*!==\s*null)?,\s*unscopedItems\)\}/);
  assert.ok(m, 'the route hands collectionItems through lookSiblingItems with a look check on the shell');
  return { fn: m[1], nullCheck: Boolean(m[2]) };
}

type ProbeResult = {
  names: { name: string; present: boolean; clientReference: boolean }[];
  looks: { look: { value?: boolean; threw?: string }; standard: { value?: boolean; threw?: string } };
};

function probe(calls: string[], look: { fn: string; nullCheck: boolean }): ProbeResult {
  const out = execFileSync(
    process.execPath,
    ['--conditions=react-server', PROBE, JSON.stringify({ calls, look: { ...look, shell: LOOK_SHELL } })],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120_000 },
  );
  return JSON.parse(out.trim().split(/\r?\n/).pop()!) as ProbeResult;
}

const CALLS = calledOnServer(engineImports());
const LOOK = lookCheck();
const RESULT = probe(CALLS, LOOK);

test('D-W2-15 control: the route calls engine functions on the server, the look check among them', () => {
  assert.ok(CALLS.length >= 2, `the route calls engine functions: ${CALLS.join(', ')}`);
  assert.ok(CALLS.includes(LOOK.fn), `the look check ${LOOK.fn} is one of them`);
  // Positive control for the call reader: a component the route draws as JSX
  // or hands on as a value is imported but never counted as a call.
  assert.ok(engineImports().includes('DetailPageTemplate'));
  assert.ok(!CALLS.includes('DetailPageTemplate'));
  for (const entry of RESULT.names) assert.equal(entry.present, true, `${entry.name} is exported by the engine entry`);
});

test('D-W2-15 control: the loader draws the client line (a client component the route renders is a client reference)', () => {
  const [drawn] = probe(['DetailPageTemplate'], LOOK).names;
  assert.equal(drawn.clientReference, true, 'DetailPageTemplate is a client reference on the server, as in Next');
});

test('D-W2-15 REFUSE: no engine function the item route calls on the server is a client reference', () => {
  const onTheClient = RESULT.names.filter((entry) => entry.clientReference).map((entry) => entry.name);
  assert.deepEqual(onTheClient, [], `called from the server but on the client: ${onTheClient.join(', ')}`);
});

test("D-W2-15 REFUSE: the route's look check runs on the server without throwing, for a look and for a standard page", () => {
  assert.equal(RESULT.looks.look.threw, undefined, `look shell: ${RESULT.looks.look.threw}`);
  assert.equal(RESULT.looks.standard.threw, undefined, `standard page: ${RESULT.looks.standard.threw}`);
});

test('D-W2-15 with F916 ALLOW: a look that draws the product page sends its siblings to the browser', () => {
  assert.equal(RESULT.looks.look.value, true);
  assert.deepEqual(lookSiblingItems(RESULT.looks.look.value!, ['a', 'b']), ['a', 'b']);
});

test('D-W2-15 with F916 REFUSE: a standard product page sends none', () => {
  assert.equal(RESULT.looks.standard.value, false);
  assert.equal(lookSiblingItems(RESULT.looks.standard.value!, ['a', 'b']), undefined);
});
