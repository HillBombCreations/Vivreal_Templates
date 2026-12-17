/**
 * Test support: Next's REAL `unstable_cache` (next 16.4.x,
 * `next/dist/server/web/spec-extension/unstable-cache.js`) run inside a request's work stores, over
 * an in-memory cache handler whose entry age a test sets. Nothing of Next's data cache is faked:
 * the fresh hit, the stale copy with its background refresh (unstable-cache.js, the `isStale`
 * branch) and the miss are Next's own code paths. Only the storage under them is in memory.
 *
 * A plain module for `node --experimental-strip-types --test`; never imported by app code.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';

// Next's storage modules capture `globalThis.AsyncLocalStorage` when they load and fall back to a
// fake that cannot run a store (the precedent: renderMode.test.ts). Set it before the requires below.
const globalWithAls = globalThis as unknown as { AsyncLocalStorage?: typeof AsyncLocalStorage }; // globalThis declares no AsyncLocalStorage in a Node test
globalWithAls.AsyncLocalStorage ??= AsyncLocalStorage;

const require = createRequire(import.meta.url);
// Next's internals, the same modules the app's own server code reads (siteVersionFence.ts).
const { unstable_cache } = require('next/dist/server/web/spec-extension/unstable-cache.js') as {
  unstable_cache: <A extends unknown[], R>(cb: (...args: A) => Promise<R>, keyParts?: string[], options?: { revalidate?: number | false; tags?: string[] }) => (...args: A) => Promise<R>;
};
const { IncrementalCache } = require('next/dist/server/lib/incremental-cache/index.js') as {
  IncrementalCache: new (opts: Record<string, unknown>) => unknown;
};
const { workAsyncStorage } = require('next/dist/server/app-render/work-async-storage.external.js') as {
  workAsyncStorage: { run<R>(store: unknown, fn: () => R): R };
};
const { workUnitAsyncStorage } = require('next/dist/server/app-render/work-unit-async-storage.external.js') as {
  workUnitAsyncStorage: { run<R>(store: unknown, fn: () => R): R };
};

type Stored = { value: unknown; lastModified: number };

/** One server's data cache: entries by Next's cache key, each with the instant it was written. */
export function nextDataCache() {
  const entries = new Map<string, Stored>();
  class MemoryHandler {
    async get(key: string): Promise<Stored | null> {
      return entries.get(key) ?? null;
    }
    async set(key: string, data: unknown): Promise<void> {
      if (data === null) {
        entries.delete(key);
        return;
      }
      entries.set(key, { value: data, lastModified: Date.now() });
    }
    async revalidateTag(): Promise<void> {}
    resetRequestCache(): void {}
  }
  const incrementalCache = new IncrementalCache({
    dev: false,
    minimalMode: false,
    requestHeaders: {},
    maxMemoryCacheSize: 0,
    flushToDisk: false,
    fetchCacheKeyPrefix: '',
    previewProps: { previewModeId: 'test', previewModeEncryptionKey: '', previewModeSigningKey: '' },
    CurCacheHandler: MemoryHandler,
  });

  /** Run `fn` as one request render (a fresh work store per call, as Next makes per request). */
  async function inRequest<R>(fn: () => Promise<R>): Promise<{ value: R; settled: Promise<unknown> }> {
    const workStore: { incrementalCache: unknown; route: string; page: string; isDraftMode: boolean; pendingRevalidates?: Record<string, Promise<unknown>> } = {
      incrementalCache,
      route: '/test',
      page: '/test/page',
      isDraftMode: false,
    };
    const unitStore = { type: 'request', phase: 'render', url: { pathname: '/test', search: '' }, implicitTags: { tags: [], expirationsByCacheKind: new Map() } };
    const value = await workAsyncStorage.run(workStore, () => workUnitAsyncStorage.run(unitStore, fn));
    // What Next awaits after the response: the background refreshes this request started.
    const settled = Promise.allSettled(Object.values(workStore.pendingRevalidates ?? {}));
    return { value, settled };
  }

  return {
    unstable_cache,
    inRequest,
    /** Age every entry by `ms`, as if it had been written that long ago. */
    age(ms: number): void {
      for (const stored of entries.values()) stored.lastModified -= ms;
    },
    size: () => entries.size,
  };
}
