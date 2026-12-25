/**
 * The parked branch of `POST /api/subscribe` (release E PARK-TPL-3; R-PARK 3.4), ported from
 * vivreal-parking `src/app/api/subscribe/route.ts` and `src/lib/rateLimit.ts` at 53ca803e with
 * R-PARK's three changes:
 *  1. The domain is the parked entry's canonical host, which the middleware alone sets
 *     (`x-vivreal-parked-host`, every incoming copy deleted, reachable only with the edge secret):
 *     never the body, never `x-forwarded-host`. The `Origin` check compares against it.
 *  2. The visitor address is `CloudFront-Viewer-Address` alone; none answers 503 (fail closed).
 *  3. The grants are the shared server's own role (Templates' origin stack): `sqs:SendMessage` on
 *     the parked signups queue and `dynamodb:UpdateItem` on the public limiter, nothing else.
 * Kept: the honeypot's identical 202, the 4 KB body cap, the two caps (per visitor, then per
 * domain, as `checkSignupLimits` ran them) each failing CLOSED on both a missing table and a
 * storage error, and a message built from two named fields.
 *
 * Pure: the limiter and the queue are injected (./signup.ts wires them), so `node --test` drives
 * every branch. Nothing here ever logs the address a visitor typed.
 */
import { normalizeHost } from '../hosting/fleetAnswer.ts';
import { HONEYPOT_FIELD, type SubscribeErrorCode } from './formContract.ts';

/** An email and a honeypot. Anything larger is not this form (bytes by the header, characters by the body). */
export const MAX_BODY_LENGTH = 4096;

/** One signup per visitor is normal. Five an hour is a generous ceiling on a human. */
export const IP_LIMIT = 5;
export const IP_WINDOW_SEC = 60 * 60;

/** Every visitor of one held address together, its bare name and its www name, an hour. */
export const DOMAIN_LIMIT = 60;
export const DOMAIN_WINDOW_SEC = 60 * 60;

export interface ParkedSignupRequest {
  /** The parked canonical host the middleware set. */
  domain: string;
  contentLength: string | null;
  body: string;
  origin: string | null;
  /** `CloudFront-Viewer-Address`, as CloudFront wrote it (`ip:port`). */
  viewerAddress: string | null;
}

export interface ParkedSignupDeps {
  /** Which of the two settings (the limiter table, the queue) this server does not have. */
  missing: () => { limiter: boolean; queue: boolean };
  /** One atomic ADD on the limiter: the new count for `bucketKey`, its TTL written once. Throws on failure. */
  count: (bucketKey: string, ttlEpochSec: number) => Promise<number>;
  /** One message on the queue. Throws on failure. */
  enqueue: (messageBody: string) => Promise<void>;
  now: () => number;
  /** A one-line event with fields that never hold a visitor's input. */
  log: (event: string, fields: Record<string, string | number>) => void;
}

export interface ParkedSignupAnswer {
  status: number;
  body: { ok: true } | { ok: false; error: SubscribeErrorCode };
  headers: Record<string, string>;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** RFC 5321 caps a path at 256 octets including the angle brackets. */
const MAX_EMAIL_LENGTH = 254;

/** The address to store, lower-cased, or null when it is not usable (vivreal-parking `email.ts`). */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const email = raw.trim().toLowerCase();
  if (email.length === 0 || email.length > MAX_EMAIL_LENGTH) return null;
  return EMAIL.test(email) ? email : null;
}

/** `CloudFront-Viewer-Address` without its port (`203.0.113.4:52013`, `2001:db8::1:443`), or null. */
export function viewerIp(raw: string | null): string | null {
  const value = raw?.trim();
  if (!value) return null;
  const lastColon = value.lastIndexOf(':');
  const ip = (lastColon > value.lastIndexOf(']') ? value.slice(0, lastColon) : value).replace(/^\[|\]$/g, '').trim();
  return ip.length > 0 ? ip : null;
}

export function currentWindowStart(nowMs: number, windowSec: number): number {
  return Math.floor(nowMs / 1000 / windowSec) * windowSec;
}

export function ipBucketKey(ip: string, windowStart: number): string {
  return `rl#parking:ip#${ip}#${windowStart}`;
}

export function domainBucketKey(domain: string, windowStart: number): string {
  return `rl#parking:domain#${domain}#${windowStart}`;
}

/** The held address both of its names count against: `www.` dropped, unless that would leave no domain. */
export function heldAddress(host: string): string {
  const bare = host.replace(/^www\./, '');
  return bare.includes('.') ? bare : host;
}

