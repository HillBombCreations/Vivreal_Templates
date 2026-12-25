/**
 * The render floor on the shared site server (release E, design 6.3; phase 0's T8): a site's last
 * good answer to a VR_Client_API read, kept in the floor store under `<siteId>/<version><path>`.
 * It replaces the build-time snapshot, which held one site per deployment and cannot hold the
 * many sites one server serves.
 *
 * WHEN IT IS WRITTEN. After a successful upstream read (a data cache fill, a fresh or plain shell
 * read; a data cache hit writes nothing, `../client.ts`), for a path the floor may hold
 * (`./eligibility.ts`, the allowlist the snapshot used) and never for a read that opts out
 * (products and the filter list). Only when the stored copy is missing or FLOOR_COPY_MAX_AGE_MS old
 * (TPL-COST-2): the version in the key fixes the site, so a younger copy already says the same thing,
 * and a rewrite only renews its signed picture links and its 30 days in the bucket. The first refill
 * of a key in a process reads the stored copy's age; `WrittenFloorKeys` then holds when the key is
 * next due, so the refills in between, one a minute, cost no request at all.
 *
 * WHEN IT IS READ. Only when the live read and the data cache produced nothing (`./seam.ts`), so
 * the floor never wins over a live tier and is never written into the data cache.
 *
 * KEYED BY SITE AND VERSION. One site's floor never answers another site's read, and a site's new
 * version starts with an empty floor (its first good reads fill it).
 *
 * EVERY ANSWER IS A FRESH OBJECT (parsed from the stored JSON), with dying inline rich-text image
 * URLs pruned and marked through `./floorValue.ts`, so a caller about to make a negative claim can
 * tell it came from the floor.
 *
 * NEVER THROWS. A floor that cannot be written or read costs the floor and nothing else; the log
 * line names the class of the failure, the query-free path and a hash of the key, never a value.
 *
 * Plain module: the store is injected (S3 in `../../hosting/floorStore.ts`), so `node --test`
 * drives it.
 */
import { createHash } from 'node:crypto';
import { startAwakeTimeout } from '../../awakeTimeout.ts';
import { isFloorEligiblePath } from './eligibility.ts';
import { markFloorValue } from './floorValue.ts';
import { pruneExpiredRichTextUrls } from './richTextExpiry.ts';

/**
 * How old a stored copy may get before a refill writes it again. A stored value's rich-text picture
 * links are signed for 24 hours and a lookup drops one in its last 15 minutes, so half a day renews
 * them with time to spare.
 */
export const FLOOR_COPY_MAX_AGE_MS = 12 * 60 * 60 * 1000;

/** How long the age read may take, in time the process is awake, before the key is written without it. */
export const FLOOR_AGE_READ_BUDGET_MS = 2_000;

export interface FloorStore {
  put: (key: string, body: string) => Promise<void>;
  /** When the stored copy was written (epoch ms), or null when there is none. Rejects once `signal` aborts. */
  storedAt: (key: string, signal: AbortSignal) => Promise<number | null>;
  /** The stored body, or null when there is none. */
  get: (key: string) => Promise<string | null>;
}

/** Why the floor answered: the read's own failure, the failure memo, a failed join, or a shell read. */
export type FloorReason = 'own_read' | 'memo' | 'join' | 'values_missing';

export interface FloorAnswerContext {
  readonly reason: FloorReason;
  readonly elapsedMs: number | null;
}

/**
 * When each floor key this process has checked or written is next due, bounded: past `limit` the
 * oldest is forgotten, so the worst case is one more age read of it, never unbounded memory.
 */
export interface WrittenFloorKeys {
  /** True when `key` is not due at `now`; otherwise claims it for FLOOR_COPY_MAX_AGE_MS and answers false. */
  claim(key: string, now: number): boolean;
  /** Sets when a claimed key is next due. */
  defer(key: string, dueAt: number): void;
  /** Gives a claim back (its write failed), so the next read of the key tries again. */
  release(key: string): void;
}

export function createWrittenFloorKeys(limit = 10_000): WrittenFloorKeys {
  const dueAtByKey = new Map<string, number>();
  return {
    claim(key, now) {
      const dueAt = dueAtByKey.get(key);
      if (dueAt !== undefined && now < dueAt) return true;
      // Taken out first, so a key that came due goes back in as the newest.
      dueAtByKey.delete(key);
      if (dueAtByKey.size >= limit) {
        const oldest = dueAtByKey.keys().next();
        if (!oldest.done) dueAtByKey.delete(oldest.value);
      }
      dueAtByKey.set(key, now + FLOOR_COPY_MAX_AGE_MS);
      return false;
    },
    defer(key, dueAt) {
      // A key forgotten while its request ran stays forgotten, so the record never passes its limit.
      if (dueAtByKey.has(key)) dueAtByKey.set(key, dueAt);
    },
    release(key) {
      dueAtByKey.delete(key);
    },
  };
}

export interface SiteFloorDeps {
  readonly store: FloorStore;
  /** The process-wide record of when each key is due (one per process, shared by every site's floor). */
  readonly written: WrittenFloorKeys;
  readonly siteId: string;
  readonly version: string;
  readonly now: () => number;
  readonly log: (line: string) => void;
  /** Called once per floor answer (the caller throttles its Sentry capture). */
  readonly report: (fields: Record<string, unknown>) => void;
}

