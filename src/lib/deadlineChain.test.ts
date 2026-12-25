import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createSiteVersionFence,
  SHELL_READ_DEADLINE_COLD_MS,
  SHELL_READ_DEADLINE_MS,
  SHELL_READS_BUDGET_COLD_MS,
  SITE_VERSION_TIMEOUT_MS,
  type SiteVersionFence,
} from './cacheInvalidation.ts';
import { COLD_FETCH_DEADLINE_MS } from './edgeSiteMap.ts';
import { FAILED_READ_MEMORY_MS, FLEET_READ_COLD_MS, FLEET_READ_HELD_MS, SITE_VERSION_READ_MS } from './hosting/resolverCore.ts';
import { SERVER_INIT_BOUND_MS } from './serverTiming.ts';

/**
 * Site-server capacity S16 (plan 4.4 T7, Step 3): every serial wait in a cold first page's path,
 * read from the code that waits, fits inside the 30 s the request has, with 7,800 ms left for the
 * render and 2,000 ms of margin.
 *
 * The path, in order: the instance's start (init), the middleware's edge site map (cold deadline;
 * the map fails open, so it is a wait, not a callee's worst case), the resolver (a cold host read,
 * or a held host read then its version read, whichever is longer), the fence's version probe (in
 * series before the reads on a full reader), the shell reads' cold budget, then the render.
 */

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** S16's ceiling: the site server's Timeout and CloudFront's origin response timeout (unset, so 30 s; the edge template is EventHandler's, pinned there). */
const EDGE_ORIGIN_RESPONSE_TIMEOUT_S = 30;
const RENDER_MS = 7_800;
const MARGIN_MS = 2_000;

interface Chain {
  init: number;
  map: number;
  fleetCold: number;
  fleetHeld: number;
  versionRead: number;
  probe: number;
  reads: number;
}

const resolverTerm = (c: Chain) => Math.max(c.fleetCold, c.fleetHeld + c.versionRead);
const chainMs = (c: Chain) => c.init + c.map + resolverTerm(c) + c.probe + c.reads + RENDER_MS + MARGIN_MS;

const FROM_CODE: Chain = {
  init: SERVER_INIT_BOUND_MS,
  map: COLD_FETCH_DEADLINE_MS,
  fleetCold: FLEET_READ_COLD_MS,
  fleetHeld: FLEET_READ_HELD_MS,
  versionRead: SITE_VERSION_READ_MS,
  probe: SITE_VERSION_TIMEOUT_MS,
  reads: SHELL_READS_BUDGET_COLD_MS,
};

function ceilingMs(): number {
  const template = readFileSync(path.join(ROOT, 'infra', 'vivreal-sites-origin.yaml'), 'utf8');
  const server = /\n  ServerFunction:\n[\s\S]*?\n {6}Timeout: (\d+)\n/.exec(template);
  assert.ok(server, 'the site server function carries a Timeout');
  return Math.min(Number(server[1]), EDGE_ORIGIN_RESPONSE_TIMEOUT_S) * 1_000;
}

test('S16 ALLOW: the chain read from the code fits the 30 s ceiling with 7,800 ms for the render', () => {
  assert.deepEqual(FROM_CODE, {
    init: 5_000,
    map: 1_500,
    fleetCold: 6_100,
    fleetHeld: 3_000,
    versionRead: 1_500,
    probe: 1_500,
    reads: 6_100,
  });
  assert.equal(ceilingMs(), 30_000);
  assert.equal(resolverTerm(FROM_CODE), 6_100, 'the cold host read is the longer branch (held 3,000 + version 1,500 = 4,500)');
  assert.equal(chainMs(FROM_CODE), 30_000);
  assert.ok(chainMs(FROM_CODE) <= ceilingMs());
});

test('S16 REFUSE: a fleet cold deadline of 13,000 breaks the chain, and so does a version read of 5,000 (through the held branch)', () => {
  assert.ok(chainMs({ ...FROM_CODE, fleetCold: 13_000 }) > ceilingMs());
  const slowVersion = { ...FROM_CODE, versionRead: 5_000 };
  assert.equal(resolverTerm(slowVersion), 8_000, 'held 3,000 + version 5,000 passes the cold 6,100');
  assert.ok(chainMs(slowVersion) > ceilingMs());
  // Any single term a millisecond longer breaks it: the chain has no slack beyond the margin.
  for (const key of ['init', 'map', 'fleetCold', 'probe', 'reads'] as const) {
    assert.ok(chainMs({ ...FROM_CODE, [key]: FROM_CODE[key] + 1 }) > ceilingMs(), key);
  }
});

/**
 * Walk defect SC-1: the chain counts the resolver's term once, which is true only while a request never waits for a
 * second host read. After a failed one the resolver answers a request's later callers from the held keys for
 * `FAILED_READ_MEMORY_MS`, so that must last as long as a request can. The callers themselves are counted, through the
 * real resolver, in `hosting/resolverCore.test.ts` (SC-1).
 */
const countsHeldReadOnce = (memoryMs: number) => memoryMs >= ceilingMs();

test('S16 ALLOW (SC-1): a failed host read is remembered for as long as a request can run, so its wait is counted once', () => {
  assert.ok(countsHeldReadOnce(FAILED_READ_MEMORY_MS));
});

test('S16 REFUSE (SC-1): a memory shorter than the request lets a second 3,000 ms wait into it', () => {
  assert.equal(countsHeldReadOnce(ceilingMs() - 1), false);
});

