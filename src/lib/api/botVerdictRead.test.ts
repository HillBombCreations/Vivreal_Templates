/**
 * Release E TPL-HEADERS-GATE (phase 0 fix 3 after part A5, `db683635`; F-SS-13): the product read's bot verdict never calls
 * `headers()` inside an on-demand prerender, where the call answered 500 ("Page changed from static to dynamic at
 * runtime ... reason: headers", a shop page on the function). Run under Next's REAL work stores, with
 * the gate built exactly as `queryReadGate.ts` builds it (its own test pins that source; it cannot load here: its
 * Next specifiers have no extension). The served proof (a shop page 200, then HIT) is the walk's (TPL-HEADERS-GATE).
 *
 * The Next imports are dynamic and ordered after the AsyncLocalStorage global, as in `previewToken.test.ts`
 * (Next's storage modules capture it at load time).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { WorkStore } from 'next/dist/server/app-render/work-async-storage.external';
import { readBotVerdictWith, type VerdictHeaders } from './botVerdictRead.ts';
import { queryReadAllowed } from '../queryReadDecision.ts';
import { BOT_VERDICT_HEADER } from '../botVerdict.ts';

// `as unknown as`: a Node lib declares no `AsyncLocalStorage` on `globalThis`; Next puts it there at runtime.
const globalWithAls = globalThis as unknown as { AsyncLocalStorage?: typeof AsyncLocalStorage };
globalWithAls.AsyncLocalStorage ??= AsyncLocalStorage;

const { headers } = await import('next/headers.js');
const { workAsyncStorage } = await import('next/dist/server/app-render/work-async-storage.external.js');
const { workUnitAsyncStorage } = await import('next/dist/server/app-render/work-unit-async-storage.external.js');

/** The gate as `mayReadQuery()` builds it: the pure decision over Next's two stores, false on a throw. */
function realGate(): boolean {
  try {
    return queryReadAllowed(workUnitAsyncStorage.getStore(), workAsyncStorage.getStore());
  } catch {
    return false;
  }
}

type TestWorkStore = WorkStore & { dynamicUsageDescription?: string };

/** A work store shaped like the one a static generation pass creates (only the fields `headers()` reads). */
function makeWorkStore(isBuildTimePrerendering: boolean): TestWorkStore {
  // `as unknown as`: WorkStore declares ~30 fields a real render populates; `headers()` reads these.
  return {
    route: '/sr/[site]/[v]/[slug]',
    forceStatic: false,
    forceDynamic: false,
    dynamicShouldError: false,
    isBuildTimePrerendering,
  } as unknown as TestWorkStore;
}

/**
 * Run `fn` as Next runs a prerender of a static route: work unit `prerender-legacy`. At run time
 * (`isBuildTimePrerendering` false) this is the on-demand render of a `/sr/` page's first request.
 */
async function underPrerender<T>(isBuildTimePrerendering: boolean, fn: () => Promise<T>) {
  const store = makeWorkStore(isBuildTimePrerendering);
  // `as unknown as`: the prerender store union is not exported.
  const unit = { type: 'prerender-legacy', phase: 'render', rootParams: {}, implicitTags: undefined, revalidate: 300 } as unknown as Parameters<
    typeof workUnitAsyncStorage.run
  >[0];
  return workAsyncStorage.run(store, () =>
    workUnitAsyncStorage.run(unit, async () => {
      try {
        return { store, unit: unit as unknown as { revalidate: number }, result: await fn() };
      } catch (error) {
        return { store, unit: unit as unknown as { revalidate: number }, error };
      }
    }),
  );
}

/** Run `fn` as Next runs a live request render whose request carries `requestHeaders`. */
async function underRequest<T>(requestHeaders: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const store = makeWorkStore(false);
  // `as unknown as`: the request store type is not exported; `headers()` reads `.headers` and `.type`.
  const unit = { type: 'request', phase: 'render', headers: new Headers(requestHeaders), implicitTags: undefined } as unknown as Parameters<
    typeof workUnitAsyncStorage.run
  >[0];
  return workAsyncStorage.run(store, () => workUnitAsyncStorage.run(unit, fn));
}

/** A `headers()` stand-in that counts its calls and answers the given verdict. */
function spyHeaders(verdict: string | null) {
  const spy = { calls: 0 };
  const read = async (): Promise<VerdictHeaders> => {
    spy.calls += 1;
    return { get: (name: string) => (name === BOT_VERDICT_HEADER ? verdict : null) };
  };
  return { spy, read };
}

