import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSpikeResolver, versionToken, LAST_KNOWN_MS, MAP_TTL_MS, VERSION_TTL_MS, type SpikeResolverDeps } from './resolverCore.ts';
import { isSpikeHost, normalizeHost, parseHostMap } from './hostMap.ts';
import { FIXTURE_CREDENTIALS, FIXTURE_HOST_A, FIXTURE_HOST_MAP, FIXTURE_SITE_A } from './fixtures.ts';

// R-SPIKE-SERVER T11: the spike resolver. Each ALLOW sits beside its REFUSE on the same mechanism.

const id = (suffix: string) => suffix.padStart(24, '0');
const SITE = id('51');
const OTHER_SITE = id('52');
const GROUP = id('61');
const OTHER_GROUP = id('62');
const KEY = 'test-key-not-real-51';

const entry = (over: Record<string, unknown> = {}) => ({
  state: 'active', siteId: SITE, groupID: GROUP, canonicalHost: 'spike-a.example.test', csp: null, parked: null,
  test: { failReads: false, meterKeyOf: null }, ...over,
});

function harness(over: Partial<SpikeResolverDeps> & { map?: unknown; creds?: unknown } = {}) {
  let clock = 1_000_000;
  const counts = { map: 0, creds: 0, version: 0 };
  const logs: string[] = [];
  const state = {
    map: over.map ?? { v: 1, hosts: { 'spike-a.example.test': entry() } },
    creds: over.creds ?? { [SITE]: { apiKey: KEY, internalMeterKey: 'meter-not-real', groupID: GROUP } },
    mapFails: false,
    credsFails: false,
    // A credentials read waits on this while it is set, so a test can hold one in flight.
    credsGate: null as Promise<void> | null,
    versionFails: false,
    updatedAt: '2026-12-01T10:00:00.000Z' as string | null,
  };
  const resolver = createSpikeResolver({
    readHostMap: async () => {
      counts.map += 1;
      if (state.mapFails) throw new Error('map read refused by the test');
      return state.map;
    },
    readCredentials: async () => {
      counts.creds += 1;
      if (state.credsGate) await state.credsGate;
      if (state.credsFails) throw new Error('credentials read refused by the test');
      return state.creds;
    },
    readSiteVersion: async (_siteId, apiKey) => {
      counts.version += 1;
      assert.equal(apiKey, KEY, 'the version is read with the site key');
      if (state.versionFails) throw new Error('version read refused by the test');
      return state.updatedAt;
    },
    now: () => clock,
    log: (line) => logs.push(line),
    ...over,
  });
  return { resolver, counts, logs, state, advance: (ms: number) => { clock += ms; } };
}

test('host helpers: normalised, port and trailing dot dropped; spike decided from any label', () => {
  assert.equal(normalizeHost('Spike-A.Example.Test:443'), 'spike-a.example.test');
  assert.equal(normalizeHost('spike-a.example.test.'), 'spike-a.example.test');
  assert.equal(normalizeHost('not a host'), null);
  assert.equal(isSpikeHost('www.spike-park.example.test'), true);
  assert.equal(isSpikeHost('fixture-apex.example.test'), false);
  assert.equal(isSpikeHost('myspike-a.example.test'), false);
});

test('ALLOW: a mapped active host resolves to its site, version and keys (keys only through credentialsFor)', async () => {
  const h = harness();
  const r = await h.resolver.resolve('spike-a.example.test');
  assert.equal(r.kind, 'site');
  if (r.kind !== 'site') return;
  assert.equal(r.siteId, SITE);
  assert.equal(r.groupID, GROUP);
  assert.equal(r.version, String(Date.parse('2026-12-01T10:00:00.000Z')));
  assert.equal(r.spikeHost, true);
  assert.equal(JSON.stringify(r).includes(KEY), false, 'a resolution never carries a key');
  assert.equal((await h.resolver.credentialsFor(SITE))?.apiKey, KEY);
});

