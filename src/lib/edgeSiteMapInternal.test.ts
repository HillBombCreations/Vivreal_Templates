/**
 * P3-F1 (release D, plan 3.14; research-signup-drop-and-api-nags.md P3-F1): the
 * middleware's site map refresh sends the `x-vivreal-internal` render token, so
 * our own cache probe stops being metered as the owner's billable API calls.
 *
 * The verifier below is VR_Client_API's `verifyInternalCaller` (Client #146
 * `d86d540`, `src/scripts/verifyInternalCaller.js`), the render-class path
 * copied for this test with the shared vector of `internalTokenCore.test.ts`
 * (Client `test/verifyInternalCaller.test.js`): what the Client accepts, read
 * on the refresh's exact request.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { __resetEdgeSiteMapCacheForTests, getEdgeSiteMap } from './edgeSiteMap.ts';

const VECTOR = Object.freeze({
  master: 'vivreal-internal-meter-test-master-v1',
  groupID: '507f1f77bcf86cd799439011',
  derivedKey: 'cca796487b1197059ec5d67c7d45e6e9a75d93239d8bbe794361f4ff7f2a028f',
});

/** Client's verifier, render path (copied; see the header). */
function verifyInternalCaller(header: unknown, groupID: string, renderRead: boolean, master: string = VECTOR.master): { internal: boolean; class?: string; reason?: string } {
  const refuse = (reason: string) => ({ internal: false, reason });
  if (typeof header !== 'string' || header === '') return refuse('absent');
  if (header.length > 256) return refuse('oversized');
  const parts = header.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return refuse('version');
  const payload = Buffer.from(parts[1], 'base64url').toString('utf8');
  const [tokenGroupID, expiresStr, tokenClass] = payload.split(':');
  if (!groupID || tokenGroupID !== groupID) return refuse('group');
  const expires = Number(expiresStr);
  const now = Date.now();
  if (!(expires > now)) return refuse('expired');
  if (expires > now + 15 * 60 * 1000) return refuse('too_far_ahead');
  if (tokenClass !== 'render') return refuse('class');
  if (renderRead !== true) return refuse('route');
  const derived = crypto.createHmac('sha256', master).update(`vivreal-internal-meter/v1/${groupID}`).digest('hex');
  const expected = Buffer.from(crypto.createHmac('sha256', derived).update(payload).digest('hex'), 'hex');
  const sig = Buffer.from(parts[2], 'hex');
  return sig.length === expected.length && crypto.timingSafeEqual(sig, expected) ? { internal: true, class: 'render' } : refuse('signature');
}

type Seen = { url: string; headers: Record<string, string> };

async function refreshWith(env: Record<string, string | undefined>): Promise<Seen> {
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  let seen: Seen | null = null;
  // Cast: a test double for the ambient fetch, reading the request it is handed.
  (globalThis as { fetch: unknown }).fetch = async (url: string, init?: { headers?: Record<string, string> }) => {
    seen = { url: String(url), headers: { ...(init?.headers ?? {}) } };
    return new Response(JSON.stringify({ success: true, data: { pages: [{ slug: 'shop' }], siteDetails: { values: {} } }, error: null }), { status: 200 });
  };
  try {
    await getEdgeSiteMap();
  } finally {
    globalThis.fetch = originalFetch;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  assert.ok(seen, 'the refresh made its read');
  return seen;
}

const BASE = { API_KEY: 'test-api-key', SITE_ID: 'test-site-id' };

test('P3-F1 ALLOW: with the meter key set, the refresh carries a token the Client verifies as an internal render read', async () => {
  const seen = await refreshWith({ ...BASE, INTERNAL_METER_KEY: VECTOR.derivedKey, INTERNAL_METER_GROUP_ID: VECTOR.groupID });
  assert.match(seen.url, /\/tenant\/siteDetails\?siteId=test-site-id$/);
  assert.equal(seen.headers.Authorization, 'test-api-key');
  assert.deepEqual(verifyInternalCaller(seen.headers['x-vivreal-internal'], VECTOR.groupID, true), { internal: true, class: 'render' });
});

test('P3-F1 REFUSE: no key set, no header (metered as today); a token for another group is refused', async () => {
  const plain = await refreshWith({ ...BASE, INTERNAL_METER_KEY: undefined, INTERNAL_METER_GROUP_ID: undefined });
  assert.equal('x-vivreal-internal' in plain.headers, false);
  assert.equal(plain.headers.Authorization, 'test-api-key');
  const seen = await refreshWith({ ...BASE, INTERNAL_METER_KEY: VECTOR.derivedKey, INTERNAL_METER_GROUP_ID: VECTOR.groupID });
  assert.equal(verifyInternalCaller(seen.headers['x-vivreal-internal'], '507f1f77bcf86cd799439099', true).internal, false, 'another group');
  assert.equal(verifyInternalCaller(seen.headers['x-vivreal-internal'], VECTOR.groupID, true, 'another-master').internal, false, 'control: the verifier can refuse');
});
