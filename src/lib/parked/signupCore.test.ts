import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DOMAIN_LIMIT,
  DOMAIN_WINDOW_SEC,
  IP_LIMIT,
  IP_WINDOW_SEC,
  MAX_BODY_LENGTH,
  currentWindowStart,
  domainBucketKey,
  handleParkedSignup,
  ipBucketKey,
  normalizeEmail,
  viewerIp,
  type ParkedSignupDeps,
  type ParkedSignupRequest,
} from './signupCore.ts';

// Release E PARK-TPL-3: the parked branch of POST /api/subscribe (R-PARK 3.4), each ALLOW beside its
// REFUSE on the same mechanism. Ported cases from vivreal-parking 53ca803e tests/subscribe.test.ts
// and tests/rateLimit.test.ts (both caps).

const HOST = 'park.example.test';
const NOW = Date.parse('2026-12-07T18:20:00.000Z');

function harness(
  opts: {
    missingLimiter?: boolean;
    missingQueue?: boolean;
    countFails?: 'ip' | 'domain';
    enqueueFails?: boolean;
    startCount?: number;
    startDomainCount?: number;
  } = {},
) {
  const counted: Array<{ key: string; ttl: number }> = [];
  const messages: string[] = [];
  const logs: string[] = [];
  const counts = new Map<string, number>();
  const deps: ParkedSignupDeps = {
    missing: () => ({ limiter: opts.missingLimiter === true, queue: opts.missingQueue === true }),
    count: async (key, ttl) => {
      const scope = key.startsWith('rl#parking:ip#') ? 'ip' : 'domain';
      if (opts.countFails === scope) throw new Error('limiter refused the write');
      counted.push({ key, ttl });
      const start = (scope === 'ip' ? opts.startCount : opts.startDomainCount) ?? 0;
      const next = (counts.get(key) ?? start) + 1;
      counts.set(key, next);
      return next;
    },
    enqueue: async (body) => {
      if (opts.enqueueFails) throw new Error('queue refused the message');
      messages.push(body);
    },
    now: () => NOW,
    log: (event, fields) => logs.push(JSON.stringify({ event, ...fields })),
  };
  return { deps, counted, messages, logs };
}

const req = (over: Partial<ParkedSignupRequest> = {}): ParkedSignupRequest => ({
  domain: HOST,
  contentLength: null,
  body: JSON.stringify({ email: 'Visitor@Example.TEST' }),
  origin: `https://${HOST}`,
  viewerAddress: '203.0.113.4:52013',
  ...over,
});

test('ALLOW: one message, exactly {domain, email}, the domain the parked host, the email lower-cased; the visitor then the domain counted', async () => {
  const h = harness();
  const answer = await handleParkedSignup(req({ body: JSON.stringify({ email: 'Visitor@Example.TEST', domain: 'evil.example.test', groupID: 'x' }) }), h.deps);
  assert.equal(answer.status, 202);
  assert.deepEqual(answer.body, { ok: true });
  assert.equal(answer.headers['cache-control'], 'no-store');
  assert.equal(h.messages.length, 1);
  const message = JSON.parse(h.messages[0]) as Record<string, unknown>;
  assert.deepEqual(Object.keys(message).sort(), ['domain', 'email']);
  assert.equal(message.domain, HOST, 'never the body');
  assert.equal(message.email, 'visitor@example.test');
  const ipStart = currentWindowStart(NOW, IP_WINDOW_SEC);
  const domainStart = currentWindowStart(NOW, DOMAIN_WINDOW_SEC);
  assert.deepEqual(h.counted, [
    { key: ipBucketKey('203.0.113.4', ipStart), ttl: ipStart + IP_WINDOW_SEC + 120 },
    { key: domainBucketKey(HOST, domainStart), ttl: domainStart + DOMAIN_WINDOW_SEC + 120 },
  ]);
});

test("REFUSE: the honeypot gets the same 202 with nothing counted or enqueued", async () => {
  const h = harness();
  const answer = await handleParkedSignup(req({ body: JSON.stringify({ email: 'a@example.test', company_website: 'https://bot.example.test' }) }), h.deps);
  assert.equal(answer.status, 202);
  assert.deepEqual(answer.body, { ok: true });
  assert.equal(h.counted.length, 0);
  assert.equal(h.messages.length, 0);
});

