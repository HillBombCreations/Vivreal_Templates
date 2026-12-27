/**
 * The site resolver (release E, hosting design 6.2; NEW-SITE-DEPLOY-TOKEN's Templates half: a new
 * site serves from the address register with no app of its own). Host to site runtime config, read
 * from VR_Client_API's `GET /fleet/site?host=` (plan 7.2) and held per server process. Pure: every
 * source is injected (./resolver.ts wires the real ones), so `node --test` reaches all of it.
 *
 * Caching (design 6.2):
 *  - the answer of a host that serves (a site, a parked page) 60 s; a forward's and an unknown host's
 *    (a 404) 5 s, since that is what a new site and an owner's new address answer until they go live
 *    (NEW-SITE-404-FIRST-SECONDS, OWN-ADDRESS-GO-LIVE-MINUTE). One such name costs at most one read
 *    each 5 s per server process, whatever its traffic;
 *  - at most `MAX_HOSTS` hosts, least recently used dropped first;
 *  - on a failed read, the last answer this server held for that host, for at most 15 minutes (fail
 *    open, like the edge site map); a host with nothing held, or only an unknown answer, answers
 *    `unavailable` (503), never `unknown` (404), so a crawler retries rather than drops it;
 *  - the site version about 5 s, from `GET /tenant/siteVersion` with the site's own key, seeded by
 *    the resolver answer's own `version`; its last good value for at most 15 minutes on a failed read;
 *  - concurrent reads of one host, or of one site's version, share the one in flight.
 *
 * Keys never enter a resolution: `credentialsFor(siteId)` hands them to server code that reads with
 * them, and no line here logs one (log lines carry host names, site ids and outcomes only).
 *
 * Deadlines (site-server capacity T7, plan S16): a host read waits `FLEET_READ_COLD_MS` when nothing
 * usable is held for the host and `FLEET_READ_HELD_MS` when a held answer can stand in; a version read
 * waits `SITE_VERSION_READ_MS`. Each is raced against an awake-time timer (`startAwakeTimeout`, so a
 * frozen instance never times out on thaw) and aborts its read's signal, the fence probe's shape
 * (`../cacheInvalidation.ts`, `runProbe`): raced, not trusted to the abort alone. A cut read is a
 * failed read: the held answer, or the last good version, as before.
 *
 * One wait per request (walk defect SC-1): a request resolves its host once, at the gate, then asks
 * `credentialsFor` again and again, one caller after another. So a host read that fails while the
 * site's keys are held is remembered on those keys for `FAILED_READ_MEMORY_MS`, and `credentialsFor`
 * answers from them at once instead of waiting for the same read again. `resolve` never looks at that
 * memory: the next request reads the host itself, so a recovered, moved, parked or deleted host shows
 * as soon as it did before. The memory never touches the held answer's age and is never kept for a host
 * with no answer to serve: once the held answer is 15 minutes old it answers "no keys", at once too
 * (TPL-HELD-AGES-OUT), so an answer that ages out inside a request costs no caller a second wait.
 *
 * TPL-PEEK-PARKED (delta 5, review N1): `peekParked(host)` answers from the held entry WITHOUT
 * refreshing it when one is held, whatever its age, and reads once only when none is. The parked
 * page's render calls it right after the middleware resolved the same host on the same resolver
 * (TPL-ONE-RESOLVER), so a promotion landing at the 60 s boundary can never turn the page the
 * middleware routed as parked into a 404.
 */
import { startAwakeTimeout } from '../awakeTimeout.ts';
import { normalizeHost, parseFleetAnswer, versionToken, type FleetAnswer, type FleetParkedAnswer, type ScriptPolicy } from './fleetAnswer.ts';

export const HOST_TTL_MS = 60_000;
/** How long a forward or an unknown host's 404 is held: the longest a site that just went live still answers it. */
export const HOST_NOT_SERVING_TTL_MS = 5_000;
export const VERSION_TTL_MS = 5_000;
export const LAST_KNOWN_MS = 15 * 60_000;
export const MAX_HOSTS = 10_000;

