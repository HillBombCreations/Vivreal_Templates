import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { floorKey, keepOnFloor, readFloor, readLiveOrFloor, type FloorStore } from './floorCore.ts';

// R-SPIKE-SERVER T8: the floor store. Each ALLOW sits beside its REFUSE on the same mechanism.

const A = { siteId: 'a01'.padStart(24, '0'), version: '1764583200000' };
const B = { siteId: 'b01'.padStart(24, '0'), version: '1764673200000' };
const PATH = '/tenant/integrationObjects?type=instagram';

function memory(opts: { putFails?: boolean; getFails?: boolean } = {}) {
  const held = new Map<string, string>();
  const counts = { put: 0, get: 0 };
  const logs: string[] = [];
  const store: FloorStore = {
    put: async (key, body) => {
      counts.put += 1;
      if (opts.putFails) throw new Error('bucket refused the write');
      held.set(key, body);
    },
    get: async (key) => {
      counts.get += 1;
      if (opts.getFails) throw new Error('bucket refused the read');
      return held.get(key) ?? null;
    },
    log: (line) => logs.push(line),
  };
  return { store, held, counts, logs };
}

const down = async (): Promise<never> => {
  throw new Error('upstream down');
};

test('floorKey: floor/<siteId>/<version>/<path>; no key for a malformed site or version, or past S3 key length', () => {
  assert.equal(floorKey(A, PATH), `floor/${A.siteId}/${A.version}/tenant/integrationObjects?type=instagram`);
  assert.equal(floorKey({ siteId: 'not-a-site', version: '1' }, PATH), null);
  assert.equal(floorKey({ siteId: A.siteId, version: 'v1' }, PATH), null);
  assert.equal(floorKey({ siteId: '', version: '' }, PATH), null);
  assert.equal(floorKey(A, `/x?q=${'y'.repeat(1100)}`), null);
});

test('ALLOW: a successful read is kept, and when the live read later fails the floor answers it', async () => {
  const { store, counts, logs } = memory();
  assert.deepEqual(await keepOnFloor(store, A, PATH, { items: ['A post'] }), { items: ['A post'] });
  assert.equal(counts.put, 1);
  assert.deepEqual(await readLiveOrFloor(store, A, PATH, down)(), { items: ['A post'] });
  assert.ok(logs.join('\n').includes(`answered from floor/${A.siteId}/${A.version}/tenant/integrationObjects`));
});

test("REFUSE: site B's floor never answers site A's read, nor an old version's a new one; with no entry the read's own error stands", async () => {
  const { store } = memory();
  await keepOnFloor(store, B, PATH, { items: ['B post'] });
  await assert.rejects(readLiveOrFloor(store, A, PATH, down)(), /upstream down/);
  await keepOnFloor(store, A, PATH, { items: ['A post'] });
  await assert.rejects(readLiveOrFloor(store, { ...A, version: '1764583200001' }, PATH, down)(), /upstream down/);
  assert.deepEqual(await readFloor(store, B, PATH), { items: ['B post'] });
});

test('a live answer never reads the floor; no store passes the read through untouched', async () => {
  const { store, counts } = memory();
  assert.equal(await readLiveOrFloor(store, A, PATH, async () => 'live')(), 'live');
  assert.equal(counts.get, 0);
  const read = async () => 'live';
  assert.equal(readLiveOrFloor(null, A, PATH, read), read);
  assert.equal(await keepOnFloor(null, A, PATH, 'v'), 'v');
});

test('a failed write never fails the read; a failed floor read leaves the live error standing', async () => {
  const { store: writeRefused, logs: writeLogs } = memory({ putFails: true });
  assert.equal(await keepOnFloor(writeRefused, A, PATH, 'v'), 'v');
  assert.match(writeLogs.join('\n'), /write failed .* \(Error\)/);
  const { store: readRefused, logs: readLogs } = memory({ getFails: true });
  await assert.rejects(readLiveOrFloor(readRefused, A, PATH, down)(), /upstream down/);
  assert.doesNotMatch(readLogs.join('\n'), /refused/, 'the log names the class, never the message');
});

test('client.ts: every cached read is kept and floored by site and version, never for a read that opts out (source read)', () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'client.ts'), 'utf8');
  assert.match(src, /const spikeFloor = opts\?\.floor === false \? null : getSpikeFloorStore\(\);/);
  assert.match(src, /const floorSite = \{ siteId, version \};/);
  assert.match(src, /read: readLiveOrFloor\(spikeFloor, floorSite, floorPath, /);
  assert.match(src, /async \(\) => readAndKeep\(path\),/);
});
