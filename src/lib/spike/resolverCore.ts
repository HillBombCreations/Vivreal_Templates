/**
 * The spike resolver (R-SPIKE-SERVER T11): host to site runtime config, design 6.2's contract
 * shape, answered from two sources instead of the real register: the host map and the credentials
 * (./hostMap.ts), plus each site's version from VR_Client_API's existing `GET /tenant/siteVersion`.
 * Pure: every source is injected (./resolver.ts wires the real ones and the fixtures), so
 * `node --test` reaches all of it.
 *
 * Caching (design 6.2, 2.5): the map 60 s; on a failed map read the last good map for at most 15
 * minutes, and on that last-known map a host it does not hold answers `unavailable` (503), never
 * `unknown` (404), so a crawler retries. Credentials: a good read is kept, and read again only for a
 * site it does not hold, at most once per `MAP_TTL_MS` (SS7.2 adds sites mid-run, SS-3 review B4); a
 * failed read is not kept, so the next request tries again, and never replaces the last good read.
 * The version about 5 s, its last good value for at most 15 minutes on a failed read. Concurrent
 * reads of one source share the one in flight.
 *
 * Decided from the HOST, never the map (design 3): `spikeHost` and the test switches, which reach
 * the answer only on a `spike-*` host. Keys never enter a resolution; `credentialsFor` hands them to
 * server code that reads with them, and no line here logs one.
 */
import {
  HostMapError,
  isSpikeHost,
  NO_TEST_SWITCHES,
  normalizeHost,
  parseCredentials,
  parseHostMap,
  type HostEntry,
  type HostMap,
  type SiteCredentials,
  type SpikeTestSwitches,
} from './hostMap.ts';

export const MAP_TTL_MS = 60_000;
export const VERSION_TTL_MS = 5_000;
export const LAST_KNOWN_MS = 15 * 60_000;

export type UnavailableReason =
  | 'map-unreadable'
  | 'credentials-unreadable'
  | 'no-credentials'
  | 'credentials-group-mismatch'
  | 'version-unreadable';

export type SpikeResolution =
  | {
      kind: 'site';
      host: string;
      canonicalHost: string;
      siteId: string;
      groupID: string;
      version: string;
      csp: Readonly<Record<string, string>> | null;
      test: SpikeTestSwitches;
      spikeHost: boolean;
    }
  | {
      kind: 'parked';
      host: string;
      canonicalHost: string;
      groupID: string;
      businessName: string;
      accent: string;
      spikeHost: boolean;
    }
  | { kind: 'redirect'; host: string; location: string }
  | { kind: 'unknown'; host: string }
  | { kind: 'unavailable'; host: string; reason: UnavailableReason };

export type ParkedResolution = Extract<SpikeResolution, { kind: 'parked' }>;

export interface SpikeResolverDeps {
  /** The host map as stored (a JSON string or the parsed value). */
  readHostMap: () => Promise<unknown>;
  /** The credentials as stored (a JSON string or the parsed value). */
  readCredentials: () => Promise<unknown>;
  /** VR_Client_API's version answer's `updatedAt` for `siteId`, read with that site's key: an ISO instant, or null when the site stores none. */
  readSiteVersion: (siteId: string, apiKey: string) => Promise<string | null>;
  now: () => number;
  /** Operational lines: host names, site ids and counts only, never a value. */
  log: (line: string) => void;
}

export interface SpikeResolver {
  resolve: (rawHost: string | null | undefined) => Promise<SpikeResolution>;
  credentialsFor: (siteId: string) => Promise<SiteCredentials | null>;
  /**
   * Whether the map holds `rawHost` as a parked canonical host, from the map alone (no credentials,
   * no version read, so no Client call): the gate's write rule asks it before any resolution (T4).
   * False when the map cannot be read.
   */
  isParked: (rawHost: string | null | undefined) => Promise<boolean>;
  /**
   * The holding page's answer for a parked canonical host, from the map alone (no credentials, no
   * version read, so no Client call); null for any other host, a promoted one included, or when
   * the map cannot be read. The `/pk/[host]` ISR render reads this, never `resolve`: a version read
   * is a no-store fetch, and inside that render Next answers it 500 "Page changed from static to
   * dynamic at runtime" (part B2, a parked host promoted while its page rendered).
   */
  parkedIdentity: (rawHost: string | null | undefined) => Promise<ParkedResolution | null>;
  /**
   * The test switches for a site's reads (T12). A render is per site, not per host (one ISR page
   * serves every host of the site), so the switches act only when EVERY host the map gives this
   * site is a `spike-*` host, decided from the hosts, never the map's flags: a site any other host
   * serves never gets one. Two spike entries that disagree on `meterKeyOf` give none. No map, none.
   */
  testSwitchesFor: (siteId: string) => Promise<SpikeTestSwitches>;
}

