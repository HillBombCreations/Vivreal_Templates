import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readDeadlineFor, RenderReadDeadlineError, withReadDeadline } from './readDeadline.ts';
import { readCachedWithFloor, type FloorSeamDeps } from './floor/seam.ts';
import { createFailureMemo } from './failureMemo.ts';
import { floorHarness } from './floor/testSupport.ts';
import { collectionObjectsPath } from './readPaths.ts';
import { SHELL_READ_DEADLINE_COLD_MS, SHELL_READ_DEADLINE_MS } from '../cacheInvalidation.ts';

/**
 * Site-server capacity T7, review pass 1 B2: a `clientFetchCached` read with no caller signal (a page section's
 * collections, products, shows, team) is raced against the shell's per-read deadline on the REAL awake-time timer
 * (`startAwakeTimeout`, driven here by node's mock timers), through the REAL floor seam `clientFetchCached` runs
 * (`readCachedWithFloor`, with the real failure memo and site floor over an in-memory store). Only the network
 * read is faked. Ids are invented.
 */

const SITE = 'c3'.repeat(12);
const MENU = collectionObjectsPath('menu', { limit: 100 });
const MENU_FLOOR = { items: [{ _id: 'i1', objectValue: { title: 'Lemon Tart' } }], totalCount: 1 };
const LIVE = { items: [{ _id: 'i2', objectValue: { title: 'Plum Cake' } }], totalCount: 1 };
const EMPTY = { items: [] as unknown[], totalCount: 0 };
type Page = typeof EMPTY;

/** One section read, as `clientFetchCached` composes it: the deadline race inside the floor seam. */
function sectionRead(answerAtMs: number | 'hang', deadlineMs: number) {
  const h = floorHarness({ siteId: SITE, kept: { [MENU]: MENU_FLOOR } });
  const deps: FloorSeamDeps = { memo: createFailureMemo(), floor: h.floor, now: Date.now };
  const cut = new AbortController();
  const failures: unknown[] = [];
  const fallbacks: unknown[] = [];
  const upstream = () =>
    new Promise<Page>((resolve) => {
      if (answerAtMs !== 'hang') setTimeout(() => resolve(LIVE), answerAtMs);
    });
  let settled: { value?: Page; error?: unknown } | null = null;
  readCachedWithFloor<Page>(deps, {
    path: MENU,
    fallback: EMPTY,
    floorOptOut: false,
    preview: null,
    read: () => withReadDeadline(deadlineMs, cut, upstream),
    onFailure: (err) => failures.push(err),
    onFallback: (err) => fallbacks.push(err),
  }).then((value) => { settled = { value }; }, (error) => { settled = { error }; });
  return { h, cut, failures, fallbacks, settled: () => settled };
}

/** Let the promise chains run without moving the mocked clock. */
const flush = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/** Advance the mocked clock (timers and Date together) in 100 ms steps, as the awake timer ticks. */
async function advance(ms: number) {
  for (let done = 0; done < ms; done += 100) {
    mock.timers.tick(100);
    await flush();
  }
}

test('B2 ALLOW: a cold section read answered at 6,000 ms (deadline 6,100 minus 100) is served live, its signal never aborted', async (t) => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.after(() => mock.timers.reset());
  const s = sectionRead(SHELL_READ_DEADLINE_COLD_MS - 100, SHELL_READ_DEADLINE_COLD_MS);
  await advance(SHELL_READ_DEADLINE_COLD_MS - 100);
  assert.deepEqual(s.settled(), { value: LIVE });
  assert.equal(s.cut.signal.aborted, false);
  assert.deepEqual(s.failures, []);
  await advance(1_000);
  assert.equal(s.cut.signal.aborted, false, 'the timer was cancelled with the answer');
});

test('B2 REFUSE: a hung section read is cut at 6,100 ms, never before, its signal aborted, and the floor copy is served', async (t) => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.after(() => mock.timers.reset());
  const s = sectionRead('hang', SHELL_READ_DEADLINE_COLD_MS);
  await advance(SHELL_READ_DEADLINE_COLD_MS - 100);
  assert.equal(s.settled(), null, 'still waiting at 6,000 ms');
  assert.equal(s.cut.signal.aborted, false);
  await advance(100);
  assert.deepEqual(s.settled(), { value: MENU_FLOOR }, 'the floor answers at the deadline');
  assert.equal(s.cut.signal.aborted, true, 'the read\'s socket is closed');
  assert.equal(s.failures.length, 1);
  assert.ok(s.failures[0] instanceof RenderReadDeadlineError);
  assert.equal(s.h.events('site.floor.answer').length, 1);
});

