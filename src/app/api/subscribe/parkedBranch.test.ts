import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// Release E PARK-TPL-3 (R-PARK 3.4): the REAL POST() of /api/subscribe. Only a request the
// middleware marked as a parked host's reaches the parked branch; a site host's keeps the site's
// own subscribe and never reaches the parked limiter or queue. The limiter and the queue are faked
// at their one seam (`parkedSignupWiring.deps`); the branch's decisions are the real ones
// (`signupCore.test.ts` covers each). Same loader as ./route.test.ts.
register(new URL('./testSupport/routeLoader.mjs', import.meta.url).href);

const { POST } = await import('./route.tsx');
const { parkedSignupWiring } = await import('../../../lib/parked/signup.ts');
const { PARKED_HOST_HEADER } = await import('../../../lib/hosting/gate.ts');

const PARK = 'park.example.test';

function post(headers: Record<string, string>, body: unknown): Request {
  return new Request('http://origin.example.test/api/subscribe', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

function fakeWiring() {
  const messages: string[] = [];
  const counted: string[] = [];
  return {
    messages,
    counted,
    deps: () => ({
      missing: () => ({ limiter: false, queue: false }),
      count: async (key: string) => {
        counted.push(key);
        return 1;
      },
      enqueue: async (body: string) => {
        messages.push(body);
      },
      now: Date.now,
      log: () => {},
    }),
  };
}

test('ALLOW: the parked marker sends the post to the parked branch: 202 no-store, one message {domain, email} for that host', async (t) => {
  const wiring = fakeWiring();
  t.mock.method(parkedSignupWiring, 'deps', wiring.deps);
  const res = (await POST(
    post({ [PARKED_HOST_HEADER]: PARK, 'cloudfront-viewer-address': '203.0.113.9:4000', origin: `https://${PARK}` }, { email: 'reader@example.test' }),
  )) as Response;
  assert.equal(res.status, 202);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), { ok: true });
  assert.deepEqual(wiring.messages.map((m) => JSON.parse(m)), [{ domain: PARK, email: 'reader@example.test' }]);
  assert.equal(wiring.counted.length, 2, 'the visitor cap, then the domain cap');
});

test("REFUSE: with no marker (a site host's post) the site's own subscribe answers and the parked branch is never reached", async (t) => {
  const wiring = fakeWiring();
  const deps = t.mock.method(parkedSignupWiring, 'deps', wiring.deps);
  const res = (await POST(post({ 'cloudfront-viewer-address': '203.0.113.9:4000' }, { email: 'not an email' }))) as unknown as {
    status: number;
    body: unknown;
  };
  assert.equal(res.status, 400);
  assert.deepEqual(res.body, { success: false, message: 'Invalid email.' }, "the site's own validation answered");
  assert.equal(deps.mock.callCount(), 0);
  assert.equal(wiring.counted.length + wiring.messages.length, 0);
});
