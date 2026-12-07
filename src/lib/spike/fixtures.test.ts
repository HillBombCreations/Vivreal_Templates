import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spikeFixtureRefusal, isSpikeFixtureMode, assertSpikeFixtureModeAllowed } from './fixtureMode.ts';
import {
  FIXTURE_CREDENTIALS,
  FIXTURE_HOST_MAP,
  FIXTURE_SITE_A,
  FIXTURE_SITE_B,
  fixtureClientAnswer,
  fixtureClientResponse,
  fixtureHomeTitle,
} from './fixtures.ts';
import { doClientFetch, ApiError } from '../api/clientFetchCore.ts';

// R-SPIKE-SERVER T14: fixture mode. Each ALLOW sits beside its REFUSE on the same mechanism.

const local = { VIVREAL_SPIKE_FIXTURES: '1' };
const onFunction = { VIVREAL_SPIKE_FIXTURES: '1', AWS_LAMBDA_FUNCTION_NAME: 'vivreal-sites-spike-server' };

test('ALLOW: fixture mode on a machine with no function name starts', () => {
  assert.equal(isSpikeFixtureMode(local), true);
  assert.equal(spikeFixtureRefusal(local), null);
  assert.doesNotThrow(() => assertSpikeFixtureModeAllowed(local));
});

test('REFUSE: fixture mode with AWS_LAMBDA_FUNCTION_NAME set refuses, naming why', () => {
  assert.match(spikeFixtureRefusal(onFunction) ?? '', /refuses to start: VIVREAL_SPIKE_FIXTURES=1 with AWS_LAMBDA_FUNCTION_NAME set/);
  assert.throws(() => assertSpikeFixtureModeAllowed(onFunction), /refuses to start/);
});

test('fixture mode is exactly 1: any other value is the real mode, and a function in real mode starts', () => {
  for (const value of ['true', '0', '', undefined]) {
    assert.equal(isSpikeFixtureMode({ VIVREAL_SPIKE_FIXTURES: value }), false);
    assert.equal(spikeFixtureRefusal({ VIVREAL_SPIKE_FIXTURES: value, AWS_LAMBDA_FUNCTION_NAME: 'f' }), null);
  }
});

test('ALLOW: a fixture key reads its own site', () => {
  const key = FIXTURE_CREDENTIALS[FIXTURE_SITE_A].apiKey;
  const answer = fixtureClientAnswer(`/tenant/siteDetails?siteId=${FIXTURE_SITE_A}`, key, local);
  assert.equal(answer.status, 200);
  assert.equal((answer.data as { name: string }).name, 'Fixture Bakery A');
  const version = fixtureClientAnswer(`/tenant/siteVersion?siteId=${FIXTURE_SITE_A}`, key, local);
  assert.deepEqual(version, { status: 200, data: { siteId: FIXTURE_SITE_A, updatedAt: '2026-12-01T10:00:00.000Z' } });
});

test("REFUSE: a fixture key never reads another site's content, and an unknown key reads nothing", () => {
  const keyA = FIXTURE_CREDENTIALS[FIXTURE_SITE_A].apiKey;
  assert.equal(fixtureClientAnswer(`/tenant/siteDetails?siteId=${FIXTURE_SITE_B}`, keyA, local).status, 403);
  assert.equal(fixtureClientAnswer(`/tenant/siteVersion?siteId=${FIXTURE_SITE_B}`, keyA, local).status, 403);
  assert.equal(fixtureClientAnswer(`/tenant/siteDetails?siteId=${FIXTURE_SITE_A}`, 'not-a-fixture-key', local).status, 401);
});

test('the Response form carries the same answer in the envelope, and refuses another site the same way', async () => {
  const key = FIXTURE_CREDENTIALS[FIXTURE_SITE_A].apiKey;
  const ok = fixtureClientResponse(`/tenant/siteDetails?siteId=${FIXTURE_SITE_A}`, key, local);
  assert.equal(ok.status, 200);
  assert.equal(((await ok.json()) as { success: boolean; data: { name: string } }).data.name, 'Fixture Bakery A');
  const refused = fixtureClientResponse(`/tenant/siteDetails?siteId=${FIXTURE_SITE_B}`, key, local);
  assert.equal(refused.status, 403);
  assert.equal(((await refused.json()) as { success: boolean }).success, false);
});

test('REFUSE: a fixture answer on a function throws', () => {
  const key = FIXTURE_CREDENTIALS[FIXTURE_SITE_A].apiKey;
  assert.throws(() => fixtureClientAnswer(`/tenant/siteDetails?siteId=${FIXTURE_SITE_A}`, key, onFunction), /refuses to start/);
});

test('the fixtures hold only made-up hosts and two distinct home pages', () => {
  for (const host of Object.keys(FIXTURE_HOST_MAP.hosts)) assert.match(host, /\.example\.test$/);
  assert.notEqual(fixtureHomeTitle(FIXTURE_SITE_A), fixtureHomeTitle(FIXTURE_SITE_B));
});

test('ALLOW and REFUSE through the real data client: fixture mode answers with no network call', async (t) => {
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    calls.push(String(input));
    throw new Error('network refused by the test');
  }) as typeof fetch; // a stand-in that records and refuses every call
  const saved = process.env.VIVREAL_SPIKE_FIXTURES;
  t.after(() => {
    globalThis.fetch = realFetch;
    if (saved === undefined) delete process.env.VIVREAL_SPIKE_FIXTURES;
    else process.env.VIVREAL_SPIKE_FIXTURES = saved;
  });
  process.env.VIVREAL_SPIKE_FIXTURES = '1';
  const config = { baseUrl: 'http://127.0.0.1:9', apiKey: FIXTURE_CREDENTIALS[FIXTURE_SITE_A].apiKey };
  const site = await doClientFetch<{ name: string }>(config, `/tenant/siteDetails?siteId=${FIXTURE_SITE_A}`, null);
  assert.equal(site.name, 'Fixture Bakery A');
  await assert.rejects(
    doClientFetch(config, `/tenant/siteDetails?siteId=${FIXTURE_SITE_B}`, null),
    (err: unknown) => err instanceof ApiError && err.status === 403,
  );
  assert.deepEqual(calls, [], 'fixture mode made a network call');

  // Control: the same read in real mode goes to the network (and the stand-in refuses it).
  delete process.env.VIVREAL_SPIKE_FIXTURES;
  await assert.rejects(doClientFetch(config, `/tenant/siteDetails?siteId=${FIXTURE_SITE_A}`, null));
  assert.ok(calls.length >= 1, 'real mode made no network call, so the empty count above proves nothing');
});