/**
 * A host read's deadline with nothing usable held: a new instance waits for a cold Client API
 * (the S15 cold figure, the shell reads' cold deadline), since its only other answer is a 503.
 */
export const FLEET_READ_COLD_MS = 6_100;
/** A host read's deadline while a held answer can stand in (S15 held): a slow read serves the held one. */
export const FLEET_READ_HELD_MS = 3_000;
/**
 * A version read's deadline, held or cold alike: a warm Client API answers in under 0.9 s (p99 742 ms,
 * slowest 881 ms, the evidence behind the fence probe's 1,500), and a cut read serves the last good
 * version, which is always held while the host answer is usable (both seeded together, both 15 min).
 */
export const SITE_VERSION_READ_MS = 1_500;

/**
 * How long `credentialsFor` answers from the held keys after a failed host read: the longest a request
 * can run (the site server's Timeout, 30 s, pinned in `../deadlineChain.test.ts`), so two waits for a
 * host read never fall in one request. A shorter one would let a long request wait twice.
 */
export const FAILED_READ_MEMORY_MS = 30_000;

/** What one resolver read gave: the answer's `data`, or `unknown` for the API's 404. Anything else throws. */
export type FleetRead = { status: 'found'; data: unknown } | { status: 'unknown' };

export interface SiteCredentials {
  groupID: string;
  /** Server-only, never logged. */
  apiKey: string;
  /** The group's derived internal-meter key, or null. Server-only, never logged. */
  internalMeterKey: string | null;
}

export type UnavailableReason = 'resolver-unreadable' | 'version-unreadable';

export interface SiteResolution {
  kind: 'site';
  host: string;
  canonicalHost: string;
  siteId: string;
  groupID: string;
  /** The `[v]` token: epoch milliseconds of the site version, `0` for none. */
  version: string;
  lifecycle: string | null;
  scriptPolicy: ScriptPolicy;
  paused: boolean;
}

export interface ParkedResolution {
  kind: 'parked';
  host: string;
  canonicalHost: string;
  groupID: string;
  businessName: string | null;
  accent: string | null;
}

export type Resolution =
  | SiteResolution
  | ParkedResolution
  | { kind: 'redirect'; host: string; location: string }
  | { kind: 'unknown'; host: string }
  | { kind: 'unavailable'; host: string; reason: UnavailableReason };

export interface ResolverDeps {
  /** One `GET /fleet/site?host=` read. Throws on a transport failure or any status but 200 and 404. */
  readFleetSite: (host: string, signal?: AbortSignal) => Promise<FleetRead>;
  /** The site's version (an ISO instant, or null for none), read with that site's own keys. */
  readSiteVersion: (siteId: string, credentials: SiteCredentials, signal?: AbortSignal) => Promise<string | null>;
  now: () => number;
  /** Operational lines: host names, site ids and outcomes only, never a value. */
  log: (line: string) => void;
  /** The deadline timer; an awake-time timer by default (tests inject a clock). */
  startTimeout?: (ms: number, onExpire: () => void) => { cancel(): void };
}

/** Test seam only: a version cache the test holds, so it can clear an entry. */
export interface ResolverInternals {
  versions?: Map<string, { value: string; at: number }>;
}

/** Thrown into a read that passed its deadline; logged by class name like any failed read. */
export class ReadDeadlineError extends Error {
  override name = 'ReadDeadlineError';
}

export interface SiteResolver {
  resolve: (rawHost: string | null | undefined) => Promise<Resolution>;
  /** The keys of a site this server has resolved a host for, refreshed through that host; null when none. */
  credentialsFor: (siteId: string) => Promise<SiteCredentials | null>;
  /** A parked canonical host's identity from the held entry (no refresh when one is held); null for any other host. */
  peekParked: (rawHost: string | null | undefined) => Promise<ParkedResolution | null>;
}

interface Held {
  /** Null: the API answered 404 for this host. */
  answer: FleetAnswer | null;
  at: number;
}

interface Timed<T> {
  value: T;
  at: number;
}

