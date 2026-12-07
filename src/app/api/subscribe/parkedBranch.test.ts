import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// R-SPIKE-SERVER T9 (R-PARK 3.7 row 9; design 3.2, B3): the REAL POST() of /api/subscribe. Only a
// request the middleware marked as a parked host's reaches the parked queue; a site host's keeps
// the site's own subscribe and never enqueues a parked message (proved by unit test only, B3, since
// the real leg would write a real subscriber row). Same loader as ./route.test.ts.
register(new URL('./testSupport/routeLoader.mjs', import.meta.url).href);
process.env.VIVREAL_SPIKE_FIXTURES = '1';
delete process.env.AWS_LAMBDA_FUNCTION_NAME;

const { POST } = await import('./route.tsx');
const { fixtureParkedMessages } = await import('../../../lib/parked/signup.ts');
const { PARKED_HOST_HEADER } = await import('../../../lib/spike/gate.ts');

const PARK = 'spike-park.example.test';

function post(headers: Record<string, string>, body: unknown): Request {
  return new Request('http://origin.example.test/api/subscribe', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

test('ALLOW: the parked marker sends the post to the parked branch: 202, one message {domain, email} for that host', async () => {
  const before = fixtureParkedMessages().length;
  const res = (await POST(post({ [PARKED_HOST_HEADER]: PARK, 'cloudfront-viewer-address': '203.0.113.9:4000', origin: `https://${PARK}` }, { email: 'reader@example.test' }))) as Response;
  assert.equal(res.status, 202);
  assert.deepEqual(await res.json(), { ok: true });
  const after = fixtureParkedMessages();
  assert.equal(after.length, before + 1);
  assert.deepEqual(JSON.parse(after[after.length - 1]), { domain: PARK, email: 'reader@example.test' });
});

test("REFUSE: with no marker (a site host's post) the site's own subscribe runs and no parked message is enqueued", async () => {
  delete process.env.VIVREAL_SPIKE_FIXTURES;
  const upstream: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    upstream.push(String(input instanceof Request ? input.url : input));
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch; // the far upstream only
  const before = fixtureParkedMessages().length;
  const res = (await POST(post({ 'cloudfront-viewer-address': '203.0.113.9:4000' }, { email: 'reader@example.test', collectionId: 'c'.repeat(24) }))) as unknown as { status: number; body: unknown };
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { success: true });
  assert.equal(upstream.length, 1, "the site's own subscriber write went to the Client");
  assert.equal(fixtureParkedMessages().length, before);
  process.env.VIVREAL_SPIKE_FIXTURES = '1';
});
