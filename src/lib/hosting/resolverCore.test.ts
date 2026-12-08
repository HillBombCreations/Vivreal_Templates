// Release E hosting core (design 6.2): the site resolver. NEW-SITE-DEPLOY-TOKEN's Templates half,
// TPL-PEEK-PARKED, and the cache rules the design sets (60 s per host, 5 s per version, 15 min last
// known, a never-seen host 503).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSiteResolver, HOST_TTL_MS, LAST_KNOWN_MS, VERSION_TTL_MS, type FleetRead } from './resolverCore.ts';

const SITE_A = 'a01'.padStart(24, '0');
const SITE_B = 'b01'.padStart(24, '0');
const GROUP_A = 'a0a'.padStart(24, '0');
const GROUP_B = 'b0b'.padStart(24, '0');
const KEY_A = 'key-a-made-up-0001';
const KEY_B = 'key-b-made-up-0002';
const V1 = '2026-12-01T10:00:00.000Z';
const V2 = '2026-12-02T11:00:00.000Z';

const siteAnswer = (over: Record<string, unknown> = {}) => ({
  siteId: SITE_A,
  groupID: GROUP_A,
  apiKey: KEY_A,
  internalMeterKey: 'f'.repeat(64),
  lifecycle: 'live',
  canonicalHost: 'bakery-a.example.test',
  wwwPreferred: false,
  state: 'active',
  redirectTo: null,
  scriptPolicy: 'enforce',
  version: V1,
  paused: false,
  ...over,
});

const parkedAnswer = (over: Record<string, unknown> = {}) => ({
  state: 'parked',
  groupID: GROUP_B,
  canonicalHost: 'parked-b.example.test',
  redirectTo: null,
  parked: { businessName: 'Example Parked Shop', accent: '#336699' },
  siteId: null,
  apiKey: null,
  internalMeterKey: null,
  lifecycle: null,
  wwwPreferred: false,
  scriptPolicy: null,
  version: null,
  paused: null,
  ...over,
});

function harness(table: Record<string, FleetRead | Error>) {
  let clock = Date.parse('2026-12-08T12:00:00.000Z');
  const reads: string[] = [];
  const versionReads: string[] = [];
  const logs: string[] = [];
  let versionAnswer: string | null | Error = V1;
  const resolver = createSiteResolver({
    readFleetSite: async (host) => {
      reads.push(host);
      const entry = table[host];
      if (!entry) return { status: 'unknown' };
      if (entry instanceof Error) throw entry;
      return entry;
    },
    readSiteVersion: async (siteId, credentials) => {
      versionReads.push(`${siteId}:${credentials.apiKey}`);
      if (versionAnswer instanceof Error) throw versionAnswer;
      return versionAnswer;
    },
    now: () => clock,
    log: (line) => logs.push(line),
  });
  return {
    resolver,
    reads,
    versionReads,
    logs,
    advance: (ms: number) => {
      clock += ms;
    },
    setVersion: (v: string | null | Error) => {
      versionAnswer = v;
    },
  };
}

test('ALLOW: a registered host resolves to its own site, version token and keys through credentialsFor only', async () => {
  const h = harness({ 'bakery-a.example.test': { status: 'found', data: siteAnswer() } });
  const r = await h.resolver.resolve('Bakery-A.Example.Test');
  assert.equal(r.kind, 'site');
  assert.ok(r.kind === 'site');
  assert.equal(r.siteId, SITE_A);
  assert.equal(r.version, String(Date.parse(V1)));
  assert.equal(r.scriptPolicy, 'enforce');
  assert.equal(JSON.stringify(r).includes(KEY_A), false, 'no key in a resolution');
  assert.deepEqual(await h.resolver.credentialsFor(SITE_A), { groupID: GROUP_A, apiKey: KEY_A, internalMeterKey: 'f'.repeat(64) });
  // The answer's own version seeded the version cache: no version read on the first resolve.
  assert.equal(h.versionReads.length, 0);
});

test('REFUSE: an unregistered host answers unknown (404) and never another site; a malformed host reads nothing', async () => {
  const h = harness({ 'bakery-a.example.test': { status: 'found', data: siteAnswer() } });
  assert.deepEqual(await h.resolver.resolve('other.example.test'), { kind: 'unknown', host: 'other.example.test' });
  assert.deepEqual(await h.resolver.resolve('not a host'), { kind: 'unknown', host: '' });
  assert.deepEqual(h.reads, ['other.example.test']);
  assert.equal(await h.resolver.credentialsFor(SITE_A), null, 'no site resolved, no keys');
});

test('REFUSE: a retained or non-canonical host answers its redirect, never the site', async () => {
  const h = harness({
    'old-name.example.test': { status: 'found', data: siteAnswer({ state: 'retained', redirectTo: 'https://bakery-a.example.test' }) },
  });
  assert.deepEqual(await h.resolver.resolve('old-name.example.test'), {
    kind: 'redirect',
    host: 'old-name.example.test',
    location: 'https://bakery-a.example.test',
  });
});

