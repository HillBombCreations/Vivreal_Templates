// Release E R-F416 (TPL-F416-1, TPL-F416-5; R-F416 5 rows T1, T2, T4): the visitor token and its shared vector.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mintViewerToken, viewerAddress, viewerHeaders, VIEWER_TOKEN_TTL_MS } from './viewerToken.ts';

const VECTOR_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'viewer-token-vector.json');
/** sha256 of VR_Client_API's test/fixtures/viewer-token-vector.json as built (release E R1, 24c126d). */
const CLIENT_VECTOR_SHA256 = '784ae441c9eb49860aec5b076cf88c0671a2956ddd143db6baade8ea1b2abce9';
const vector = JSON.parse(readFileSync(VECTOR_FILE, 'utf8')) as {
  groupID: string;
  derivedKey: string;
  address: string;
  expiresMs: number;
  nowMs: number;
  token: string;
};
const headersOf = (map: Record<string, string>) => ({ get: (name: string) => map[name.toLowerCase()] ?? null });

test('T4 ALLOW: the vector is byte-equal to the Client API one (its sha256)', () => {
  assert.equal(createHash('sha256').update(readFileSync(VECTOR_FILE)).digest('hex'), CLIENT_VECTOR_SHA256);
});

test('T4 REFUSE: a changed byte fails the parity pin', () => {
  const bytes = Buffer.from(readFileSync(VECTOR_FILE));
  bytes[bytes.length - 3] ^= 1;
  assert.notEqual(createHash('sha256').update(bytes).digest('hex'), CLIENT_VECTOR_SHA256);
});

test('T1 ALLOW: an admitted request from [2001:db8::7]:443 sends the token the shared vector holds', () => {
  const meter = { key: vector.derivedKey, groupID: vector.groupID };
  assert.equal(mintViewerToken(meter, vector.address, vector.expiresMs), vector.token);
  const out = viewerHeaders(headersOf({ 'cloudfront-viewer-address': '[2001:db8::7]:443' }), meter, vector.nowMs);
  assert.deepEqual(out, { 'x-forwarded-for': '2001:db8::7', 'x-vivreal-viewer': vector.token });
  assert.equal(vector.expiresMs - vector.nowMs, VIEWER_TOKEN_TTL_MS);
});

test('T2: with the viewer address present both headers go; absent, neither; a visitor-written x-forwarded-for is never read', () => {
  const meter = { key: vector.derivedKey, groupID: vector.groupID };
  assert.deepEqual(viewerHeaders(headersOf({}), meter, vector.nowMs), {});
  assert.deepEqual(viewerHeaders(headersOf({ 'x-forwarded-for': '203.0.113.9', 'x-real-ip': '203.0.113.9' }), meter, vector.nowMs), {});
  const v4 = viewerHeaders(headersOf({ 'cloudfront-viewer-address': '198.51.100.10:46532' }), meter, vector.nowMs);
  assert.equal(v4['x-forwarded-for'], '198.51.100.10');
  assert.ok(v4['x-vivreal-viewer']?.startsWith('v1.'));
  // No key for the site: the address goes, the token does not.
  assert.deepEqual(viewerHeaders(headersOf({ 'cloudfront-viewer-address': '198.51.100.10:1' }), null, vector.nowMs), { 'x-forwarded-for': '198.51.100.10' });
});

test('the address forms: IPv4 dotted, IPv6 lower case with no brackets or port; anything else none', () => {
  assert.equal(viewerAddress('198.51.100.10:46532'), '198.51.100.10');
  assert.equal(viewerAddress('[2001:DB8::7]:443'), '2001:db8::7');
  assert.equal(viewerAddress('2001:db8::7:443'), '2001:db8::7');
  for (const bad of [null, '', 'not-an-ip:1', '[fe80::1%eth0]:1', '[2001:db8::7']) assert.equal(viewerAddress(bad), null, String(bad));
});

test('T1 REFUSE (TPL-F416-2): an incoming x-vivreal-viewer from the viewer is deleted before any route sees it', () => {
  const mw = readFileSync(path.join(path.dirname(VECTOR_FILE), '..', '..', '..', 'middleware.ts'), 'utf8');
  const forwarded = mw.slice(mw.indexOf('function forwardedHeaders'), mw.indexOf('export async function middleware'));
  assert.match(forwarded, /headers\.delete\(VIEWER_HEADER\)/);
  assert.match(mw, /import \{ VIEWER_HEADER \} from '@\/lib\/hosting\/viewerToken'/);
});

test('TPL-F416-1: every visitor-keyed proxy route sends the helper headers, and none reads x-forwarded-for or x-real-ip', () => {
  const src = path.join(path.dirname(VECTOR_FILE), '..', '..', '..');
  const routes = [
    'app/api/contact/route.ts',
    'app/api/checkout/route.ts',
    'app/api/checkout/confirm/route.ts',
    'app/api/validate-coupon/route.ts',
    'app/api/cart-quote/route.ts',
    'app/api/delivery-quote/route.ts',
    'app/mcp/route.ts',
    'app/api/booking/request/route.ts',
    'app/api/booking/slots/route.ts',
    'app/api/booking/create/route.ts',
    'app/api/booking/lookup/route.ts',
    'app/api/booking/cancel/route.ts',
  ];
  for (const rel of routes) {
    const code = readFileSync(path.join(src, rel), 'utf8');
    assert.match(code, /siteUpstreamHeaders\(request\)/, rel);
    assert.doesNotMatch(code, /headers\.get\(['"]x-(forwarded-for|real-ip)['"]\)/, rel);
  }
  // Sign-ups and reviews post through clientFetch, which adds the visitor token on a write.
  const client = readFileSync(path.join(src, 'lib/api/client.ts'), 'utf8');
  assert.match(client, /method === 'GET' \|\| method === 'HEAD' \? \{\} : await requestViewerHeaders\(\)/);
});
