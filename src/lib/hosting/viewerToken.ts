/**
 * The visitor token (release E, R-F416; plan 7.4.2 "Visitor token"; TPL-F416-1, TPL-F416-5). On one
 * shared server every visitor reaches the Client API from the same egress address, so a per-visitor
 * limiter there would bucket the whole fleet as one visitor. The server vouches for the real visitor
 * instead: `x-vivreal-viewer: v1.<base64url(payload)>.<hex sig>`, payload
 * `<groupID>:<expiresMs>:<address>`, sig HMAC-SHA256 under the group's DERIVED internal-meter key (as
 * UTF-8) over `vivreal-viewer/v1|<payload>`, minted per request with expiry now plus 60 s. The Client
 * API verifies it (`verifyViewer.js`); both repos hold one test vector, byte-equal
 * (./__fixtures__/viewer-token-vector.json, pinned by its sha256 in viewerToken.test.ts).
 *
 * The address comes from `CloudFront-Viewer-Address` only (plan 7.4.2 "Visitor address source"), on a
 * request the gate admitted with the edge secret; never from `x-forwarded-for` or `x-real-ip`, which a
 * visitor can write. IPv4 dotted; IPv6 lower case, no brackets, no port.
 */
import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';

export const VIEWER_HEADER = 'x-vivreal-viewer';
export const VIEWER_ADDRESS_HEADER = 'cloudfront-viewer-address';
export const VIEWER_TOKEN_TTL_MS = 60_000;
const SIGNING_PREFIX = 'vivreal-viewer/v1|';
const DERIVED_KEY = /^[0-9a-f]{64}$/;
const GROUP_ID = /^[0-9a-f]{24}$/i;

export interface ViewerMeter {
  /** The group's derived internal-meter key, 64 lowercase hex. Server-only. */
  key: string;
  groupID: string;
}

/** The visitor's address from `CloudFront-Viewer-Address` (`ip:port`, IPv6 bracketed or not), or null. */
export function viewerAddress(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const value = raw.trim();
  let host: string;
  if (value.startsWith('[')) {
    const close = value.indexOf(']');
    if (close < 0) return null;
    host = value.slice(1, close);
  } else {
    const lastColon = value.lastIndexOf(':');
    host = lastColon > 0 ? value.slice(0, lastColon) : value;
  }
  if (host.includes('%')) return null;
  const kind = isIP(host);
  if (kind === 4) return host;
  if (kind === 6) return host.toLowerCase();
  return null;
}

function base64url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

/** The token for `meter` and `address`, expiring at `expiresMs`. */
export function mintViewerToken(meter: ViewerMeter, address: string, expiresMs: number): string {
  const payload = `${meter.groupID}:${expiresMs}:${address}`;
  const signature = createHmac('sha256', Buffer.from(meter.key, 'utf8')).update(`${SIGNING_PREFIX}${payload}`, 'utf8').digest('hex');
  return `v1.${base64url(payload)}.${signature}`;
}

/**
 * The headers a visitor-keyed upstream call carries: the token and `x-forwarded-for` with the same
 * address, or nothing when there is no admitted address or no key (the Client API then uses its own
 * fallback). Never throws.
 */
export function viewerHeaders(
  requestHeaders: { get(name: string): string | null },
  meter: ViewerMeter | null,
  nowMs: number,
): Record<string, string> {
  const address = viewerAddress(requestHeaders.get(VIEWER_ADDRESS_HEADER));
  if (!address) return {};
  const out: Record<string, string> = { 'x-forwarded-for': address };
  if (meter && DERIVED_KEY.test(meter.key) && GROUP_ID.test(meter.groupID)) {
    out[VIEWER_HEADER] = mintViewerToken(meter, address, nowMs + VIEWER_TOKEN_TTL_MS);
  }
  return out;
}
