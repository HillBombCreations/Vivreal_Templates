/**
 * Test support for the floor: a site floor over an in-memory store, with every put, get, age read
 * and log line counted. Not imported by app code.
 */
import { createSiteFloor, createWrittenFloorKeys, type FloorStore, type SiteFloor, type WrittenFloorKeys } from './siteFloor.ts';

/** The in-memory bucket: each key's body and when it was written. Two floors sharing one are two processes. */
export interface FakeBucket {
  readonly held: Map<string, string>;
  readonly writtenAt: Map<string, number>;
}

export const fakeBucket = (): FakeBucket => ({ held: new Map(), writtenAt: new Map() });

/** A clock a test moves. */
export interface FakeClock {
  ms: number;
}

export interface FloorHarness {
  readonly floor: SiteFloor;
  /** The store's contents, by store key. */
  readonly held: Map<string, string>;
  readonly puts: string[];
  readonly gets: string[];
  /** The keys whose stored copy's age was read. */
  readonly ageReads: string[];
  readonly logs: string[];
  readonly reports: Array<Record<string, unknown>>;
  readonly events: (name: string) => Record<string, unknown>[];
}

/** A floor for `siteId` at `version`, its store pre-filled with `kept` (read path to value). */
export function floorHarness(opts: {
  siteId: string;
  version?: string;
  kept?: Record<string, unknown>;
  now?: number;
  /** A clock the test moves, in place of the fixed `now`. */
  clock?: FakeClock;
  /** The bucket; a fresh one unless a test shares one between two floors. */
  bucket?: FakeBucket;
  store?: Partial<FloorStore>;
  /** The process's record of due keys; a fresh one unless a test shares one between two floors. */
  written?: WrittenFloorKeys;
}): FloorHarness {
  const version = opts.version ?? '1';
  const { store: override } = opts;
  const { held, writtenAt } = opts.bucket ?? fakeBucket();
  const now = () => opts.clock?.ms ?? opts.now ?? Date.UTC(2026, 11, 8, 2, 0, 0);
  const puts: string[] = [];
  const gets: string[] = [];
  const ageReads: string[] = [];
  const logs: string[] = [];
  const reports: Array<Record<string, unknown>> = [];
  for (const [path, value] of Object.entries(opts.kept ?? {})) {
    const key = `${opts.siteId.toLowerCase()}/${version}${path}`;
    held.set(key, JSON.stringify(value));
    writtenAt.set(key, now());
  }
  const store: FloorStore = {
    put: async (key, body) => {
      puts.push(key);
      held.set(key, body);
      writtenAt.set(key, now());
    },
    storedAt: async (key) => {
      ageReads.push(key);
      return writtenAt.get(key) ?? null;
    },
    get: async (key) => {
      gets.push(key);
      return held.get(key) ?? null;
    },
    ...override,
  };
  const floor = createSiteFloor({
    store,
    written: opts.written ?? createWrittenFloorKeys(),
    siteId: opts.siteId,
    version,
    now,
    log: (l) => logs.push(l),
    report: (fields) => reports.push(fields),
  });
  return {
    floor,
    held,
    puts,
    gets,
    ageReads,
    logs,
    reports,
    events: (name) => logs.map((l) => JSON.parse(l) as Record<string, unknown>).filter((e) => e.event === name),
  };
}
