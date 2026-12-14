/**
 * The one seam every cached VR_Client_API read goes through, with the render
 * floor wired in. `clientFetchCached` (`../client.ts`) is the thin call site:
 * it supplies the Next-bound pieces (the `unstable_cache` read, the preview
 * read, Sentry) and this module decides. Plain module, so `node --test`
 * drives the whole decision (T2, T6, T15) rather than a copy of it.
 * vivreal-hq docs/bugs/site-first-read-fallback/plan.md, Change 3.
 *
 * The order, and why:
 *  1. A preview read (draft mode, per-session token) goes its own way, before
 *     anything here: never cached, never kept, never floored.
 *  2. Otherwise the live read runs through the failure memo. A successful
 *     upstream read keeps its value on the floor inside `read` itself
 *     (`../client.ts`), so a data cache hit writes nothing.
 *  3. On failure the caller's handler runs first (it re-throws a 402 and sends
 *     the capture: a live-read failure stays a real signal), then the floor is
 *     asked for this exact path of this site and version. A hit is returned
 *     and logged as `site.floor.answer`; a miss falls through to today's
 *     fallback and its log lines. The memo short-circuit and a failed join ask
 *     the floor too.
 */
import type { FailureMemo, MemoFloorReason } from '../failureMemo.ts';
import { readWithFailureMemo } from '../failureMemo.ts';
import type { FloorReason, SiteFloor } from './siteFloor.ts';
import { markFloorValue } from './floorValue.ts';

export interface FloorSeamDeps {
  readonly memo: FailureMemo;
  /** This site and version's floor, or null when the server has no floor store. */
  readonly floor: SiteFloor | null;
  readonly now: () => number;
}

export interface FloorSeamRead<T> {
  readonly path: string;
  /**
   * The key the floor holds this read under, when the live path carries more
   * than it (the shell read's `&v=<updatedAt>`, F41). The floor uses it; the
   * live read uses `path`. Absent, it is `path`.
   */
  readonly floorPath?: string;
  readonly fallback: T;
  /** `{ floor: false }` from the caller: products and the filter list never use the floor. */
  readonly floorOptOut: boolean;
  /** Set for a preview request: the uncached read to run instead of everything below. */
  readonly preview: (() => Promise<T>) | null;
  /** The live read (in production, the `unstable_cache`-wrapped fetch). */
  readonly read: () => Promise<T>;
  /** First on any failure: re-throw what must propagate (a 402), capture the rest. */
  readonly onFailure: (err: unknown) => void;
  /** Only when the fallback is returned: today's "returning fallback" log lines. */
  readonly onFallback: (err: unknown) => void;
}

export async function readCachedWithFloor<T>(deps: FloorSeamDeps, req: FloorSeamRead<T>): Promise<T> {
  if (req.preview) return req.preview();

  const floorPath = req.floorPath ?? req.path;
  const answerFromFloor = async (reason: FloorReason, elapsedMs: number | null): Promise<T | undefined> => {
    if (req.floorOptOut || !deps.floor) return undefined;
    const found = await deps.floor.lookup<T>(floorPath);
    if (found === undefined) return undefined;
    deps.floor.noteAnswer(floorPath, { reason, elapsedMs });
    return found;
  };

  const startedAt = deps.now();
  return readWithFailureMemo<T>(
    deps.memo,
    req.path,
    req.read,
    req.fallback,
    async (err) => {
      req.onFailure(err);
      const floor = await answerFromFloor('own_read', deps.now() - startedAt);
      if (floor !== undefined) return floor;
      req.onFallback(err);
      return req.fallback;
    },
    (reason: MemoFloorReason) => answerFromFloor(reason, deps.now() - startedAt),
  );
}

/** What a data cache read hands back once it knows how its own refresh ended. */
export interface DataCacheRefreshWatch<T> {
  /** The data cache's callback (what `unstable_cache` runs): the live read, with its outcome noted. */
  readonly callback: () => Promise<T>;
  /** The answer to serve, given what the data cache returned (`signal`: the read's deadline). */
  settle(answer: T, signal?: AbortSignal | null): Promise<T>;
}

/**
 * RW-w1-5 (release E re-walk, TPL-10's second request): a data cache copy whose own refresh failed
 * is not a live answer.
 *
 * Next's `unstable_cache` (next 16.4.5, `unstable-cache.js`, the `cacheEntry.isStale` branch) hands
 * back a copy past its window AT ONCE and refreshes it in the background; a failed refresh is only
 * logged ("revalidating cache with key"). So with the Client down, the first request (no copy, or
 * the failure memo) answered from the floor and refused a missing page, and every later request got
 * the old copy as if it were live, and a missing page answered a cacheable 404 (`s-maxage=60`).
 *
 * The watch tells the three outcomes apart by whether the callback ran in this call:
 *  - it did not run: a copy inside its window, served as today;
 *  - it ran and the data cache returned its result: a miss, the live read, served as today;
 *  - it ran in the background behind a copy: wait for that refresh, bounded by the read's own
 *    deadline. Its value when it answers (the newest), else the copy MARKED as a floor value, so
 *    the site version fence reads it as no live answer and every negative claim drawn from it
 *    refuses (500, `DegradedUpstreamError`), while every existing page still renders.
 *
 * A copy inside its window during an outage is not seen here: nothing went upstream to fail, and it
 * answers as any healthy request in that window does.
 */
export function watchDataCacheRefresh<T>(read: () => Promise<T>): DataCacheRefreshWatch<T> {
  let refresh: Promise<{ ok: true; value: T } | { ok: false }> | null = null;
  return {
    callback: () => {
      const run = read();
      refresh = run.then(
        (value) => ({ ok: true as const, value }),
        () => ({ ok: false as const }),
      );
      return run;
    },
    async settle(answer, signal) {
      if (refresh === null) return answer;
      const outcome = await untilAborted(refresh, signal);
      if (outcome.ok) return outcome.value;
      return markFloorValue(answer);
    },
  };
}

/** `promise`, or `{ ok: false }` once `signal` aborts first. */
function untilAborted<T>(promise: Promise<T | { ok: false }>, signal?: AbortSignal | null): Promise<T | { ok: false }> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve({ ok: false });
  return new Promise((resolve) => {
    const onAbort = () => resolve({ ok: false });
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then((value) => {
      signal.removeEventListener('abort', onAbort);
      resolve(value);
    });
  });
}