test('ALLOW: a host answer is held 60 s and the version 5 s; concurrent reads share one in flight', async () => {
  const h = harness({ 'bakery-a.example.test': { status: 'found', data: siteAnswer() } });
  await Promise.all([h.resolver.resolve('bakery-a.example.test'), h.resolver.resolve('bakery-a.example.test')]);
  assert.equal(h.reads.length, 1);
  h.advance(VERSION_TTL_MS);
  h.setVersion(V2);
  const r = await h.resolver.resolve('bakery-a.example.test');
  assert.ok(r.kind === 'site');
  assert.equal(r.version, String(Date.parse(V2)), 'the version moved after 5 s');
  assert.equal(h.reads.length, 1, 'the host answer was still held');
  assert.deepEqual(h.versionReads, [`${SITE_A}:${KEY_A}`], 'read with the site own key');
  h.advance(HOST_TTL_MS);
  await h.resolver.resolve('bakery-a.example.test');
  assert.equal(h.reads.length, 2, 'read again after 60 s');
});

test('ALLOW: a failed read serves the last held answer for at most 15 minutes, then 503', async () => {
  const table: Record<string, FleetRead | Error> = { 'bakery-a.example.test': { status: 'found', data: siteAnswer() } };
  const h = harness(table);
  await h.resolver.resolve('bakery-a.example.test');
  table['bakery-a.example.test'] = new Error('boom');
  h.setVersion(new Error('boom'));
  h.advance(HOST_TTL_MS);
  assert.equal((await h.resolver.resolve('bakery-a.example.test')).kind, 'site');
  h.advance(LAST_KNOWN_MS);
  assert.deepEqual(await h.resolver.resolve('bakery-a.example.test'), {
    kind: 'unavailable',
    host: 'bakery-a.example.test',
    reason: 'resolver-unreadable',
  });
});

test('REFUSE: a never-seen host on a failed read answers 503, never 404; a held unknown answer too', async () => {
  const table: Record<string, FleetRead | Error> = { 'new.example.test': new Error('down') };
  const h = harness(table);
  assert.equal((await h.resolver.resolve('new.example.test')).kind, 'unavailable');
  const table2: Record<string, FleetRead | Error> = {};
  const h2 = harness(table2);
  assert.equal((await h2.resolver.resolve('gone.example.test')).kind, 'unknown');
  table2['gone.example.test'] = new Error('down');
  h2.advance(HOST_TTL_MS);
  assert.equal((await h2.resolver.resolve('gone.example.test')).kind, 'unavailable', 'a held 404 is not a promise the host is still unknown');
});

test('REFUSE: an answer refused whole is never half-used, and no log line carries a key', async () => {
  const h = harness({
    'bakery-a.example.test': { status: 'found', data: siteAnswer({ siteId: 'not-an-id' }) },
    'leaky.example.test': { status: 'found', data: siteAnswer({ scriptPolicy: KEY_A }) },
  });
  assert.equal((await h.resolver.resolve('bakery-a.example.test')).kind, 'unavailable');
  assert.equal((await h.resolver.resolve('leaky.example.test')).kind, 'unavailable');
  assert.equal(await h.resolver.credentialsFor(SITE_A), null);
  assert.equal(h.logs.some((line) => line.includes(KEY_A)), false);
  assert.ok(h.logs.every((line) => line.includes('FleetAnswerError')));
});

test('REFUSE: credentials follow the host: after a rename to another site, the old site gets no keys past the window', async () => {
  const table: Record<string, FleetRead | Error> = { 'bakery-a.example.test': { status: 'found', data: siteAnswer() } };
  const h = harness(table);
  await h.resolver.resolve('bakery-a.example.test');
  table['bakery-a.example.test'] = { status: 'found', data: siteAnswer({ siteId: SITE_B, groupID: GROUP_B, apiKey: KEY_B }) };
  h.advance(LAST_KNOWN_MS);
  assert.equal(await h.resolver.credentialsFor(SITE_A), null);
  assert.equal((await h.resolver.credentialsFor(SITE_B))?.apiKey, KEY_B);
});

test('TPL-PEEK-PARKED ALLOW: an expired held parked entry answers with 0 reads', async () => {
  const h = harness({ 'parked-b.example.test': { status: 'found', data: parkedAnswer() } });
  const first = await h.resolver.resolve('parked-b.example.test');
  assert.equal(first.kind, 'parked');
  h.advance(HOST_TTL_MS * 3);
  const reads = h.reads.length;
  const peeked = await h.resolver.peekParked('parked-b.example.test');
  assert.equal(peeked?.businessName, 'Example Parked Shop');
  assert.equal(h.reads.length, reads, 'no read for a held entry, whatever its age');
});

test('TPL-PEEK-PARKED REFUSE: with nothing held it reads once; a promotion at the 60 s boundary never turns the routed page into a 404', async () => {
  const table: Record<string, FleetRead | Error> = { 'parked-b.example.test': { status: 'found', data: parkedAnswer() } };
  const h = harness(table);
  assert.equal((await h.resolver.peekParked('parked-b.example.test'))?.kind, 'parked');
  assert.equal(h.reads.length, 1);
  // The middleware routed the host as parked; the host is promoted to a site just as its entry expires.
  table['parked-b.example.test'] = { status: 'found', data: siteAnswer({ canonicalHost: 'parked-b.example.test' }) };
  h.advance(HOST_TTL_MS);
  assert.equal((await h.resolver.peekParked('parked-b.example.test'))?.kind, 'parked', 'the page reads what the middleware routed on');
  // A site host, a www alias and an unknown host are never parked.
  assert.equal(await h.resolver.peekParked('bakery-a.example.test'), null);
  const aliased = harness({ 'www.parked-b.example.test': { status: 'found', data: parkedAnswer({ redirectTo: 'https://parked-b.example.test' }) } });
  assert.equal(await aliased.resolver.peekParked('www.parked-b.example.test'), null);
});