/** A site's keys and the host they were read through; a new read replaces the whole entry. */
interface HeldCredentials extends Timed<SiteCredentials> {
  host: string;
  /** When a host read last failed while these keys were held (SC-1); absent since they were read. */
  failedAt?: number;
}

export function createSiteResolver(deps: ResolverDeps, internals: ResolverInternals = {}): SiteResolver {
  const hosts = new Map<string, Held>();
  const hostsInFlight = new Map<string, Promise<Held | null>>();
  const sites = new Map<string, HeldCredentials>();
  const versions: Map<string, Timed<string>> = internals.versions ?? new Map();
  const startTimeout = deps.startTimeout ?? ((ms: number, onExpire: () => void) => startAwakeTimeout(ms, onExpire));

  /** `read(signal)` raced against `ms`; past it the signal aborts and the race rejects with ReadDeadlineError. */
  async function withDeadline<T>(ms: number, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    let timer: { cancel(): void } | undefined;
    const cut = new Promise<never>((_, reject) => {
      timer = startTimeout(ms, () => {
        controller.abort();
        reject(new ReadDeadlineError(`no answer in ${ms} ms`));
      });
    });
    try {
      return await Promise.race([read(controller.signal), cut]);
    } finally {
      timer?.cancel();
    }
  }
  const versionsInFlight = new Map<string, Promise<string | null>>();

  /** Keeps `held` as the newest use of `host`, dropping the least recently used past MAX_HOSTS. */
  function remember(host: string, held: Held): void {
    hosts.delete(host);
    hosts.set(host, held);
    if (hosts.size > MAX_HOSTS) {
      const oldest = hosts.keys().next().value;
      if (oldest !== undefined) hosts.delete(oldest);
    }
    const answer = held.answer;
    if (answer?.kind === 'site') {
      sites.set(answer.siteId, {
        host,
        at: held.at,
        value: { groupID: answer.groupID, apiKey: answer.apiKey, internalMeterKey: answer.internalMeterKey },
      });
      // The answer's own version seeds the 5 s version cache, unless a newer read is already held.
      const token = versionToken(answer.version);
      const current = versions.get(answer.siteId);
      if (!current || Number(token) >= Number(current.value)) versions.set(answer.siteId, { value: token, at: held.at });
    }
  }

  /** One read of `host`, shared by every caller while it is in flight; null when it failed. */
  function readHost(host: string): Promise<Held | null> {
    let pending = hostsInFlight.get(host);
    if (pending) return pending;
    // A held answer that can stand in shortens the wait (T7): it is what a cut read serves.
    const standIn = hosts.get(host);
    const deadline = standIn?.answer && deps.now() - standIn.at < LAST_KNOWN_MS ? FLEET_READ_HELD_MS : FLEET_READ_COLD_MS;
    pending = (async () => {
      try {
        const read = await withDeadline(deadline, (signal) => deps.readFleetSite(host, signal));
        const held: Held = { answer: read.status === 'found' ? parseFleetAnswer(read.data) : null, at: deps.now() };
        remember(host, held);
        return held;
      } catch (err) {
        // A transport failure, a status other than 200 or 404, or an answer refused whole
        // (FleetAnswerError): nothing of it is kept, so a half-read answer is never used.
        deps.log(`[siteResolver] read failed for ${host} (${errorName(err)})`);
        return null;
      } finally {
        hostsInFlight.delete(host);
      }
    })();
    hostsInFlight.set(host, pending);
    return pending;
  }

  /** How long this answer is served without a read: short when the host does not serve (yet). */
  const heldFor = (answer: FleetAnswer | null): number => (answer && !answer.redirectTo ? HOST_TTL_MS : HOST_NOT_SERVING_TTL_MS);

  /** The entry to answer from, and whether it is only the last-known one; null when none is usable. */
  async function lookup(host: string): Promise<{ held: Held; lastKnown: boolean } | null> {
    const held = hosts.get(host);
    if (held && deps.now() - held.at < heldFor(held.answer)) return { held, lastKnown: false };
    const fresh = await readHost(host);
    if (fresh) return { held: fresh, lastKnown: false };
    const last = hosts.get(host);
    if (last && deps.now() - last.at < LAST_KNOWN_MS) return { held: last, lastKnown: true };
    return null;
  }

  /** Remembers, on the site's held keys, that its host could not be read just now (SC-1). */
  function noteFailedRead(siteId: string): void {
    const held = sites.get(siteId);
    if (held) held.failedAt = deps.now();
  }

  async function siteVersion(siteId: string, credentials: SiteCredentials): Promise<string | null> {
    const held = versions.get(siteId);
    if (held && deps.now() - held.at < VERSION_TTL_MS) return held.value;
    let pending = versionsInFlight.get(siteId);
    if (!pending) {
      pending = (async () => {
        try {
          const token = versionToken(await withDeadline(SITE_VERSION_READ_MS, (signal) => deps.readSiteVersion(siteId, credentials, signal)));
          versions.set(siteId, { value: token, at: deps.now() });
          return token;
        } catch (err) {
          deps.log(`[siteResolver] version read failed for site ${siteId} (${errorName(err)})`);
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

  function parkedOf(host: string, answer: FleetParkedAnswer): ParkedResolution {
    return {
      kind: 'parked',
      host,
      canonicalHost: answer.canonicalHost,
      groupID: answer.groupID,
      businessName: answer.businessName,
      accent: answer.accent,
    };
  }

  async function resolve(rawHost: string | null | undefined): Promise<Resolution> {
    const host = normalizeHost(rawHost);
    if (!host) return { kind: 'unknown', host: '' };
    const found = await lookup(host);
    if (!found) return { kind: 'unavailable', host, reason: 'resolver-unreadable' };
    const { answer } = found.held;
    if (!answer) return found.lastKnown ? { kind: 'unavailable', host, reason: 'resolver-unreadable' } : { kind: 'unknown', host };
    // By site, not by host: its keys may have been read last through another of its hosts (a www alias).
    if (found.lastKnown && answer.kind === 'site') noteFailedRead(answer.siteId);
    if (answer.redirectTo) return { kind: 'redirect', host, location: answer.redirectTo };
    if (answer.kind === 'parked') return parkedOf(host, answer);
    const version = await siteVersion(answer.siteId, { groupID: answer.groupID, apiKey: answer.apiKey, internalMeterKey: answer.internalMeterKey });
    if (version === null) return { kind: 'unavailable', host, reason: 'version-unreadable' };
    return {
      kind: 'site',
      host,
      canonicalHost: answer.canonicalHost,
      siteId: answer.siteId,
      groupID: answer.groupID,
      version,
      lifecycle: answer.lifecycle,
      scriptPolicy: answer.scriptPolicy,
      paused: answer.paused,
    };
  }

  async function credentialsFor(siteId: string): Promise<SiteCredentials | null> {
    const held = sites.get(siteId);
    if (!held) return null;
    const age = deps.now() - held.at;
    if (age >= HOST_TTL_MS) {
      const failedLately = held.failedAt !== undefined && deps.now() - held.failedAt < FAILED_READ_MEMORY_MS;
      if (failedLately) return age < LAST_KNOWN_MS ? held.value : null;
      const found = await lookup(held.host);
      if (!found || found.lastKnown) noteFailedRead(siteId);
    }
    const current = sites.get(siteId);
    // The host may now serve another site (a rename); its last keys stay usable only inside the last-known window.
    if (!current || deps.now() - current.at >= LAST_KNOWN_MS) return null;
    return current.value;
  }

  async function peekParked(rawHost: string | null | undefined): Promise<ParkedResolution | null> {
    const host = normalizeHost(rawHost);
    if (!host) return null;
    const held = hosts.get(host) ?? (await readHost(host));
    const answer = held?.answer;
    if (!answer || answer.kind !== 'parked' || answer.redirectTo || answer.canonicalHost !== host) return null;
    return parkedOf(host, answer);
  }

  return { resolve, credentialsFor, peekParked };
}

/** What a log line may say about a failure: the error's class name alone (an SDK or JSON message can quote a value). */
function errorName(err: unknown): string {
  return err instanceof Error ? err.name : typeof err;
}