test('REFUSE: an unmapped host is unknown (404), and a malformed host is unknown with no read', async () => {
  const h = harness();
  assert.deepEqual(await h.resolver.resolve('spike-zz9.example.test'), { kind: 'unknown', host: 'spike-zz9.example.test' });
  const before = h.counts.map;
  assert.equal((await h.resolver.resolve('bad host!')).kind, 'unknown');
  assert.equal(h.counts.map, before);
});

test('redirects: www with no entry goes to its apex; a non-canonical mapped host goes to its canonical', async () => {
  const h = harness({
    map: {
      v: 1,
      hosts: {
        'fixture-apex.example.test': entry({ canonicalHost: 'fixture-apex.example.test' }),
        'old.example.test': entry({ canonicalHost: 'fixture-apex.example.test' }),
      },
    },
  });
  assert.deepEqual(await h.resolver.resolve('www.fixture-apex.example.test'), { kind: 'redirect', host: 'www.fixture-apex.example.test', location: 'https://fixture-apex.example.test' });
  assert.deepEqual(await h.resolver.resolve('old.example.test'), { kind: 'redirect', host: 'old.example.test', location: 'https://fixture-apex.example.test' });
  assert.equal((await h.resolver.resolve('www.unmapped.example.test')).kind, 'unknown');
});

test('parked: the name and accent from the map, no credentials or version read', async () => {
  const h = harness({
    map: { v: 1, hosts: { 'spike-park.example.test': entry({ state: 'parked', siteId: null, canonicalHost: 'spike-park.example.test', parked: { businessName: 'Made-up Bakery', accent: '#2f6f4e' } }) } },
  });
  const r = await h.resolver.resolve('spike-park.example.test');
  assert.deepEqual(r, { kind: 'parked', host: 'spike-park.example.test', canonicalHost: 'spike-park.example.test', groupID: GROUP, businessName: 'Made-up Bakery', accent: '#2f6f4e', spikeHost: true });
  assert.equal(h.counts.creds, 0);
  assert.equal(h.counts.version, 0);
});

// Fix after part B2: the `/pk/[host]` ISR render reads `parkedIdentity`, the map alone. A promoted
// host must answer null there with no credentials or version read: the version read is a no-store
// fetch, a 500 "static to dynamic" inside that render.
const PARK = 'spike-park.example.test';
const parkedEntry = entry({ state: 'parked', siteId: null, canonicalHost: PARK, parked: { businessName: 'Made-up Bakery', accent: '#2f6f4e' } });
const promotedEntry = entry({ canonicalHost: PARK });

test('ALLOW: parkedIdentity answers a parked canonical host from the map alone, equal to its parked resolution', async () => {
  const h = harness({ map: { v: 1, hosts: { [PARK]: parkedEntry } } });
  const identity = await h.resolver.parkedIdentity(PARK);
  assert.deepEqual(identity, await h.resolver.resolve(PARK));
  assert.equal(identity?.businessName, 'Made-up Bakery');
  assert.equal(await h.resolver.isParked(PARK), true);
  assert.deepEqual(h.counts, { map: 1, creds: 0, version: 0 });
});

test('REFUSE: a host promoted under the page answers null with 0 credentials and 0 version reads (resolve, the control, reads both)', async () => {
  const h = harness({ map: { v: 1, hosts: { [PARK]: parkedEntry } } });
  assert.notEqual(await h.resolver.parkedIdentity(PARK), null);
  h.state.map = { v: 1, hosts: { [PARK]: promotedEntry } };
  h.advance(MAP_TTL_MS);
  assert.equal(await h.resolver.parkedIdentity(PARK), null);
  assert.equal(await h.resolver.isParked(PARK), false);
  assert.deepEqual(h.counts, { map: 2, creds: 0, version: 0 });
  // Control: the same host through `resolve` reads credentials and the version, the read the page must never make.
  assert.equal((await h.resolver.resolve(PARK)).kind, 'site');
  assert.deepEqual(h.counts, { map: 2, creds: 1, version: 1 });
});

