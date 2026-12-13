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
 *
 * TPL-7 (D-W2-31) moved the look decision into Templates' own
 * `lookSiblingItems(shell, items)` (a table keyed by the engine's look ids, with
 * no engine runtime import), so the route calls no engine look check now; the
 * engine's server-safe `hasLookProductPage` is still probed below as the
 * engine's own check, and `lookSiblingItems.test.ts` holds the table to it.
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

/** TPL-7: the route hands the shell itself to Templates' `lookSiblingItems`, which calls no engine export. */
const WIRING = /collectionItems=\{lookSiblingItems\(storefrontConfig\?\.shell,\s*unscopedItems\)\}/;
/** The engine's server-safe look check, probed under the server line as the engine's own control. */
const LOOK = { fn: 'hasLookProductPage', nullCheck: false };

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
const RESULT = probe(CALLS, LOOK);

test('D-W2-15 control: the route calls engine functions on the server', () => {
  assert.ok(CALLS.length >= 1, `the route calls engine functions: ${CALLS.join(', ')}`);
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

test("D-W2-15 REFUSE: the engine's look check runs on the server without throwing, for a look and for a standard page", () => {
  assert.equal(RESULT.looks.look.threw, undefined, `look shell: ${RESULT.looks.look.threw}`);
  assert.equal(RESULT.looks.standard.threw, undefined, `standard page: ${RESULT.looks.standard.threw}`);
  assert.equal(RESULT.looks.look.value, true, 'control: the engine knows the look');
  assert.equal(RESULT.looks.standard.value, false);
});

test('TPL-7 wiring: the route hands the shell to lookSiblingItems, a Templates module with no engine runtime import', () => {
  assert.match(ROUTE, WIRING);
  assert.equal((ROUTE.match(/collectionItems=\{/g) ?? []).length, 1, 'one pool, through lookSiblingItems only');
  const helper = stripComments(fs.readFileSync(new URL('../../../../../../lib/detail/lookSiblingItems.ts', import.meta.url), 'utf8'));
  const runtimeImports = [...helper.matchAll(/^import\s+(?!type\s)[^;]*from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  assert.deepEqual(runtimeImports, [], 'lookSiblingItems imports nothing at run time, so a server component may call it');
  assert.match(helper, /^import type \{[^}]*\} from '@hillbombcreations\/site-renderer';/m, 'control: the reader sees its type import');
});

test('D-W2-15 with F916 and TPL-7 ALLOW: a venue look that draws the product page sends its Seasons shelf', () => {
  const items = [{ id: 'a', title: 'Spring', source: 'collection' as const, raw: { shelf: 'Seasons', rates: ['Weekdays: $100'] } }];
  assert.deepEqual(lookSiblingItems(LOOK_SHELL, items), [{ id: '', title: 'Spring', source: 'collection', raw: { shelf: 'Seasons', rates: ['Weekdays: $100'] } }]);
});

test('D-W2-15 with F916 and TPL-7 REFUSE: a standard product page sends none', () => {
  const items = [{ id: 'a', title: 'Spring', source: 'collection' as const, raw: { shelf: 'Seasons' } }];
  assert.equal(lookSiblingItems('not-a-look', items), undefined);
  assert.equal(lookSiblingItems(undefined, items), undefined);
});