test('B2 REFUSE: a warm section read is cut at the shell\'s warm 2,500 ms; with no floor copy the caller\'s fallback answers', async (t) => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.after(() => mock.timers.reset());
  const h = floorHarness({ siteId: SITE, kept: {} });
  const cut = new AbortController();
  const fallbacks: unknown[] = [];
  let value: Page | undefined;
  void readCachedWithFloor<Page>({ memo: createFailureMemo(), floor: h.floor, now: Date.now }, {
    path: MENU,
    fallback: EMPTY,
    floorOptOut: false,
    preview: null,
    read: () => withReadDeadline(SHELL_READ_DEADLINE_MS, cut, () => new Promise<Page>(() => {})),
    onFailure: () => {},
    onFallback: (err) => fallbacks.push(err),
  }).then((v) => { value = v; });
  await advance(SHELL_READ_DEADLINE_MS - 100);
  assert.equal(value, undefined);
  await advance(100);
  assert.deepEqual(value, EMPTY);
  assert.equal(cut.signal.aborted, true);
  assert.equal(fallbacks.length, 1);
});

test('S16 REFUSE: a spent reads window (0 ms left) starts no read, aborts its signal and serves the floor copy at once', async (t) => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.after(() => mock.timers.reset());
  const h = floorHarness({ siteId: SITE, kept: { [MENU]: MENU_FLOOR } });
  const cut = new AbortController();
  const failures: unknown[] = [];
  let reads = 0;
  const value = await readCachedWithFloor<Page>({ memo: createFailureMemo(), floor: h.floor, now: Date.now }, {
    path: MENU,
    fallback: EMPTY,
    floorOptOut: false,
    preview: null,
    read: () => withReadDeadline(0, cut, async () => {
      reads += 1;
      return LIVE;
    }),
    onFailure: (err) => failures.push(err),
    onFallback: () => {},
  });
  assert.deepEqual(value, MENU_FLOOR, 'the floor answers with no clock moved');
  assert.equal(reads, 0);
  assert.equal(cut.signal.aborted, true);
  assert.ok(failures[0] instanceof RenderReadDeadlineError);
});

test('S16 ALLOW: 1 ms left still makes the read, and a quick answer is served live', async (t) => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.after(() => mock.timers.reset());
  const cut = new AbortController();
  assert.deepEqual(await withReadDeadline(1, cut, async () => LIVE), LIVE);
  assert.equal(cut.signal.aborted, false);
});

test('B2 ALLOW: a read with no caller signal on a site at runtime takes its site\'s deadline, for its own request', () => {
  const request = {};
  assert.equal(readDeadlineFor(SITE, undefined, request, undefined, (_site, r) => (r === request ? 5_100 : 6_100)), 5_100);
  assert.equal(readDeadlineFor(SITE, undefined, undefined, undefined, () => 2_500), 2_500);
  assert.equal(readDeadlineFor(SITE, null, undefined, 'phase-production-server', () => 6_100), 6_100);
});

test('B2 REFUSE: a caller\'s own signal, no site, or the build keeps no render-read deadline', () => {
  const never = () => assert.fail('no deadline is looked up');
  assert.equal(readDeadlineFor(SITE, new AbortController().signal, {}, undefined, never), null, 'the shell and the probe bring their own');
  assert.equal(readDeadlineFor('', undefined, {}, undefined, never), null);
  assert.equal(readDeadlineFor(SITE, undefined, {}, 'phase-production-build', never), null, 'a build never bakes a cut read\'s fallback');
});

test('B2: clientFetchCached races its upstream read through the deadline whenever one applies', () => {
  const source = readFileSync(new URL('./client.ts', import.meta.url), 'utf8');
  assert.match(source, /const deadlineMs = readDeadlineFor\(siteId, init\?\.signal, currentRequestKey\(\)\);/);
  assert.match(source, /return workAsyncStorage\.getStore\(\);/, 'the request key is the work store the shell resolution is keyed by');
  const glue = readFileSync(new URL('./siteData/siteVersionFence.ts', import.meta.url), 'utf8');
  assert.match(glue, /request = workAsyncStorage\.getStore\(\);/);
  assert.match(glue, /\.resolve\(await readerClass\(siteId\), reads, path, isLive, request\)/, 'the shell opens the window on the same key');
  assert.match(source, /const readInit = cut \? \{ \.\.\.init, signal: cut\.signal \} : init;/);
  assert.match(source, /doClientFetch<T>\(api, readPath, null, readInit, /, 'every upstream read carries the cut signal');
  assert.match(source, /const read = cut && deadlineMs !== null \? \(\) => withReadDeadline\(deadlineMs, cut, upstream\) : upstream;/);
  assert.match(source, /\n {6}read,\n/, 'the seam runs the raced read');
});
