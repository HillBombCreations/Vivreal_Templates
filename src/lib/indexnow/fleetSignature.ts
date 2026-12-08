/**
 * The shared server's IndexNow snapshot auth (release E, INDEXNOW-FLEET-SIGN; EventHandler's
 * "IndexNow contract", the worker half in Vivreal_EventHandler `src/shared/indexnow/snapshot.js`).
 *
 * One server answers every site, so the old per-site signature (`x-vivreal-signature` over the body,
 * with the site's own revalidate secret, ./snapshot.ts `verifySnapshotRequest`) has no secret to
 * check against here. The worker signs with the fleet credential the shared server already holds
 * (TPL-FLEET-CRED, `src/lib/hosting/resolver.ts`):
 *
 *   x-vivreal-fleet-timestamp: decimal epoch milliseconds
 *   x-vivreal-fleet-signature: "sha256=" + lowercase hex HMAC-SHA256(key = the credential, utf-8,
 *                              message = host + "\n" + path + "\n" + timestamp, utf-8)
 *
 * `host` is the public host the viewer sent, as the middleware resolved it from `/_h/<host>`
 * (lowercased, no port, no trailing dot); `path` is the PUBLIC path, never the internal
 * `/_h/<host>/...` one; `timestamp` is the header's value byte for byte. The body is `{}`, unsigned and
 * ignored. Refused (401 `no-store` at the route): a credential missing or under 16 characters, a
 * timestamp that is not all digits or is more than five minutes from this clock, or a signature that
 * does not match (constant-time compare of the decoded hex, equal lengths). Checked in that order,
 * line for line the worker's reference verifier (`routeVerify`), so the worker's tests can re-port
 * this function as it stands.
 *
 * The two front-door builds keep the old signature (INDEXNOW-FRONTDOORS-KEEP); the route picks by the
 * build's site mode. Pure apart from `node:crypto`, so it runs under `node --test`.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { FLEET_CREDENTIAL_MIN_LENGTH } from '../hosting/fleetCredential.ts';
import { SNAPSHOT_MAX_SKEW_MS } from './snapshot.ts';

export const FLEET_TIMESTAMP_HEADER = 'x-vivreal-fleet-timestamp';
export const FLEET_SIGNATURE_HEADER = 'x-vivreal-fleet-signature';
/** The route's public path, the one the signing string names. */
export const SNAPSHOT_PUBLIC_PATH = '/api/indexnow/urls';

const SIGNATURE_PREFIX = 'sha256=';
const DIGITS = /^[0-9]+$/;

export type FleetSnapshotAuth =
  | { ok: true }
  | { ok: false; reason: 'not_configured' | 'no_host' | 'bad_timestamp' | 'stale' | 'bad_signature' };

/** The exact string the worker signs: one line feed between the parts, nothing after. */
export function fleetSigningString(parts: { host: string; path: string; timestamp: string }): string {
  return `${parts.host}\n${parts.path}\n${parts.timestamp}`;
}

/** Verify one snapshot request against the fleet credential. `host` is the site host the middleware resolved, or null. */
export function verifyFleetSnapshotRequest({
  host,
  timestamp,
  signature,
  credential,
  now,
}: {
  host: string | null;
  timestamp: string | null;
  signature: string | null;
  credential: string | null;
  now: number;
}): FleetSnapshotAuth {
  if (!credential || credential.length < FLEET_CREDENTIAL_MIN_LENGTH) return { ok: false, reason: 'not_configured' };
  // Behind the middleware every request carries its host; without one there is nothing to sign over.
  if (!host) return { ok: false, reason: 'no_host' };
  const stamp = timestamp ?? '';
  if (!DIGITS.test(stamp)) return { ok: false, reason: 'bad_timestamp' };
  if (Math.abs(now - Number(stamp)) > SNAPSHOT_MAX_SKEW_MS) return { ok: false, reason: 'stale' };
  const header = signature ?? '';
  const provided = header.startsWith(SIGNATURE_PREFIX) ? header.slice(SIGNATURE_PREFIX.length) : '';
  const expected = createHmac('sha256', credential)
    .update(fleetSigningString({ host, path: SNAPSHOT_PUBLIC_PATH, timestamp: stamp }))
    .digest('hex');
  const left = Buffer.from(provided, 'hex');
  const right = Buffer.from(expected, 'hex');
  if (left.length === 0 || left.length !== right.length || !timingSafeEqual(left, right)) {
    return { ok: false, reason: 'bad_signature' };
  }
  return { ok: true };
}