export interface SiteFloor {
  /** Keeps a successful read's value under `path` when the stored copy is missing or due. Resolves, never rejects. */
  keep(path: string, value: unknown): Promise<void>;
  /** The kept copy of `path`, a fresh marked object, or undefined. Resolves, never rejects. */
  lookup<T>(path: string): Promise<T | undefined>;
  /** Logs (and reports) that the floor answered `path`. */
  noteAnswer(path: string, ctx: FloorAnswerContext): void;
}

const SITE_ID = /^[0-9a-f]{24}$/i;
const VERSION = /^\d{1,16}$/;
/** S3's key limit is 1,024 bytes; a longer read is simply not floored. */
const MAX_KEY_BYTES = 1024;

/** The store key for `path`, or null when the site, version or path cannot make one. */
export function floorKey(siteId: string, version: string, path: string): string | null {
  if (!SITE_ID.test(siteId) || !VERSION.test(version) || !path.startsWith('/')) return null;
  const key = `${siteId.toLowerCase()}/${version}${path}`;
  return Buffer.byteLength(key, 'utf8') <= MAX_KEY_BYTES ? key : null;
}

const stripQuery = (path: string) => path.split('?')[0];
const keyHash = (key: string) => createHash('sha256').update(key).digest('hex').slice(0, 12);
const errorName = (err: unknown) => (err instanceof Error ? err.name : typeof err);

export function createSiteFloor(deps: SiteFloorDeps): SiteFloor {
  const { store } = deps;
  const keyFor = (path: string): string | null =>
    isFloorEligiblePath(path, deps.siteId, []) ? floorKey(deps.siteId, deps.version, path) : null;
  const fields = (path: string, key: string) => ({ path: stripQuery(path), key: keyHash(key), siteId: deps.siteId, version: deps.version });

  /**
   * When the stored copy of `key` was written, or null when there is none or its age cannot be read
   * (logged): both are written. Bounded in awake time, because the server is frozen between requests
   * and a request in flight at the freeze can hang after it, which would hold the key's claim.
   */
  const storedAt = async (path: string, key: string): Promise<number | null> => {
    const cut = new AbortController();
    const bound = startAwakeTimeout(FLOOR_AGE_READ_BUDGET_MS, () => cut.abort());
    try {
      return await store.storedAt(key, cut.signal);
    } catch (err) {
      deps.log(JSON.stringify({ event: 'site.floor.age_read_failed', ...fields(path, key), error: errorName(err) }));
      return null;
    } finally {
      bound.cancel();
    }
  };

  return {
    async keep(path, value) {
      const key = keyFor(path);
      if (!key || value === undefined) return;
      // Claimed before the age read, so two refills racing on one key still write it once.
      if (deps.written.claim(key, deps.now())) return;
      const writtenAt = await storedAt(path, key);
      const now = deps.now();
      if (writtenAt !== null && Math.abs(now - writtenAt) < FLOOR_COPY_MAX_AGE_MS) {
        // A copy stamped ahead of this clock is due 12 hours from now, not 12 hours after its stamp.
        deps.written.defer(key, Math.min(writtenAt, now) + FLOOR_COPY_MAX_AGE_MS);
        return;
      }
      try {
        await store.put(key, JSON.stringify(value));
        deps.written.defer(key, deps.now() + FLOOR_COPY_MAX_AGE_MS);
      } catch (err) {
        deps.written.release(key);
        deps.log(JSON.stringify({ event: 'site.floor.write_failed', ...fields(path, key), error: errorName(err) }));
      }
    },

    async lookup<T>(path: string): Promise<T | undefined> {
      const key = keyFor(path);
      if (!key) return undefined;
      let body: string | null;
      try {
        body = await store.get(key);
      } catch (err) {
        deps.log(JSON.stringify({ event: 'site.floor.read_failed', ...fields(path, key), error: errorName(err) }));
        return undefined;
      }
      if (body === null) return undefined;
      let value: unknown;
      try {
        value = JSON.parse(body);
      } catch (err) {
        deps.log(JSON.stringify({ event: 'site.floor.read_failed', ...fields(path, key), error: errorName(err) }));
        return undefined;
      }
      pruneRichText(value, deps.now());
      // Cast: the floor holds only what keep() wrote for this key, the JSON of one read's value.
      return markFloorValue(value as T);
    },

    noteAnswer(path, ctx) {
      const key = keyFor(path) ?? path;
      const line = { ...fields(path, key), reason: ctx.reason, elapsedMs: ctx.elapsedMs };
      deps.log(JSON.stringify({ event: 'site.floor.answer', ...line }));
      deps.report(line);
    },
  };
}

/**
 * Removes dead and dying inline rich-text image URLs from a floor answer, in place (it is a fresh
 * object). Both payload shapes that carry the map carry it at the top level: siteDetails and a
 * list read's envelope.
 */
function pruneRichText(value: unknown, nowMs: number): void {
  if (typeof value !== 'object' || value === null) return;
  const holder = value as { richTextImageUrls?: unknown };
  if (typeof holder.richTextImageUrls === 'object' && holder.richTextImageUrls !== null) {
    holder.richTextImageUrls = pruneExpiredRichTextUrls(holder.richTextImageUrls as Record<string, string>, nowMs);
  }
}
