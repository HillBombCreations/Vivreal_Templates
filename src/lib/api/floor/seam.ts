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
