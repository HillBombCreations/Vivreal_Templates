/**
 * The spike's render floor (R-SPIKE-SERVER T8, design 1.3 T8 and 2.5): a site's last good answer to
 * a VR_Client_API read, kept in the spike bucket under `floor/<siteId>/<version>/<path>`. Written
 * after a successful upstream read; read only when the live read fails. The build-time snapshot
 * is not used (it holds no site on a server that serves many). Keyed by site and version, so one
 * site's floor never answers another's read, and a new version starts with an empty floor.
 *
 * Pure: the store is injected (S3 in ./floor.ts, a map in fixture mode), so `node --test` drives it.
 * Neither half ever throws to its caller: a floor that cannot be written or read costs nothing but
 * the floor, and the log line names the class of the failure and the key, never a value.
 */

export interface FloorStore {
  put: (key: string, body: string) => Promise<void>;
  /** The stored body, or null when there is none. */
  get: (key: string) => Promise<string | null>;
  log: (line: string) => void;
}

export interface FloorSite {
  siteId: string;
  version: string;
}

const SITE_ID = /^[0-9a-f]{24}$/i;
const VERSION = /^\d{1,16}$/;
/** S3's key limit is 1,024 bytes; a longer read is simply not floored. */
const MAX_KEY_BYTES = 1024;

/** The floor key for `path` of `site`, or null when the site, version or key cannot make one. */
export function floorKey(site: FloorSite, path: string): string | null {
  if (!SITE_ID.test(site.siteId) || !VERSION.test(site.version) || !path) return null;
  const key = `floor/${site.siteId.toLowerCase()}/${site.version}${path.startsWith('/') ? path : `/${path}`}`;
  return Buffer.byteLength(key, 'utf8') <= MAX_KEY_BYTES ? key : null;
}

function errorName(err: unknown): string {
  return err instanceof Error ? err.name : typeof err;
}

/** Keeps a successful read's value on the floor, then hands the value back unchanged. */
export async function keepOnFloor<T>(store: FloorStore | null, site: FloorSite, path: string, value: T): Promise<T> {
  const key = store ? floorKey(site, path) : null;
  if (!store || !key || value === undefined) return value;
  try {
    await store.put(key, JSON.stringify(value));
  } catch (err) {
    store.log(`[spikeFloor] write failed for ${key} (${errorName(err)})`);
  }
  return value;
}

/** The floor's answer for `path` of `site`, or undefined when it holds none or cannot be read. */
export async function readFloor<T>(store: FloorStore, site: FloorSite, path: string): Promise<T | undefined> {
  const key = floorKey(site, path);
  if (!key) return undefined;
  try {
    const body = await store.get(key);
    // The floor holds only what keepOnFloor wrote: JSON of a read's value.
    return body === null ? undefined : (JSON.parse(body) as T);
  } catch (err) {
    store.log(`[spikeFloor] read failed for ${key} (${errorName(err)})`);
    return undefined;
  }
}

/**
 * `read` with the floor under it: the live answer when the read succeeds; when it fails, the
 * floor's answer for this site, version and path (logged), else the read's own error, so the
 * caller's failure handling runs as before.
 */
export function readLiveOrFloor<T>(store: FloorStore | null, site: FloorSite, path: string, read: () => Promise<T>): () => Promise<T> {
  if (!store) return read;
  return async () => {
    try {
      return await read();
    } catch (err) {
      const floored = await readFloor<T>(store, site, path);
      if (floored === undefined) throw err;
      store.log(`[spikeFloor] live read failed (${errorName(err)}); answered from ${floorKey(site, path)}`);
      return floored;
    }
  };
}