test('REFUSE: the 4 KB cap, by the declared length and by the body; ALLOW: at the cap', async () => {
  const h = harness();
  assert.equal((await handleParkedSignup(req({ contentLength: String(MAX_BODY_LENGTH + 1) }), h.deps)).status, 413);
  const padded = JSON.stringify({ email: 'a@example.test', pad: 'x'.repeat(MAX_BODY_LENGTH) });
  assert.equal((await handleParkedSignup(req({ body: padded }), h.deps)).status, 413);
  const atCap = JSON.stringify({ email: 'a@example.test', pad: '' }).padEnd(MAX_BODY_LENGTH, ' ');
  assert.equal((await handleParkedSignup(req({ body: atCap, contentLength: String(MAX_BODY_LENGTH) }), h.deps)).status, 202);
  assert.equal(h.messages.length, 1);
});

test('REFUSE: not JSON, not an object, or not an email answers 400 invalid_email with nothing counted', async () => {
  const h = harness();
  for (const body of ['email=a@example.test', 'null', '"x"', JSON.stringify({ email: 'not an email' }), JSON.stringify({})]) {
    const answer = await handleParkedSignup(req({ body }), h.deps);
    assert.equal(answer.status, 400, body);
    assert.deepEqual(answer.body, { ok: false, error: 'invalid_email' });
  }
  assert.equal(h.counted.length, 0);
});

test("REFUSE: another site's Origin answers 403; ALLOW: no Origin (a non-browser client) goes on to the cap", async () => {
  const h = harness();
  assert.equal((await handleParkedSignup(req({ origin: 'https://evil.example.test' }), h.deps)).status, 403);
  assert.equal((await handleParkedSignup(req({ origin: 'not a url' }), h.deps)).status, 403);
  assert.equal(h.counted.length, 0);
  assert.equal((await handleParkedSignup(req({ origin: null }), h.deps)).status, 202);
});

test('REFUSE: no CloudFront-Viewer-Address answers 503 (fail closed), nothing counted; a malformed parked marker 503 too', async () => {
  const h = harness();
  for (const viewerAddress of [null, '', '   ']) {
    assert.equal((await handleParkedSignup(req({ viewerAddress }), h.deps)).status, 503);
  }
  assert.equal((await handleParkedSignup(req({ domain: 'not a host' }), h.deps)).status, 503);
  assert.equal(h.counted.length, 0);
  assert.equal(h.messages.length, 0);
});

test('the cap fails CLOSED both ways: no table 503, a storage error 503, nothing enqueued; over the cap 429 with Retry-After', async () => {
  const noTable = harness({ missingLimiter: true });
  assert.equal((await handleParkedSignup(req(), noTable.deps)).status, 503);
  assert.equal(noTable.messages.length, 0);
  for (const scope of ['ip', 'domain'] as const) {
    const broken = harness({ countFails: scope });
    assert.equal((await handleParkedSignup(req(), broken.deps)).status, 503, scope);
    assert.equal(broken.messages.length, 0);
    assert.doesNotMatch(broken.logs.join('\n'), /refused the write/, 'the log names the class only');
  }
  const over = harness({ startCount: IP_LIMIT });
  const answer = await handleParkedSignup(req(), over.deps);
  assert.equal(answer.status, 429);
  assert.deepEqual(answer.body, { ok: false, error: 'rate_limited' });
  assert.ok(Number(answer.headers['retry-after']) >= 1);
  assert.equal(over.messages.length, 0);
  const atLimit = harness({ startCount: IP_LIMIT - 1 });
  assert.equal((await handleParkedSignup(req(), atLimit.deps)).status, 202, 'the fifth an hour is still taken');
});

test('the per-domain cap: over 60 an hour across visitors answers 429 with nothing enqueued; ALLOW: the 60th is taken', async () => {
  const over = harness({ startDomainCount: DOMAIN_LIMIT });
  const answer = await handleParkedSignup(req(), over.deps);
  assert.equal(answer.status, 429);
  assert.deepEqual(answer.body, { ok: false, error: 'rate_limited' });
  assert.equal(over.messages.length, 0);
  const atLimit = harness({ startDomainCount: DOMAIN_LIMIT - 1 });
  assert.equal((await handleParkedSignup(req(), atLimit.deps)).status, 202);
});

