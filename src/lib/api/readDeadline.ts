/**
 * The render-term read deadline (site-server capacity T7, review pass 1 B2).
 *
 * The shell's reads are bounded by the site version fence, and the resolver's by its own deadlines, but a
 * `clientFetchCached` read made by a page section (collections, products, shows, team) carried no signal, so a
 * hung Client API held the request to the site server's 30 s timeout. Such a read now gets the shell's own
 * per-read deadline by the same warm rule (`SiteVersionFence.readDeadlineMs`: 2,500 ms warm, 6,100 ms cold, S15),
 * raced against an awake-time timer, never trusted to the abort alone, with its signal aborted at the deadline.
 * A cut read rejects, and `clientFetchCached` takes the path a failed read already takes: the site's floor copy of
 * the path, else the caller's fallback.
 *
 * No deadline: a read whose caller passed its own signal (the shell, the fence's probe), a read with no site, and
 * the build (`next build`'s prerender keeps today's unbounded read, as the fence's PLAIN reader does: a build that
 * cut a slow read would bake a fallback into the page).
 */
import { startAwakeTimeout } from '../awakeTimeout.ts';
import { renderReadDeadlineMs } from '../cacheInvalidation.ts';

/** A render-term read that had no answer by its deadline. */
export class RenderReadDeadlineError extends Error {
  override name = 'RenderReadDeadlineError';
}

/** `startAwakeTimeout`'s shape: tests inject a clock. */
export type StartTimeout = (ms: number, onExpire: () => void) => { cancel(): void };

/** The deadline for one `clientFetchCached` read, or null when it keeps none (see the header). */
export function readDeadlineFor(
  siteId: string,
  callerSignal: AbortSignal | null | undefined,
  phase: string | undefined = process.env.NEXT_PHASE,
  deadlineOf: (siteId: string) => number = renderReadDeadlineMs,
): number | null {
  if (callerSignal || !siteId || phase === 'phase-production-build') return null;
  return deadlineOf(siteId);
}

/**
 * `read()` raced against `ms` of awake time. Past it, `controller` aborts (the read's socket closes) and the race
 * rejects with RenderReadDeadlineError; an answer before it cancels the timer.
 */
export async function withReadDeadline<T>(
  ms: number,
  controller: AbortController,
  read: () => Promise<T>,
  startTimeout: StartTimeout = (after, onExpire) => startAwakeTimeout(after, onExpire),
): Promise<T> {
  let timer: { cancel(): void } | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = startTimeout(ms, () => {
      controller.abort();
      reject(new RenderReadDeadlineError(`no answer in ${ms} ms`));
    });
  });
  try {
    return await Promise.race([read(), expired]);
  } finally {
    timer?.cancel();
  }
}