test('CONTROL: Next\'s real headers() inside an on-demand prerender aborts it and marks the page dynamic', async () => {
  // Without this the REFUSE below would be vacuous: it proves the harness sees the 500's cause.
  const { store, unit, error } = await underPrerender(false, async () => {
    await headers();
    return null;
  });
  assert.ok(error, 'headers() must throw during a prerender');
  assert.equal(store.dynamicUsageDescription, 'headers', 'Next recorded the dynamic usage');
  assert.equal(unit.revalidate, 0, 'Next marked the render dynamic (the "static to dynamic" 500 at run time)');
});

test('REFUSE: in an on-demand prerender the verdict is 0 and headers() is never called', async () => {
  const { spy, read } = spyHeaders('1');
  const { result, error } = await underPrerender(false, () => readBotVerdictWith(realGate, read));
  assert.equal(error, undefined);
  assert.equal(result, '0', 'no visitor verdict on a shared cached page');
  assert.equal(spy.calls, 0, 'headers() called 0 times');
});

test('REFUSE: with Next\'s real headers(), the on-demand prerender is never marked dynamic', async () => {
  const { store, unit, result, error } = await underPrerender(false, () => readBotVerdictWith(realGate, headers));
  assert.equal(error, undefined);
  assert.equal(result, '0');
  assert.equal(store.dynamicUsageDescription, undefined, 'no dynamic usage recorded');
  assert.equal(unit.revalidate, 300, 'the page keeps its revalidate: it caches');
});

test('REFUSE: with no work store at all (no request scope) the verdict is 0 and headers() is never called', async () => {
  const { spy, read } = spyHeaders('1');
  assert.equal(await readBotVerdictWith(realGate, read), '0');
  assert.equal(spy.calls, 0);
});

test('ALLOW: a request render reads the verdict the middleware set, through Next\'s real headers()', async () => {
  assert.equal(await underRequest({ [BOT_VERDICT_HEADER]: '1' }, () => readBotVerdictWith(realGate, headers)), '1');
  assert.equal(await underRequest({ [BOT_VERDICT_HEADER]: '0' }, () => readBotVerdictWith(realGate, headers)), '0');
  assert.equal(await underRequest({}, () => readBotVerdictWith(realGate, headers)), '0', 'absent header: not a bot');
  const { spy, read } = spyHeaders('1');
  assert.equal(await underRequest({}, () => readBotVerdictWith(realGate, read)), '1');
  assert.equal(spy.calls, 1, 'headers() called once');
});

test('ALLOW: the build\'s own prerender still reads it (the read makes that page bail to dynamic, as before)', async () => {
  const { spy, read } = spyHeaders('1');
  const { result } = await underPrerender(true, () => readBotVerdictWith(realGate, read));
  assert.equal(result, '1');
  assert.equal(spy.calls, 1);
});

test('a read that throws fails open to 0', async () => {
  const verdict = await underRequest({}, () =>
    readBotVerdictWith(realGate, async () => {
      throw new Error('no request scope');
    }),
  );
  assert.equal(verdict, '0');
});

test('client.ts reads the verdict only through this decision, with the gate the query reads use', () => {
  const src = fs.readFileSync(new URL('./client.ts', import.meta.url), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'`])\/\/.*$/gm, '$1');
  assert.match(code, /export async function readBotVerdict\(\): Promise<'0' \| '1'> \{\s*return readBotVerdictWith\(mayReadQuery, headers\);\s*\}/);
  assert.match(code, /import \{ mayReadQuery \} from '\.\.\/queryReadGate';/);
  // The one other `headers()` call is the visitor token for a route handler's WRITE (TPL-F416-1),
  // never reached by a render read (a GET or HEAD sends no visitor token).
  assert.equal([...code.matchAll(/\bheaders\(\)/g)].length, 1, 'only the write path reads headers()');
  assert.match(code, /async function requestViewerHeaders\(\)[^{]*\{\s*try \{\s*return viewerHeaders\(await headers\(\),/);
  assert.match(code, /method === 'GET' \|\| method === 'HEAD' \? \{\} : await requestViewerHeaders\(\)/);
  assert.equal([...'const h = await headers();'.matchAll(/\bheaders\(\)/g)].length, 1, 'control: the count sees a call');
});
