/**
 * The spike-only test switches in the data client (R-SPIKE-SERVER T12, design 1.3 T12). Honoured
 * only for a site every one of whose hosts is a `spike-*` host (`testSwitchesFor`, decided from
 * the hosts, never the map's flags):
 *  - `failReads`: the site's cached reads throw before fetching, so the floor answers (T8; S3 row
 *    5's floor REFUSE).
 *  - `meterKeyOf: <siteId>`: the site's reads carry that other site's internal-meter token (design
 *    6.2's REFUSE; applied in ./siteMeter.ts).
 * Pure, so `node --test` drives it.
 */
import type { SpikeTestSwitches } from './hostMap.ts';

export class SpikeFailReadsError extends Error {
  override name = 'SpikeFailReadsError';
}

/** `read`, or, when `failReads` is on, a read that throws before fetching. */
export function withFailReads<T>(switches: SpikeTestSwitches, read: () => Promise<T>): () => Promise<T> {
  if (!switches.failReads) return read;
  return async () => {
    throw new SpikeFailReadsError("spike test switch failReads: this site's reads fail before fetching");
  };
}