test('REFUSE: parkedIdentity is null for a non-canonical, unknown or malformed host and on an unreadable map', async () => {
  const h = harness({
    map: { v: 1, hosts: { [PARK]: parkedEntry, 'www.spike-park.example.test': { ...parkedEntry, canonicalHost: PARK } } },
  });
  assert.equal(await h.resolver.parkedIdentity('www.spike-park.example.test'), null);
  assert.equal(await h.resolver.parkedIdentity('spike-zz9.example.test'), null);
  assert.equal(await h.resolver.parkedIdentity('bad host!'), null);
  const none = harness();
  none.state.mapFails = true;
  assert.equal(await none.resolver.parkedIdentity(PARK), null);
  assert.equal(h.counts.creds + h.counts.version + none.counts.creds + none.counts.version, 0);
});

test('test switches reach the answer on a spike host (ALLOW) and never on any other host (REFUSE)', async () => {
  const switches = { failReads: true, meterKeyOf: OTHER_SITE };
  const h = harness({
    map: {
      v: 1,
      hosts: {
        'spike-a.example.test': entry({ test: switches }),
        'fixture-apex.example.test': entry({ canonicalHost: 'fixture-apex.example.test', test: switches }),
      },
    },
  });
  const spike = await h.resolver.resolve('spike-a.example.test');
  const apex = await h.resolver.resolve('fixture-apex.example.test');
  assert.ok(spike.kind === 'site' && apex.kind === 'site');
  if (spike.kind !== 'site' || apex.kind !== 'site') return;
  assert.deepEqual(spike.test, switches);
  assert.deepEqual(apex.test, { failReads: false, meterKeyOf: null });
  assert.equal(apex.spikeHost, false);
});

test('the map is cached 60 s: one read inside the window, a new read after it', async () => {
  const h = harness();
  await h.resolver.resolve('spike-a.example.test');
  h.advance(MAP_TTL_MS - 1);
  await h.resolver.resolve('spike-a.example.test');
  assert.equal(h.counts.map, 1);
  h.advance(2);
  await h.resolver.resolve('spike-a.example.test');
  assert.equal(h.counts.map, 2);
});

test('concurrent resolves share one map read', async () => {
  const h = harness();
  await Promise.all([h.resolver.resolve('spike-a.example.test'), h.resolver.resolve('spike-a.example.test'), h.resolver.resolve('spike-zz.example.test')]);
  assert.equal(h.counts.map, 1);
  assert.equal(h.counts.creds, 1);
});

test('map read fails: a known host keeps its last good answer for 15 minutes, a never-seen host answers 503, then every host 503', async () => {
  const h = harness();
  await h.resolver.resolve('spike-a.example.test');
  h.state.mapFails = true;
  h.advance(MAP_TTL_MS + 1);
  assert.equal((await h.resolver.resolve('spike-a.example.test')).kind, 'site');
  assert.deepEqual(await h.resolver.resolve('spike-new.example.test'), { kind: 'unavailable', host: 'spike-new.example.test', reason: 'map-unreadable' });
  h.advance(LAST_KNOWN_MS);
  assert.deepEqual(await h.resolver.resolve('spike-a.example.test'), { kind: 'unavailable', host: 'spike-a.example.test', reason: 'map-unreadable' });
});

test('REFUSE: no good map ever read answers 503, and a malformed map is refused whole (last good kept)', async () => {
  const never = harness();
  never.state.mapFails = true;
  assert.equal((await never.resolver.resolve('spike-a.example.test')).kind, 'unavailable');

  const h = harness();
  await h.resolver.resolve('spike-a.example.test');
  h.state.map = { v: 1, hosts: { 'spike-a.example.test': entry({ siteId: 'not-an-id' }), 'spike-b.example.test': entry({ canonicalHost: 'spike-b.example.test' }) } };
  h.advance(MAP_TTL_MS + 1);
  const r = await h.resolver.resolve('spike-a.example.test');
  assert.equal(r.kind === 'site' && r.siteId, SITE, 'the last good entry still answers');
  assert.equal((await h.resolver.resolve('spike-b.example.test')).kind, 'unavailable', 'no part of the malformed map applied');
  assert.ok(h.logs.some((l) => l.includes('an active entry needs a 24 hex siteId')));
});

