/**
 * The resolver answer (release E plan 7.2 "Resolver answer", 7.4.1 "Resolver parked shape"; hosting
 * design 6.2): what VR_Client_API's `GET /fleet/site?host=` answers for one host, checked here as a
 * whole before the shared server acts on any of it. Pure (no Next, no AWS), so `node --test` reaches it.
 *
 * A site answer: `{ siteId, groupID, apiKey, internalMeterKey, lifecycle, canonicalHost, wwwPreferred,
 * state, redirectTo, scriptPolicy, version, paused }`. A parked answer (R-PARK 3.3): `state: 'parked'`,
 * `groupID`, `canonicalHost`, `redirectTo`, `parked: { businessName, accent }`, and every key null.
 * Anything else is refused WHOLE (`FleetAnswerError`): a half-read answer could route a host to the
 * wrong site or read with the wrong key. The error's message names the field, never a value, because
 * the answer holds the group's API key and its derived internal-meter key.
 */

export type ScriptPolicy = 'enforce' | 'report-only';

export interface FleetSiteAnswer {
  kind: 'site';
  siteId: string;
  groupID: string;
  /** Server-only: never logged, never in a browser bundle. */
  apiKey: string;
  /** The group's DERIVED internal-meter key (design 6.2, review B4); null when the API holds no master. Server-only. */
  internalMeterKey: string | null;
  lifecycle: string | null;
  canonicalHost: string;
  wwwPreferred: boolean;
  state: 'active' | 'retained';
  /** The canonical address to send a visitor to (the caller appends the request path), or null. */
  redirectTo: string | null;
  scriptPolicy: ScriptPolicy;
  /** The site version as an ISO instant, or null when the site stores none. */
  version: string | null;
  paused: boolean;
}

export interface FleetParkedAnswer {
  kind: 'parked';
  groupID: string;
  canonicalHost: string;
  redirectTo: string | null;
  businessName: string | null;
  accent: string | null;
}

export type FleetAnswer = FleetSiteAnswer | FleetParkedAnswer;

export class FleetAnswerError extends Error {
  constructor(field: string) {
    super(`resolver answer refused: ${field}`);
    this.name = 'FleetAnswerError';
  }
}

const OBJECT_ID = /^[0-9a-f]{24}$/i;
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const ACCENT = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const MAX_KEY_LENGTH = 512;
const MAX_BUSINESS_NAME = 120;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function objectId(raw: Record<string, unknown>, field: string): string {
  const value = raw[field];
  if (typeof value !== 'string' || !OBJECT_ID.test(value)) throw new FleetAnswerError(field);
  return value.toLowerCase();
}

function host(raw: Record<string, unknown>, field: string): string {
  const value = raw[field];
  if (typeof value !== 'string' || !HOST.test(value)) throw new FleetAnswerError(field);
  return value;
}

/** An https origin (plus an optional path) with no credentials, query or fragment, or null. */
function redirectTo(raw: Record<string, unknown>): string | null {
  const value = raw.redirectTo;
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new FleetAnswerError('redirectTo');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new FleetAnswerError('redirectTo');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !HOST.test(url.hostname)) {
    throw new FleetAnswerError('redirectTo');
  }
  return `${url.origin}${url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')}`;
}

function secretKey(raw: Record<string, unknown>, field: string): string {
  const value = raw[field];
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_KEY_LENGTH) throw new FleetAnswerError(field);
  return value;
}

function optionalSecretKey(raw: Record<string, unknown>, field: string): string | null {
  return raw[field] === null || raw[field] === undefined ? null : secretKey(raw, field);
}

function parseParked(raw: Record<string, unknown>): FleetParkedAnswer {
  // A parked answer never carries a key of any kind (R-PARK 3.3); one that does is not a parked answer.
  if (raw.apiKey != null || raw.internalMeterKey != null || raw.siteId != null) throw new FleetAnswerError('parked keys');
  const parked = raw.parked;
  if (!isRecord(parked)) throw new FleetAnswerError('parked');
  const name = typeof parked.businessName === 'string' ? parked.businessName.trim().slice(0, MAX_BUSINESS_NAME) : '';
  const accent = typeof parked.accent === 'string' && ACCENT.test(parked.accent) ? parked.accent : null;
  return {
    kind: 'parked',
    groupID: objectId(raw, 'groupID'),
    canonicalHost: host(raw, 'canonicalHost'),
    redirectTo: redirectTo(raw),
    businessName: name || null,
    accent,
  };
}

/** The answer's `data`, checked whole; throws `FleetAnswerError` naming the first field refused. */
export function parseFleetAnswer(raw: unknown): FleetAnswer {
  if (!isRecord(raw)) throw new FleetAnswerError('answer');
  if (raw.state === 'parked') return parseParked(raw);
  if (raw.state !== 'active' && raw.state !== 'retained') throw new FleetAnswerError('state');
  const version = raw.version;
  if (version !== null && version !== undefined && (typeof version !== 'string' || !ISO_INSTANT.test(version))) {
    throw new FleetAnswerError('version');
  }
  const policy = raw.scriptPolicy;
  if (policy !== 'enforce' && policy !== 'report-only') throw new FleetAnswerError('scriptPolicy');
  if (typeof raw.paused !== 'boolean') throw new FleetAnswerError('paused');
  if (typeof raw.wwwPreferred !== 'boolean') throw new FleetAnswerError('wwwPreferred');
  const lifecycle = raw.lifecycle;
  if (lifecycle !== null && lifecycle !== undefined && typeof lifecycle !== 'string') throw new FleetAnswerError('lifecycle');
  return {
    kind: 'site',
    siteId: objectId(raw, 'siteId'),
    groupID: objectId(raw, 'groupID'),
    apiKey: secretKey(raw, 'apiKey'),
    internalMeterKey: optionalSecretKey(raw, 'internalMeterKey'),
    lifecycle: typeof lifecycle === 'string' ? lifecycle : null,
    canonicalHost: host(raw, 'canonicalHost'),
    wwwPreferred: raw.wwwPreferred,
    state: raw.state,
    redirectTo: redirectTo(raw),
    scriptPolicy: policy,
    version: typeof version === 'string' ? version : null,
    paused: raw.paused,
  };
}

/** Lowercased, a port and one trailing dot dropped; null when it is not a host name. */
export function normalizeHost(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const value = raw.trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  return HOST.test(value) ? value : null;
}

/** The `[v]` path segment for a version: the instant's epoch milliseconds, `0` for a site with none. */
export function versionToken(version: string | null): string {
  if (!version) return '0';
  const ms = Date.parse(version);
  return Number.isFinite(ms) ? String(ms) : '0';
}
