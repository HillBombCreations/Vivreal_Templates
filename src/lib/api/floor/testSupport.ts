/**
 * Test support for the floor: a site floor over an in-memory store, with every put, get and log
 * line counted. Not imported by app code.
 */
import { createSiteFloor, createWrittenFloorKeys, type FloorStore, type SiteFloor, type WrittenFloorKeys } from './siteFloor.ts';

export interface FloorHarness {
  readonly floor: SiteFloor;
  /** The store's contents, by store key. */
  readonly held: Map<string, string>;
  readonly puts: string[];
  readonly gets: string[];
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
  store?: Partial<FloorStore>;
  /** The process's record of written keys; a fresh one unless a test shares one between two floors. */
  written?: WrittenFloorKeys;
}): FloorHarness {
  const version = opts.version ?? '1';
  const { store: override } = opts;
  const held = new Map<string, string>();
  const puts: string[] = [];
  const gets: string[] = [];
  const logs: string[] = [];
  const reports: Array<Record<string, unknown>> = [];
  for (const [path, value] of Object.entries(opts.kept ?? {})) {
    held.set(`${opts.siteId.toLowerCase()}/${version}${path}`, JSON.stringify(value));
  }
  const store: FloorStore = {
    put: async (key, body) => {
      puts.push(key);
      held.set(key, body);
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
    now: () => opts.now ?? Date.UTC(2026, 11, 8, 2, 0, 0),
    log: (l) => logs.push(l),
    report: (fields) => reports.push(fields),
  });
  return {
    floor,
    held,
    puts,
    gets,
    logs,
    reports,
    events: (name) => logs.map((l) => JSON.parse(l) as Record<string, unknown>).filter((e) => e.event === name),
  };
}
