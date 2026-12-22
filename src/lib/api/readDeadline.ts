/**
 * The render-term read deadline (site-server capacity T7, review pass 1 B2).
 *
 * The shell's reads are bounded by the site version fence, and the resolver's by its own deadlines, but a
 * `clientFetchCached` read made by a page section (collections, products, shows, team) carried no signal, so a
 * hung Client API held the request to the site server's 30 s timeout. Such a read now gets the shell's own
 * per-read deadline by the same warm rule (`SiteVersionFence.readDeadlineMs`: 2,500 ms warm; cold, what is left of
 * the request's one 6,100 ms reads window, which its shell reads began, the plan delta after review pass 1 B2),
 * raced against an awake-time timer, never trusted to the abort alone, with its signal aborted at the deadline.
 * A cut read rejects, and `clientFetchCached` takes the path a failed read already takes: the site's floor copy of
 * the path, else the caller's fallback. With the window spent (0 left), the read is not made and rejects at once.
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

/**
 * The deadline for one `clientFetchCached` read, or null when it keeps none (see the header). `request` is the
 * request's key (Next's work store), the key its shell resolution opened the reads window on.
 */
export function readDeadlineFor(
  siteId: string,
  callerSignal: AbortSignal | null | undefined,
  request: object | undefined,
  phase: string | undefined = process.env.NEXT_PHASE,
  deadlineOf: (siteId: string, request: object | undefined) => number = renderReadDeadlineMs,
): number | null {
  if (callerSignal || !siteId || phase === 'phase-production-build') return null;
  return deadlineOf(siteId, request);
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
  if (ms <= 0) {
    // The request's reads window is spent: no read is started, and the caller takes the cut read's path at once.
    controller.abort();
    throw new RenderReadDeadlineError('the reads window is spent');
  }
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