test('credentials: a good read is kept for the sites it holds; a failed read is not kept; a missing site or another group answers 503', async () => {
  const h = harness();
  h.state.credsFails = true;
  assert.deepEqual(await h.resolver.resolve('spike-a.example.test'), { kind: 'unavailable', host: 'spike-a.example.test', reason: 'credentials-unreadable' });
  h.state.credsFails = false;
  assert.equal((await h.resolver.resolve('spike-a.example.test')).kind, 'site');
  h.advance(VERSION_TTL_MS + 1);
  await h.resolver.resolve('spike-a.example.test');
  assert.equal(h.counts.creds, 2, 'one failed read, then one kept read');

  const missing = harness({ creds: {} });
  assert.equal((await missing.resolver.resolve('spike-a.example.test')).kind === 'unavailable', true);
  const mismatch = harness({ creds: { [SITE]: { apiKey: KEY, internalMeterKey: null, groupID: OTHER_GROUP } } });
  assert.deepEqual(await mismatch.resolver.resolve('spike-a.example.test'), { kind: 'unavailable', host: 'spike-a.example.test', reason: 'credentials-group-mismatch' });
});

// SS-3 review B4: SS7.2 writes two sites' credentials mid-run, so a site missing from the held read
// is read for again, at most once per MAP_TTL_MS.
const TWO_SITES = { v: 1, hosts: { 'spike-a.example.test': entry(), 'spike-b.example.test': entry({ siteId: OTHER_SITE, canonicalHost: 'spike-b.example.test' }) } };
const ONE_STORED = { [SITE]: { apiKey: KEY, internalMeterKey: null, groupID: GROUP } };
const BOTH_STORED = { ...ONE_STORED, [OTHER_SITE]: { apiKey: KEY, internalMeterKey: null, groupID: GROUP } };
const NO_CREDENTIALS_B = { kind: 'unavailable', host: 'spike-b.example.test', reason: 'no-credentials' };

test('ALLOW: a site whose credentials are written after the first read is found 60 s later, with one more read', async () => {
  const h = harness({ map: TWO_SITES, creds: ONE_STORED });
  assert.equal((await h.resolver.resolve('spike-a.example.test')).kind, 'site');
  assert.deepEqual(await h.resolver.resolve('spike-b.example.test'), NO_CREDENTIALS_B);
  assert.equal(h.counts.creds, 1);
  h.state.creds = BOTH_STORED;
  h.advance(MAP_TTL_MS);
  const r = await h.resolver.resolve('spike-b.example.test');
  assert.equal(r.kind === 'site' && r.siteId, OTHER_SITE, 'the site written after the first read is found');
  assert.equal(h.counts.creds, 2);
  assert.equal((await h.resolver.resolve('spike-a.example.test')).kind, 'site');
  assert.equal(h.counts.creds, 2, 'a site the read holds makes no read');
});

test('REFUSE: a second miss inside 60 s makes no read, even once the site is stored; a held site never re-reads', async () => {
  const h = harness({ map: TWO_SITES, creds: ONE_STORED });
  assert.deepEqual(await h.resolver.resolve('spike-b.example.test'), NO_CREDENTIALS_B);
  assert.equal(h.counts.creds, 1);
  h.state.creds = BOTH_STORED;
  h.advance(MAP_TTL_MS - 1);
  assert.deepEqual(await h.resolver.resolve('spike-b.example.test'), NO_CREDENTIALS_B);
  assert.equal(h.counts.creds, 1, 'no read inside 60 s of the held one');

  const held = harness({ map: TWO_SITES, creds: ONE_STORED });
  await held.resolver.resolve('spike-a.example.test');
  held.advance(10 * MAP_TTL_MS);
  assert.equal((await held.resolver.resolve('spike-a.example.test')).kind, 'site');
  assert.equal(held.counts.creds, 1, 'a found site reads nothing, however old the read');
});