/** The `[v]` path segment for a version: the instant's epoch milliseconds, `0` for a site with none. */
export function versionToken(updatedAt: string | null): string {
  if (!updatedAt) return '0';
  const ms = Date.parse(updatedAt);
  return Number.isFinite(ms) ? String(ms) : '0';
}

interface Timed<T> {
  value: T;
  at: number;
}

export function createSpikeResolver(deps: SpikeResolverDeps): SpikeResolver {
  let map: Timed<HostMap> | null = null;
  let mapInFlight: Promise<Timed<HostMap> | null> | null = null;
  let credentials: Timed<ReadonlyMap<string, SiteCredentials>> | null = null;
  let credentialsInFlight: Promise<Timed<ReadonlyMap<string, SiteCredentials>>> | null = null;
  const versions = new Map<string, Timed<string>>();
  const versionsInFlight = new Map<string, Promise<string | null>>();

  /** The map to answer from, and whether it is only the last-known one. Null: none usable. */
  async function currentMap(): Promise<{ map: HostMap; lastKnown: boolean } | null> {
    const now = deps.now();
    if (map && now - map.at < MAP_TTL_MS) return { map: map.value, lastKnown: false };
    mapInFlight ??= (async () => {
      try {
        const fresh = { value: parseHostMap(await deps.readHostMap()), at: deps.now() };
        map = fresh;
        return fresh;
      } catch (err) {
        deps.log(`[spikeResolver] host map read failed (${errorName(err)}); last good map ${map ? `${Math.round((deps.now() - map.at) / 1000)} s old` : 'none'}`);
        return null;
      } finally {
        mapInFlight = null;
      }
    })();
    const fresh = await mapInFlight;
    if (fresh) return { map: fresh.value, lastKnown: false };
    if (map && deps.now() - map.at < LAST_KNOWN_MS) return { map: map.value, lastKnown: true };
    return null;
  }

  /** One credentials read, shared by every caller while it is in flight; only a good read is kept. */
  function readCredentials(): Promise<Timed<ReadonlyMap<string, SiteCredentials>>> {
    if (credentialsInFlight) return credentialsInFlight;
    const pending = (async () => {
      const { bySite, skipped } = parseCredentials(await deps.readCredentials());
      deps.log(`[spikeResolver] credentials read: ${bySite.size} sites${skipped.length ? `, ${skipped.length} malformed (${skipped.join(', ')})` : ''}`);
      const fresh = { value: bySite, at: deps.now() };
      credentials = fresh;
      return fresh;
    })();
    credentialsInFlight = pending;
    // Cleared by identity once settled, so a read that fails before its first await cannot stay in flight.
    const settle = () => {
      if (credentialsInFlight === pending) credentialsInFlight = null;
    };
    pending.then(settle, settle);
    return pending;
  }

  async function credentialsFor(siteId: string): Promise<SiteCredentials | null> {
    const held = credentials;
    if (!held) return (await readCredentials()).value.get(siteId) ?? null;
    const found = held.value.get(siteId);
    if (found) return found;
    // A site missing from a read older than MAP_TTL_MS may have been added since (SS7.2): read once more.
    if (deps.now() - held.at < MAP_TTL_MS) return null;
    return (await readCredentials()).value.get(siteId) ?? null;
  }

  async function siteVersion(siteId: string, apiKey: string): Promise<string | null> {
    const now = deps.now();
    const held = versions.get(siteId);
    if (held && now - held.at < VERSION_TTL_MS) return held.value;
    let pending = versionsInFlight.get(siteId);
    if (!pending) {
      pending = (async () => {
        try {
          const token = versionToken(await deps.readSiteVersion(siteId, apiKey));
          versions.set(siteId, { value: token, at: deps.now() });
          return token;
        } catch (err) {
          deps.log(`[spikeResolver] version read failed for site ${siteId} (${errorName(err)})`);
          return null;
        } finally {
          versionsInFlight.delete(siteId);
        }
      })();
      versionsInFlight.set(siteId, pending);
    }
    const token = await pending;
    if (token !== null) return token;
    const last = versions.get(siteId);
    return last && deps.now() - last.at < LAST_KNOWN_MS ? last.value : null;
  }

  /** The parked answer for a canonical host's entry, or null when the entry is not parked. */
  function parkedEntry(host: string, entry: HostEntry): ParkedResolution | null {
    if (entry.state !== 'parked' || !entry.parked) return null;
    return {
      kind: 'parked',
      host,
      canonicalHost: entry.canonicalHost,
      groupID: entry.groupID,
      businessName: entry.parked.businessName,
      accent: entry.parked.accent,
      spikeHost: isSpikeHost(host),
    };
  }

  async function resolveEntry(host: string, entry: HostEntry): Promise<SpikeResolution> {
    if (host !== entry.canonicalHost) return { kind: 'redirect', host, location: `https://${entry.canonicalHost}` };
    const spikeHost = isSpikeHost(host);
    const parked = parkedEntry(host, entry);
    if (parked) return parked;
    const siteId = entry.siteId;
    if (!siteId) return { kind: 'unavailable', host, reason: 'map-unreadable' };
    let creds: SiteCredentials | null;
    try {
      creds = await credentialsFor(siteId);
    } catch (err) {
      deps.log(`[spikeResolver] credentials read failed (${errorName(err)})`);
      return { kind: 'unavailable', host, reason: 'credentials-unreadable' };
    }
    if (!creds) return { kind: 'unavailable', host, reason: 'no-credentials' };
    // The map and the credentials must agree on whose site this is, or the host could read another group's content.
    if (creds.groupID !== entry.groupID) return { kind: 'unavailable', host, reason: 'credentials-group-mismatch' };
    const version = await siteVersion(siteId, creds.apiKey);
    if (version === null) return { kind: 'unavailable', host, reason: 'version-unreadable' };
    return {
      kind: 'site',
      host,
      canonicalHost: entry.canonicalHost,
      siteId,
      groupID: entry.groupID,
      version,
      csp: entry.csp,
      // Test switches act only on a spike host, decided from the host (design 1.3 T12).
      test: spikeHost ? entry.test : NO_TEST_SWITCHES,
      spikeHost,
    };
  }

  async function resolve(rawHost: string | null | undefined): Promise<SpikeResolution> {
    const host = normalizeHost(rawHost);
    if (!host) return { kind: 'unknown', host: '' };
    const current = await currentMap();
    if (!current) return { kind: 'unavailable', host, reason: 'map-unreadable' };
    const entry = current.map.hosts.get(host);
    if (entry) return resolveEntry(host, entry);
    // `www.<host>` with no entry of its own answers 301 to its apex entry (design 2.5).
    if (host.startsWith('www.')) {
      const apex = current.map.hosts.get(host.slice(4));
      if (apex) return { kind: 'redirect', host, location: `https://${apex.canonicalHost}` };
    }
    // On a last-known map a host it does not hold may be a new one: 503, so a crawler retries.
    return current.lastKnown ? { kind: 'unavailable', host, reason: 'map-unreadable' } : { kind: 'unknown', host };
  }

  async function parkedIdentity(rawHost: string | null | undefined): Promise<ParkedResolution | null> {
    const host = normalizeHost(rawHost);
    if (!host) return null;
    const current = await currentMap();
    const entry = current?.map.hosts.get(host);
    if (!entry || entry.canonicalHost !== host) return null;
    return parkedEntry(host, entry);
  }

  async function isParked(rawHost: string | null | undefined): Promise<boolean> {
    return (await parkedIdentity(rawHost)) !== null;
  }

  async function testSwitchesFor(siteId: string): Promise<SpikeTestSwitches> {
    const current = siteId ? await currentMap() : null;
    if (!current) return NO_TEST_SWITCHES;
    const entries = [...current.map.hosts].filter(([, entry]) => entry.siteId === siteId);
    if (entries.length === 0 || entries.some(([host]) => !isSpikeHost(host))) return NO_TEST_SWITCHES;
    const meterKeys = new Set(entries.map(([, entry]) => entry.test.meterKeyOf));
    return {
      failReads: entries.some(([, entry]) => entry.test.failReads),
      meterKeyOf: meterKeys.size === 1 ? [...meterKeys][0] : null,
    };
  }

  return { resolve, credentialsFor, isParked, parkedIdentity, testSwitchesFor };
}

/**
 * What a log line may say about a failure: a host map refusal's own words (they name hosts only),
 * else the error's class name alone, because an SDK or JSON error message can quote a request or a
 * fragment of the secret it was reading.
 */
function errorName(err: unknown): string {
  if (err instanceof HostMapError) return err.message;
  return err instanceof Error ? err.name : typeof err;
}
