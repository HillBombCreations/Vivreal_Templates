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
import { __resetEdgeSiteMapCacheForTests, getEdgeSiteMap, type EdgeSite } from './edgeSiteMap.ts';
import { meterConfigFor } from './api/internalTokenCore.ts';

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

/**
 * One refresh of `site`'s map (release E: the edge map is per site, its keys the site's own, from the
 * site context; a key the resolver hands out arrives as `meterConfigFor` builds it).
 */
async function refreshWith(keys: { internalMeterKey: string | null; groupID: string }): Promise<Seen> {
  const site: EdgeSite = { siteId: 'test-site-id', apiKey: 'test-api-key', meter: meterConfigFor(keys) };
  __resetEdgeSiteMapCacheForTests();
  const originalFetch = globalThis.fetch;
  let seen: Seen | null = null;
  // Cast: a test double for the ambient fetch, reading the request it is handed.
  (globalThis as { fetch: unknown }).fetch = async (url: string, init?: { headers?: Record<string, string> }) => {
    seen = { url: String(url), headers: { ...(init?.headers ?? {}) } };
    return new Response(JSON.stringify({ success: true, data: { pages: [{ slug: 'shop' }], siteDetails: { values: {} } }, error: null }), { status: 200 });
  };
  try {
    await getEdgeSiteMap(site);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.ok(seen, 'the refresh made its read');
  return seen;
}


test('P3-F1 ALLOW: with the meter key set, the refresh carries a token the Client verifies as an internal render read', async () => {
  const seen = await refreshWith({ internalMeterKey: VECTOR.derivedKey, groupID: VECTOR.groupID });
  assert.match(seen.url, /\/tenant\/siteDetails\?siteId=test-site-id$/);
  assert.equal(seen.headers.Authorization, 'test-api-key');
  assert.deepEqual(verifyInternalCaller(seen.headers['x-vivreal-internal'], VECTOR.groupID, true), { internal: true, class: 'render' });
});

test('P3-F1 REFUSE: no key set, no header (metered as today); a token for another group is refused', async () => {
  const plain = await refreshWith({ internalMeterKey: null, groupID: VECTOR.groupID });
  assert.equal('x-vivreal-internal' in plain.headers, false);
  assert.equal(plain.headers.Authorization, 'test-api-key');
  const seen = await refreshWith({ internalMeterKey: VECTOR.derivedKey, groupID: VECTOR.groupID });
  assert.equal(verifyInternalCaller(seen.headers['x-vivreal-internal'], '507f1f77bcf86cd799439099', true).internal, false, 'another group');
  assert.equal(verifyInternalCaller(seen.headers['x-vivreal-internal'], VECTOR.groupID, true, 'another-master').internal, false, 'control: the verifier can refuse');
});
