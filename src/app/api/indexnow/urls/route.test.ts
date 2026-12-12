// Release E, INDEXNOW-FLEET-SIGN and INDEXNOW-FRONTDOORS-KEEP: the REAL `POST /api/indexnow/urls`
// (only the site data read is a stand-in, see ./testSupport/routeLoader.mjs), in both site modes,
// against EventHandler's contract: on the shared server the fleet signature over
// `host \n /api/indexnow/urls \n timestamp` with the fleet credential, 401 `no-store` otherwise; on the
// two front-door builds the old per-app signature. The signing here is written from the contract with
// node:crypto, not from the route's own module, so a change to either side shows. Every host, key and
// id is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { register } from 'node:module';

register(new URL('./testSupport/routeLoader.mjs', import.meta.url).href);

const { POST } = (await import('./route.ts')) as { POST(request: Request): Promise<Response> }; // the real handler

const CREDENTIAL = 'fleet-credential-invented-for-tests-0001';
const FRONT_DOOR_SECRET = 'f'.repeat(64);
const HOST = 'shop.example.com';
const PATH = '/api/indexnow/urls';
const SITE_ID = 'a1'.repeat(12);
const CREDENTIAL_SLOT = Symbol.for('vivreal.hosting.fleetCredential');
const slots = globalThis as unknown as Record<symbol, Promise<string> | undefined>; // the resolver's own process slot

/** The worker's fleet headers, from the contract. */
function fleetHeaders(timestamp: string, { credential = CREDENTIAL, host = HOST, path = PATH } = {}): Record<string, string> {
  const hex = createHmac('sha256', credential).update(`${host}\n${path}\n${timestamp}`, 'utf8').digest('hex');
  return { 'x-vivreal-fleet-timestamp': timestamp, 'x-vivreal-fleet-signature': `sha256=${hex}` };
}

/** The old per-app signature over a `{ ts }` body (the front-door worker's request). */
function oldSigned(now: number, secret = FRONT_DOOR_SECRET): { body: string; headers: Record<string, string> } {
  const body = JSON.stringify({ ts: now });
  return { body, headers: { 'x-vivreal-signature': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` } };
}

/** A request as the middleware forwards it: the site headers it stamped, then the worker's own. */
function snapshotRequest(headers: Record<string, string>, body = '{}'): Request {
  return new Request(`https://origin.invalid${PATH}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-vivreal-site-id': SITE_ID,
      'x-vivreal-site-version': '1764000000000',
      'x-vivreal-site-host': HOST,
      ...headers,
    },
    body,
  });
}

async function refused(response: Response, reason: string): Promise<void> {
  assert.equal(response.status, 401);
  assert.match(response.headers.get('cache-control') ?? '', /(^|, )no-store$/);
  assert.deepEqual(await response.json(), { error: reason });
}

beforeEach(() => {
  delete process.env.VIVREAL_SITE_MODE;
  process.env.REVALIDATE_WEBHOOK_SECRET = FRONT_DOOR_SECRET;
  slots[CREDENTIAL_SLOT] = Promise.resolve(CREDENTIAL);
});

afterEach(() => {
  delete process.env.VIVREAL_SITE_MODE;
  delete process.env.REVALIDATE_WEBHOOK_SECRET;
  slots[CREDENTIAL_SLOT] = undefined;
});

test('ALLOW (shared): a fleet-signed request on the public path passes and the snapshot answers', async () => {
  const now = Date.now();
  const response = await POST(snapshotRequest(fleetHeaders(String(now - 1000))));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { eligible: false, reason: 'no_key' });
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
});

test('ALLOW (shared): a timestamp just inside five minutes still passes', async () => {
  // The route reads its own clock, so the edge is approached from inside by a second of slack;
  // the exact edge is fleetSignature.test.ts's.
  const response = await POST(snapshotRequest(fleetHeaders(String(Date.now() - 300_000 + 1000))));
  assert.equal(response.status, 200);
});

test('REFUSE (shared): a request signed the old way is refused, even with a front-door secret on the server', async () => {
  const { body, headers } = oldSigned(Date.now());
  // It carries no fleet timestamp, so it fails the first check after the credential.
  await refused(await POST(snapshotRequest(headers, body)), 'bad_timestamp');
});

test('REFUSE (shared): a stale timestamp, either way, is refused', async () => {
  const now = Date.now();
  await refused(await POST(snapshotRequest(fleetHeaders(String(now - 6 * 60 * 1000)))), 'stale');
  await refused(await POST(snapshotRequest(fleetHeaders(String(now + 6 * 60 * 1000)))), 'stale');
});

test('REFUSE (shared): a bad signature is refused (another credential, another host, the internal path, no prefix)', async () => {
  const stamp = String(Date.now());
  await refused(await POST(snapshotRequest(fleetHeaders(stamp, { credential: 'another-fleet-credential-000001' }))), 'bad_signature');
  await refused(await POST(snapshotRequest(fleetHeaders(stamp, { host: 'other.example.com' }))), 'bad_signature');
  await refused(await POST(snapshotRequest(fleetHeaders(stamp, { path: `/_h/${HOST}${PATH}` }))), 'bad_signature');
  const bare = fleetHeaders(stamp);
  bare['x-vivreal-fleet-signature'] = bare['x-vivreal-fleet-signature'].slice('sha256='.length);
  await refused(await POST(snapshotRequest(bare)), 'bad_signature');
});

test('REFUSE (shared): a timestamp that is not all digits is refused', async () => {
  const now = Date.now();
  for (const stamp of [`${now}.0`, `-${now}`, `${now}x`]) {
    await refused(await POST(snapshotRequest(fleetHeaders(stamp))), 'bad_timestamp');
  }
  const none = fleetHeaders(String(now));
  delete none['x-vivreal-fleet-timestamp'];
  await refused(await POST(snapshotRequest(none)), 'bad_timestamp');
});

test('REFUSE (shared): a server that cannot read its fleet credential refuses every request', async () => {
  const unreadable = Promise.reject(new Error('unreadable'));
  unreadable.catch(() => {});
  slots[CREDENTIAL_SLOT] = unreadable;
  await refused(await POST(snapshotRequest(fleetHeaders(String(Date.now())))), 'not_configured');
  slots[CREDENTIAL_SLOT] = Promise.resolve('short-15-chars!');
  await refused(await POST(snapshotRequest(fleetHeaders(String(Date.now()), { credential: 'short-15-chars!' }))), 'not_configured');
});

test('ALLOW (front door): a fixed build keeps the old per-app signature', async () => {
  process.env.VIVREAL_SITE_MODE = 'fixed';
  const { body, headers } = oldSigned(Date.now());
  const response = await POST(snapshotRequest(headers, body));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { eligible: false, reason: 'no_key' });
});

test('REFUSE (front door): a fixed build refuses a fleet-signed request, and an old one with another secret', async () => {
  process.env.VIVREAL_SITE_MODE = 'fixed';
  await refused(await POST(snapshotRequest(fleetHeaders(String(Date.now())))), 'bad_signature');
  const { body, headers } = oldSigned(Date.now(), 'e'.repeat(64));
  await refused(await POST(snapshotRequest(headers, body)), 'bad_signature');
});