test('concurrent misses share one read; a failed read is not kept and never replaces the last good one', async () => {
  const h = harness({ map: TWO_SITES, creds: ONE_STORED });
  await h.resolver.resolve('spike-a.example.test');
  assert.equal(h.counts.creds, 1);
  h.advance(MAP_TTL_MS);
  h.state.credsFails = true;
  let release: () => void = () => {};
  h.state.credsGate = new Promise<void>((resolve) => { release = () => resolve(); });
  const misses = [h.resolver.resolve('spike-b.example.test'), h.resolver.resolve('spike-b.example.test'), h.resolver.resolve('spike-b.example.test')];
  await new Promise((resolve) => setImmediate(resolve));
  release();
  h.state.credsGate = null;
  for (const r of await Promise.all(misses)) {
    assert.deepEqual(r, { kind: 'unavailable', host: 'spike-b.example.test', reason: 'credentials-unreadable' });
  }
  assert.equal(h.counts.creds, 2, 'three concurrent misses, one read');
  assert.equal((await h.resolver.resolve('spike-a.example.test')).kind, 'site', 'the last good read still answers its sites');
  assert.equal(h.counts.creds, 2);
  h.state.credsFails = false;
  h.state.creds = BOTH_STORED;
  assert.equal((await h.resolver.resolve('spike-b.example.test')).kind, 'site', 'the failure was not kept: the next miss reads again');
  assert.equal(h.counts.creds, 3);
});

test('version: cached about 5 s; a failed read keeps the last for 15 minutes, then 503; a site with none is 0', async () => {
  const h = harness();
  const first = await h.resolver.resolve('spike-a.example.test');
  h.advance(VERSION_TTL_MS - 1);
  await h.resolver.resolve('spike-a.example.test');
  assert.equal(h.counts.version, 1);
  h.state.versionFails = true;
  h.advance(2);
  const kept = await h.resolver.resolve('spike-a.example.test');
  assert.equal(kept.kind === 'site' && first.kind === 'site' && kept.version === first.version, true);
  h.advance(LAST_KNOWN_MS + 1);
  h.state.versionFails = true;
  assert.equal((await h.resolver.resolve('spike-a.example.test')).kind, 'unavailable');
  assert.equal(versionToken(null), '0');
  assert.equal(versionToken('2026-12-01T10:00:00.000Z'), '1796119200000');
});

test('REFUSE: no log line carries a key, even when the credentials are broken JSON holding one', async () => {
  const h = harness({ creds: `{"${SITE}":{"apiKey":"${KEY}","groupID":` });
  await h.resolver.resolve('spike-a.example.test');
  assert.ok(h.logs.length > 0, 'the failure was logged (so the check below can see a line)');
  assert.equal(h.logs.some((l) => l.includes(KEY)), false);
});

test('the fixture map and credentials parse, and resolve spike-a to fixture site A', async () => {
  assert.equal(parseHostMap(FIXTURE_HOST_MAP).hosts.size, Object.keys(FIXTURE_HOST_MAP.hosts).length);
  const resolver = createSpikeResolver({
    readHostMap: async () => FIXTURE_HOST_MAP,
    readCredentials: async () => FIXTURE_CREDENTIALS,
    readSiteVersion: async () => '2026-12-01T10:00:00.000Z',
    now: () => 0,
    log: () => {},
  });
  const r = await resolver.resolve(FIXTURE_HOST_A);
  assert.equal(r.kind === 'site' && r.siteId, FIXTURE_SITE_A);
});
