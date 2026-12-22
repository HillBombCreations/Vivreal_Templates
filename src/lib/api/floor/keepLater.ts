/**
 * The floor write off the page's path (site-server capacity T4a, plan 4.4): a successful read
 * returns its value at once and keeps it on the floor in the background. Before this the render
 * awaited the S3 put, so a cold first page paid one store write per read it filled.
 *
 * `SiteFloor.keep` already never rejects (it logs `site.floor.write_failed` and gives its key back,
 * `./siteFloor.ts`), so the catch here only stops an unhandled rejection should that ever change; it
 * logs the class of the error, never a value.
 *
 * Plain module, so `node --test` drives it (`../client.ts` is server-only).
 */
import type { SiteFloor } from './siteFloor.ts';

/** Starts keeping `value` under `path` and returns at once; the write's outcome never reaches the caller. */
export function keepLater(floor: Pick<SiteFloor, 'keep'> | null, path: string, value: unknown, log: (line: string) => void = (l) => console.log(l)): void {
  if (!floor) return;
  let pending: Promise<void>;
  try {
    pending = floor.keep(path, value);
  } catch (err) {
    log(JSON.stringify({ event: 'site.floor.write_failed', path: path.split('?')[0], error: err instanceof Error ? err.name : typeof err }));
    return;
  }
  void pending.catch((err: unknown) => {
    log(JSON.stringify({ event: 'site.floor.write_failed', path: path.split('?')[0], error: err instanceof Error ? err.name : typeof err }));
  });
}