/**
 * Review pass 1 B2: the render's own Client reads (a page's sections: collections, products, shows, team) run as
 * one wave after the shell (M1b: two `siteDetails` in series, then five `collectionObjects` together;
 * `spikes.md`, the first-request split) and now each carry the shell's per-read deadline by the fence's warm rule
 * (`src/lib/api/readDeadline.ts`). Warm, that wave sits inside the render's 7,800 beside the server's own work, M1b's
 * 3,218 ms p50 at 2,048 MB (`plan.md` T7, the render budget); cold, it draws on the shell's reads window (below).
 */
const RENDER_WORK_MS = 3_218;
const renderMs = (renderReadMs: number) => RENDER_WORK_MS + renderReadMs;

test('S16 ALLOW (B2): after a live shell answer the render reads are warm (2,500), and the render fits its 7,800', () => {
  assert.equal(SHELL_READ_DEADLINE_MS, 2_500);
  assert.equal(renderMs(SHELL_READ_DEADLINE_MS), 5_718);
  assert.ok(renderMs(SHELL_READ_DEADLINE_MS) <= RENDER_MS);
  assert.equal(chainMs(FROM_CODE) - RENDER_MS + renderMs(SHELL_READ_DEADLINE_MS), 27_918);
});

test('S16 REFUSE (B2): a render-read deadline of 4,583 or more would not fit the render beside its work', () => {
  assert.ok(renderMs(4_582) <= RENDER_MS);
  assert.ok(renderMs(4_583) > RENDER_MS);
});

/**
 * The plan delta after review pass 1 B2 (S16, cold): a cold render read gets what is left of its request's one reads
 * window, which the shell's reads began (`SiteVersionFence.readDeadlineMs(request)`), so the shell's reads and the
 * render's reads together wait at most `SHELL_READS_BUDGET_COLD_MS`, however the window is split. The cold reads
 * term is read from a real fence: for each split, the awake time spent in the window plus the deadline a render read
 * then gets, at its worst.
 */
type DeadlineOf = (fence: SiteVersionFence, request: object) => number;
const fenceDeadline: DeadlineOf = (fence, request) => fence.readDeadlineMs(request);

async function coldReadsTermMs(deadlineOf: DeadlineOf): Promise<number> {
  let worst = 0;
  for (const spentMs of [0, 1_000, 3_000, 5_000, SHELL_READS_BUDGET_COLD_MS]) {
    let now = 0;
    const timers: Array<{ at: number; fn: () => void; live: boolean }> = [];
    const fence = createSiteVersionFence({
      siteId: 'c4'.repeat(12),
      probe: async () => {
        throw new Error('VR_Client_API 503');
      },
      now: () => now,
      startTimeout: (ms: number, fn: () => void) => {
        const timer = { at: now + ms, fn, live: true };
        timers.push(timer);
        return { cancel: () => { timer.live = false; } };
      },
      startStopwatch: () => {
        const start = now;
        let stoppedAt: number | null = null;
        return { awakeMs: () => (stoppedAt ?? now) - start, stop: () => { stoppedAt ??= now; } };
      },
    });
    const request = {};
    const resolution = await fence.resolve('full', {
      cached: async () => null,
      fresh: async () => ({ value: null, refused: false }),
      plain: async () => null,
      floor: () => null,
    }, '/site', () => false, request);
    assert.equal(resolution.stale, true, 'precondition: no live answer, so the fence stays cold');
    now = spentMs; // the shell's reads and the render's work so far, in awake time since the window began
    for (const timer of timers.filter((t) => t.live && t.at <= now).sort((a, b) => a.at - b.at)) {
      timer.live = false;
      timer.fn();
    }
    worst = Math.max(worst, spentMs + deadlineOf(fence, request));
  }
  return worst;
}

const coldChainMs = (readsTermMs: number) => chainMs({ ...FROM_CODE, reads: readsTermMs }) - RENDER_MS + RENDER_WORK_MS;

test('S16 ALLOW (plan delta): cold render reads share the request\'s reads window, so the cold chain is 25,418 and the render work 3,218 fits its 7,800', async () => {
  assert.equal(SHELL_READ_DEADLINE_COLD_MS, 6_100);
  const readsTerm = await coldReadsTermMs(fenceDeadline);
  assert.equal(readsTerm, SHELL_READS_BUDGET_COLD_MS, 'shell and render reads together wait at most the one cold window');
  assert.equal(coldChainMs(readsTerm), 25_418);
  assert.ok(coldChainMs(readsTerm) <= ceilingMs());
  assert.ok(RENDER_WORK_MS <= RENDER_MS);
});

test('S16 REFUSE (plan delta): the PR #243 shape, a full cold render-read deadline after the window, sums to 31,518; so does a cold render deadline that ignores the window', async () => {
  const pr243 = coldChainMs(SHELL_READS_BUDGET_COLD_MS + SHELL_READ_DEADLINE_COLD_MS);
  assert.equal(pr243, 31_518);
  assert.ok(pr243 > ceilingMs());
  const ignoresWindow = await coldReadsTermMs(() => SHELL_READ_DEADLINE_COLD_MS);
  assert.equal(coldChainMs(ignoresWindow), 31_518);
  assert.ok(coldChainMs(ignoresWindow) > ceilingMs());
});

test('S16 REFUSE: a site server Timeout under 30 s shrinks the ceiling below the chain', () => {
  const template = readFileSync(path.join(ROOT, 'infra', 'vivreal-sites-origin.yaml'), 'utf8');
  const server = /\n  ServerFunction:\n[\s\S]*?\n {6}Timeout: (\d+)\n/.exec(template);
  assert.ok(server);
  assert.equal(server[1], '30');
  assert.ok(chainMs(FROM_CODE) > Math.min(29, EDGE_ORIGIN_RESPONSE_TIMEOUT_S) * 1_000);
});