/** One visitor each, so the per-visitor cap never answers first. */
const visitor = (n: number) => ({ viewerAddress: `198.51.${Math.floor(n / 250)}.${(n % 250) + 1}:52013` });

test('REFUSE: a held address has one hourly cap, so the bare name and its www name together never pass it', async () => {
  const h = harness();
  const statuses: number[] = [];
  for (let n = 0; n < DOMAIN_LIMIT + 2; n += 1) {
    const domain = n % 2 === 0 ? HOST : `www.${HOST}`;
    statuses.push((await handleParkedSignup(req({ domain, origin: `https://${domain}`, ...visitor(n) }), h.deps)).status);
  }
  assert.deepEqual(statuses.slice(0, DOMAIN_LIMIT), Array(DOMAIN_LIMIT).fill(202), 'ALLOW: the cap itself, over both names');
  assert.deepEqual(statuses.slice(DOMAIN_LIMIT), [429, 429], 'the next one is refused on either name');
  assert.equal(h.messages.length, DOMAIN_LIMIT);
  const domainKeys = new Set(h.counted.map((c) => c.key).filter((key) => key.startsWith('rl#parking:domain#')));
  assert.deepEqual([...domainKeys], [domainBucketKey(HOST, currentWindowStart(NOW, DOMAIN_WINDOW_SEC))], 'one counter, the bare name');
});

test('ALLOW: another held address keeps its own cap, any other subdomain included, and a name that only starts with www', async () => {
  const h = harness();
  for (let n = 0; n < DOMAIN_LIMIT; n += 1) await handleParkedSignup(req(visitor(n)), h.deps);
  assert.equal((await handleParkedSignup(req(visitor(DOMAIN_LIMIT)), h.deps)).status, 429, 'the first address is full');
  const others = ['other.example.test', `shop.${HOST}`, `www2.${HOST}`, `www${HOST}`, 'www.test'];
  for (const [i, domain] of others.entries()) {
    const answer = await handleParkedSignup(req({ domain, origin: `https://${domain}`, ...visitor(100 + i) }), h.deps);
    assert.equal(answer.status, 202, domain);
    assert.equal(h.counted.at(-1)?.key, domainBucketKey(domain, currentWindowStart(NOW, DOMAIN_WINDOW_SEC)), domain);
  }
});

test('the message and the Origin check keep the name the visitor is on; only the counter drops www', async () => {
  const h = harness();
  const www = `www.${HOST}`;
  assert.equal((await handleParkedSignup(req({ domain: www, origin: `https://${www}` }), h.deps)).status, 202);
  assert.equal((JSON.parse(h.messages[0]) as { domain: string }).domain, www);
  assert.equal((await handleParkedSignup(req({ domain: www, origin: `https://${HOST}` }), h.deps)).status, 403);
});

test('no queue set or a failed send answers 503; no log line carries the address', async () => {
  const noQueue = harness({ missingQueue: true });
  assert.equal((await handleParkedSignup(req(), noQueue.deps)).status, 503);
  const failing = harness({ enqueueFails: true });
  assert.equal((await handleParkedSignup(req(), failing.deps)).status, 503);
  for (const logs of [noQueue.logs, failing.logs]) assert.doesNotMatch(logs.join('\n'), /visitor@example\.test/i);
});

test('viewerIp and normalizeEmail', () => {
  assert.equal(viewerIp('203.0.113.4:52013'), '203.0.113.4');
  assert.equal(viewerIp('2001:db8:85a3::8a2e:370:7334:46532'), '2001:db8:85a3::8a2e:370:7334');
  assert.equal(viewerIp('[2001:db8::1]:443'), '2001:db8::1');
  assert.equal(viewerIp(null), null);
  assert.equal(normalizeEmail(' A@Example.TEST '), 'a@example.test');
  assert.equal(normalizeEmail(`${'a'.repeat(250)}@example.test`), null);
  assert.equal(normalizeEmail(42), null);
});
