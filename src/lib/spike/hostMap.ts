/**
 * The spike host map and credentials, as the spike resolver reads them (R-SPIKE-SERVER T11; design
 * 2.5's FINAL shapes). Pure: no I/O, no Next import, so `node --test` reaches it.
 *
 * Host map (SSM `/vivreal/spike/sites/hosts`, or the fixtures):
 *   {"v":1,"hosts":{"<host>":{"state":"active"|"parked","siteId":"<24 hex>"|null,"groupID":"<24 hex>",
 *    "canonicalHost":"<host>","csp":{"<header>":"<value>"}|null,"parked":{"businessName","accent"}|null,
 *    "test":{"failReads":false,"meterKeyOf":null}}}}
 * Credentials (secret `vivreal-sites-spike/site-credentials`, or the fixtures):
 *   {"<siteId>":{"apiKey":"...","internalMeterKey":"...","groupID":"..."}}
 *
 * A malformed map is refused whole (the resolver then serves its last good map, design 6.2), so one
 * bad entry never half-applies. Nothing here ever logs or returns a key in an error message.
 */

export interface SpikeTestSwitches {
  failReads: boolean;
  meterKeyOf: string | null;
}

export interface HostEntry {
  state: 'active' | 'parked';
  siteId: string | null;
  groupID: string;
  canonicalHost: string;
  csp: Readonly<Record<string, string>> | null;
  parked: { businessName: string; accent: string } | null;
  test: SpikeTestSwitches;
}

export interface HostMap {
  hosts: ReadonlyMap<string, HostEntry>;
}

export interface SiteCredentials {
  apiKey: string;
  internalMeterKey: string | null;
  groupID: string;
}

export const NO_TEST_SWITCHES: SpikeTestSwitches = Object.freeze({ failReads: false, meterKeyOf: null });

const OBJECT_ID = /^[0-9a-f]{24}$/i;
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ACCENT = /^#[0-9a-f]{6}$/i;
const CSP_HEADER = /^content-security-policy(-report-only)?$/i;

/** Lowercased, port and one trailing dot dropped; null when it is not a host name. */
export function normalizeHost(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const host = raw.trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  return HOST.test(host) ? host : null;
}

/** A host with any label starting `spike-` (design 3: decided from the host, never the map). */
export function isSpikeHost(host: string): boolean {
  return host.split('.').some((label) => label.startsWith('spike-'));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class HostMapError extends Error {
  override name = 'HostMapError';
}

function parseEntry(host: string, raw: unknown): HostEntry {
  if (!isRecord(raw)) throw new HostMapError(`host map entry ${host} is not an object`);
  const { state, siteId, groupID, canonicalHost, csp, parked, test } = raw;
  if (state !== 'active' && state !== 'parked') throw new HostMapError(`host map entry ${host}: state must be active or parked`);
  if (typeof groupID !== 'string' || !OBJECT_ID.test(groupID)) throw new HostMapError(`host map entry ${host}: groupID must be 24 hex`);
  const canonical = normalizeHost(typeof canonicalHost === 'string' ? canonicalHost : null);
  if (!canonical) throw new HostMapError(`host map entry ${host}: canonicalHost is not a host`);
  let site: string | null = null;
  let parkedEntry: HostEntry['parked'] = null;
  if (state === 'active') {
    if (typeof siteId !== 'string' || !OBJECT_ID.test(siteId)) throw new HostMapError(`host map entry ${host}: an active entry needs a 24 hex siteId`);
    site = siteId;
  } else {
    if (!isRecord(parked) || typeof parked.businessName !== 'string' || !parked.businessName.trim()) {
      throw new HostMapError(`host map entry ${host}: a parked entry needs parked.businessName`);
    }
    if (typeof parked.accent !== 'string' || !ACCENT.test(parked.accent)) throw new HostMapError(`host map entry ${host}: parked.accent must be #rrggbb`);
    parkedEntry = { businessName: parked.businessName, accent: parked.accent };
  }
  let cspEntry: Record<string, string> | null = null;
  if (csp !== null && csp !== undefined) {
    if (!isRecord(csp)) throw new HostMapError(`host map entry ${host}: csp must be an object or null`);
    cspEntry = {};
    for (const [name, value] of Object.entries(csp)) {
      if (!CSP_HEADER.test(name) || typeof value !== 'string') throw new HostMapError(`host map entry ${host}: csp holds only Content-Security-Policy headers`);
      cspEntry[name] = value;
    }
  }
  let switches = NO_TEST_SWITCHES;
  if (test !== undefined && test !== null) {
    if (!isRecord(test)) throw new HostMapError(`host map entry ${host}: test must be an object`);
    const meterKeyOf = test.meterKeyOf ?? null;
    if (meterKeyOf !== null && (typeof meterKeyOf !== 'string' || !OBJECT_ID.test(meterKeyOf))) {
      throw new HostMapError(`host map entry ${host}: test.meterKeyOf must be a 24 hex site id or null`);
    }
    switches = { failReads: test.failReads === true, meterKeyOf };
  }
  return { state, siteId: site, groupID, canonicalHost: canonical, csp: cspEntry, parked: parkedEntry, test: switches };
}

/** The host map, validated whole; throws on any malformed part. */
export function parseHostMap(raw: unknown): HostMap {
  const value = typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw;
  if (!isRecord(value) || value.v !== 1 || !isRecord(value.hosts)) throw new HostMapError('host map must be {"v":1,"hosts":{...}}');
  const hosts = new Map<string, HostEntry>();
  for (const [rawHost, entry] of Object.entries(value.hosts)) {
    const host = normalizeHost(rawHost);
    if (!host) throw new HostMapError('host map holds a key that is not a host');
    hosts.set(host, parseEntry(host, entry));
  }
  return { hosts };
}

/**
 * The credentials, by site id. A malformed entry is left out (the resolver answers 503 for its
 * host); the error names the site id only, never a value.
 */
export function parseCredentials(raw: unknown): { bySite: ReadonlyMap<string, SiteCredentials>; skipped: string[] } {
  const value = typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw;
  if (!isRecord(value)) throw new HostMapError('credentials must be an object keyed by site id');
  const bySite = new Map<string, SiteCredentials>();
  const skipped: string[] = [];
  for (const [siteId, entry] of Object.entries(value)) {
    const ok =
      OBJECT_ID.test(siteId) &&
      isRecord(entry) &&
      typeof entry.apiKey === 'string' &&
      entry.apiKey.length > 0 &&
      typeof entry.groupID === 'string' &&
      OBJECT_ID.test(entry.groupID) &&
      (entry.internalMeterKey === undefined || entry.internalMeterKey === null || typeof entry.internalMeterKey === 'string');
    if (!ok || !isRecord(entry)) {
      skipped.push(OBJECT_ID.test(siteId) ? siteId : '(not a site id)');
      continue;
    }
    bySite.set(siteId, {
      apiKey: entry.apiKey as string, // checked to be a non-empty string above
      internalMeterKey: typeof entry.internalMeterKey === 'string' && entry.internalMeterKey ? entry.internalMeterKey : null,
      groupID: entry.groupID as string, // checked to be 24 hex above
    });
  }
  return { bySite, skipped };
}
