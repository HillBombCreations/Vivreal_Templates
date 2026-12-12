/**
 * The render floor on the shared site server (release E, design 6.3; phase 0's T8): a site's last
 * good answer to a VR_Client_API read, kept in the floor store under `<siteId>/<version><path>`.
 * It replaces the build-time snapshot, which held one site per deployment and cannot hold the
 * many sites one server serves.
 *
 * WHEN IT IS WRITTEN. After a successful upstream read (a data cache fill, a fresh or plain shell
 * read; a data cache hit writes nothing, `../client.ts`), for a path the floor may hold
 * (`./eligibility.ts`, the allowlist the snapshot used) and never for a read that opts out
 * (products and the filter list). At most once per key per process (`WrittenFloorKeys`): the data
 * cache refills every minute in every instance, and the version in the key fixes the site, so a
 * refill of a key this process already wrote costs no S3 write; a new version writes its keys once.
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
import { isFloorEligiblePath } from './eligibility.ts';
import { markFloorValue } from './floorValue.ts';
import { pruneExpiredRichTextUrls } from './richTextExpiry.ts';

export interface FloorStore {
  put: (key: string, body: string) => Promise<void>;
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
 * The floor keys this process has written (or is writing), bounded: past `limit` the oldest is
 * forgotten, so the worst case is one more write of it, never unbounded memory.
 */
export interface WrittenFloorKeys {
  /** True when `key` was already claimed; otherwise claims it and answers false. */
  claim(key: string): boolean;
  /** Gives a claim back (its write failed), so the next read of the key writes again. */
  release(key: string): void;
}

export function createWrittenFloorKeys(limit = 10_000): WrittenFloorKeys {
  const keys = new Set<string>();
  return {
    claim(key) {
      if (keys.has(key)) return true;
      if (keys.size >= limit) {
        const oldest = keys.values().next();
        if (!oldest.done) keys.delete(oldest.value);
      }
      keys.add(key);
      return false;
    },
    release(key) {
      keys.delete(key);
    },
  };
}

export interface SiteFloorDeps {
  readonly store: FloorStore;
  /** The process-wide record of written keys (one per process, shared by every site's floor). */
  readonly written: WrittenFloorKeys;
  readonly siteId: string;
  readonly version: string;
  readonly now: () => number;
  readonly log: (line: string) => void;
  /** Called once per floor answer (the caller throttles its Sentry capture). */
  readonly report: (fields: Record<string, unknown>) => void;
}

export interface SiteFloor {
  /** Keeps a successful read's value under `path`, once per key per process. Resolves, never rejects. */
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

  return {
    async keep(path, value) {
      const key = keyFor(path);
      if (!key || value === undefined) return;
      // Claimed before the write, so two refills racing on one key still write it once.
      if (deps.written.claim(key)) return;
      try {
        await store.put(key, JSON.stringify(value));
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
