import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSpikeResolver } from './resolverCore.ts';
import { meterConfigForSite } from './siteMeter.ts';
import { SpikeFailReadsError, withFailReads } from './testSwitches.ts';
import { readLiveOrFloor, keepOnFloor, type FloorStore } from './floorCore.ts';
import { NO_TEST_SWITCHES } from './hostMap.ts';

// R-SPIKE-SERVER T12: the spike-only test switches in the data client, honoured only for a site
// every host of which is a spike-* host. Each ALLOW sits beside its REFUSE on the same mechanism.

const id = (suffix: string) => suffix.padStart(24, '0');
const SITE_A = id('a1');
const SITE_B = id('b1');
const SITE_APEX = id('c1');
const GROUP_A = id('a2');
const GROUP_B = id('b2');
const GROUP_APEX = id('c2');
const KEY_A = 'a7'.repeat(32);
const KEY_B = 'b7'.repeat(32);
const KEY_APEX = 'c7'.repeat(32);
const everySwitch = (meterKeyOf: string | null) => ({ failReads: true, meterKeyOf });

const active = (siteId: string, groupID: string, host: string, test?: unknown) => ({
  state: 'active', siteId, groupID, canonicalHost: host, csp: null, parked: null, ...(test ? { test } : {}),
});

function resolverWith(hosts: Record<string, unknown>, opts: { mapFails?: boolean } = {}) {
  return createSpikeResolver({
    readHostMap: async () => {
      if (opts.mapFails) throw new Error('map refused by the test');
      return { v: 1, hosts };
    },
    readCredentials: async () => ({
      [SITE_A]: { apiKey: 'switch-key-a', internalMeterKey: KEY_A, groupID: GROUP_A },
      [SITE_B]: { apiKey: 'switch-key-b', internalMeterKey: KEY_B, groupID: GROUP_B },
      [SITE_APEX]: { apiKey: 'switch-key-apex', internalMeterKey: KEY_APEX, groupID: GROUP_APEX },
    }),
    readSiteVersion: async () => null,
    now: () => 0,
    log: () => {},
  });
}

test('ALLOW: a site served only on spike-* hosts gets its switches', async () => {
  const r = resolverWith({ 'spike-a.example.test': active(SITE_A, GROUP_A, 'spike-a.example.test', everySwitch(SITE_B)) });
  assert.deepEqual(await r.testSwitchesFor(SITE_A), { failReads: true, meterKeyOf: SITE_B });
});

test('REFUSE: the same switches on a site any non-spike host serves are ignored; and on the apex entry itself', async () => {
  const shared = resolverWith({
    'spike-a.example.test': active(SITE_A, GROUP_A, 'spike-a.example.test', everySwitch(SITE_B)),
    'fixture-a.example.test': active(SITE_A, GROUP_A, 'fixture-a.example.test'),
  });
  assert.deepEqual(await shared.testSwitchesFor(SITE_A), NO_TEST_SWITCHES);
  const apex = resolverWith({ 'fixture-apex.example.test': active(SITE_APEX, GROUP_APEX, 'fixture-apex.example.test', everySwitch(SITE_B)) });
  assert.deepEqual(await apex.testSwitchesFor(SITE_APEX), NO_TEST_SWITCHES);
});

test('none for a site the map does not hold, an unreadable map, or two spike entries that disagree on meterKeyOf', async () => {
  const r = resolverWith({ 'spike-a.example.test': active(SITE_A, GROUP_A, 'spike-a.example.test', everySwitch(SITE_B)) });
  assert.deepEqual(await r.testSwitchesFor(SITE_B), NO_TEST_SWITCHES);
  assert.deepEqual(await resolverWith({}, { mapFails: true }).testSwitchesFor(SITE_A), NO_TEST_SWITCHES);
  const split = resolverWith({
    'spike-a.example.test': active(SITE_A, GROUP_A, 'spike-a.example.test', { failReads: false, meterKeyOf: SITE_B }),
    'spike-a2.example.test': active(SITE_A, GROUP_A, 'spike-a2.example.test', { failReads: false, meterKeyOf: SITE_APEX }),
  });
  assert.deepEqual(await split.testSwitchesFor(SITE_A), { failReads: false, meterKeyOf: null });
});

test("ALLOW meterKeyOf: spike-a's reads mint with site B's key; REFUSE: the apex's meterKeyOf is ignored, it mints with its own", async () => {
  const r = resolverWith({
    'spike-a.example.test': active(SITE_A, GROUP_A, 'spike-a.example.test', { failReads: false, meterKeyOf: SITE_B }),
    'fixture-apex.example.test': active(SITE_APEX, GROUP_APEX, 'fixture-apex.example.test', { failReads: false, meterKeyOf: SITE_B }),
  });
  assert.deepEqual(await meterConfigForSite(r, SITE_A), { key: KEY_B, groupID: GROUP_B });
  assert.deepEqual(await meterConfigForSite(r, SITE_APEX), { key: KEY_APEX, groupID: GROUP_APEX });
  const plain = resolverWith({ 'spike-a.example.test': active(SITE_A, GROUP_A, 'spike-a.example.test') });
  assert.deepEqual(await meterConfigForSite(plain, SITE_A), { key: KEY_A, groupID: GROUP_A });
});

test('ALLOW failReads: the read throws before fetching and the floor answers; REFUSE: off, the read runs and answers live', async () => {
  const held = new Map<string, string>();
  const store: FloorStore = {
    put: async (k, b) => {
      held.set(k, b);
    },
    get: async (k) => held.get(k) ?? null,
    log: () => {},
  };
  const site = { siteId: SITE_A, version: '1' };
  await keepOnFloor(store, site, '/tenant/siteDetails', { name: 'floor copy' });
  let fetched = 0;
  const live = async () => {
    fetched += 1;
    return { name: 'live copy' };
  };
  const failing = withFailReads({ failReads: true, meterKeyOf: null }, live);
  await assert.rejects(failing(), SpikeFailReadsError);
  assert.deepEqual(await readLiveOrFloor(store, site, '/tenant/siteDetails', failing)(), { name: 'floor copy' });
  assert.equal(fetched, 0, 'never fetched');
  assert.equal(withFailReads(NO_TEST_SWITCHES, live), live);
  assert.deepEqual(await readLiveOrFloor(store, site, '/tenant/siteDetails', withFailReads(NO_TEST_SWITCHES, live))(), { name: 'live copy' });
  assert.equal(fetched, 1);
});

test('client.ts reads the switches per site and wraps every cached read in them (source read)', () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'client.ts'), 'utf8');
  assert.match(src, /const switches = await resolver\.testSwitchesFor\(siteId\);/);
  assert.match(src, /read: readLiveOrFloor\(spikeFloor, floorSite, floorPath, withFailReads\(switches, /);
});