const accepted = (): ParkedSignupAnswer => ({ status: 202, body: { ok: true }, headers: { 'cache-control': 'no-store' } });

function refused(status: number, error: SubscribeErrorCode, headers: Record<string, string> = {}): ParkedSignupAnswer {
  return { status, body: { ok: false, error }, headers: { 'cache-control': 'no-store', ...headers } };
}

function originHost(origin: string): string | null {
  try {
    return normalizeHost(new URL(origin).host);
  } catch {
    // Not a URL: it names no host, so it is not this host.
    return null;
  }
}

function errorName(err: unknown): string {
  return err instanceof Error ? err.name : typeof err;
}

export async function handleParkedSignup(req: ParkedSignupRequest, deps: ParkedSignupDeps): Promise<ParkedSignupAnswer> {
  const declaredLength = Number(req.contentLength ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_LENGTH) return refused(413, 'unavailable');
  if (req.body.length > MAX_BODY_LENGTH) return refused(413, 'unavailable');

  let payload: unknown;
  try {
    payload = JSON.parse(req.body);
  } catch {
    // Not our form. Nothing to log: this is what a scanner looks like.
    return refused(400, 'invalid_email');
  }
  if (typeof payload !== 'object' || payload === null) return refused(400, 'invalid_email');
  const body = payload as Record<string, unknown>; // checked to be a non-null object above

  // 1. Honeypot. A caught bot gets the same answer a person gets. Nothing is counted or enqueued.
  const honeypot = body[HONEYPOT_FIELD];
  if (typeof honeypot === 'string' && honeypot.trim().length > 0) return accepted();

  // 2. The domain: the parked entry's canonical host, set by the middleware, never the body.
  const domain = normalizeHost(req.domain);
  if (!domain) {
    deps.log('subscribe.no_host', { detail: 'the parked host marker is not a host' });
    return refused(503, 'unavailable');
  }

  // The form is same-origin, so a browser that sends an Origin must send this one.
  if (req.origin && originHost(req.origin) !== domain) {
    deps.log('subscribe.cross_origin', { domain });
    return refused(403, 'unavailable');
  }

  const email = normalizeEmail(body.email);
  if (!email) return refused(400, 'invalid_email');

  const ip = viewerIp(req.viewerAddress);
  if (!ip) {
    // Fail CLOSED: no viewer address means the cap has no key.
    deps.log('subscribe.no_client_ip', { domain });
    return refused(503, 'unavailable');
  }

  // 3. The caps: per visitor, then per domain, each one atomic ADD on the limiter. Both fail
  // CLOSED on a missing table and on an error.
  const missing = deps.missing();
  if (missing.limiter) {
    deps.log('limiter.unconfigured', { domain, detail: 'no limiter table is set, refusing the request' });
    return refused(503, 'unavailable');
  }
  const nowMs = deps.now();
  const caps = [
    { scope: 'ip', key: ipBucketKey, value: ip, limit: IP_LIMIT, windowSec: IP_WINDOW_SEC },
    { scope: 'domain', key: domainBucketKey, value: heldAddress(domain), limit: DOMAIN_LIMIT, windowSec: DOMAIN_WINDOW_SEC },
  ] as const;
  for (const cap of caps) {
    const windowStart = currentWindowStart(nowMs, cap.windowSec);
    const retryAfterSec = Math.max(1, Math.ceil(windowStart + cap.windowSec - nowMs / 1000));
    let count: number;
    try {
      // Window end plus a two-minute buffer for DynamoDB's deletion lag.
      count = await deps.count(cap.key(cap.value, windowStart), windowStart + cap.windowSec + 120);
    } catch (err) {
      deps.log('limiter.storage_error', { domain, scope: cap.scope, detail: errorName(err) });
      return refused(503, 'unavailable');
    }
    if (count > cap.limit) return refused(429, 'rate_limited', { 'retry-after': String(retryAfterSec) });
  }

  // 4. Two fields on the queue, built from two named locals, never a spread of the parsed body.
  if (missing.queue) {
    deps.log('subscribe.unconfigured', { domain, detail: 'no parked signup queue is set' });
    return refused(503, 'unavailable');
  }
  try {
    await deps.enqueue(JSON.stringify({ domain, email }));
  } catch (err) {
    deps.log('subscribe.enqueue_failed', { domain, detail: errorName(err) });
    return refused(503, 'unavailable');
  }
  return accepted();
}
