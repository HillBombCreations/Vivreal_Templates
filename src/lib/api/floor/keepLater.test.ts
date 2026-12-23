import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { keepLater } from './keepLater.ts';
import { floorHarness } from './testSupport.ts';
import { collectionObjectsPath } from '../readPaths.ts';

/** Site-server capacity T4a (plan 4.4 Step 4): the floor write never holds the page. Ids invented. */

const SITE = 'c3'.repeat(12);
const MENU = collectionObjectsPath('menu', { limit: 100 });
const VALUE = { items: [{ _id: 'i1' }], totalCount: 1 };

/** The read-then-keep shape `clientFetchCached` uses (`../client.ts` readAndKeep), over an injected floor. */
async function readAndKeep<T>(read: () => Promise<T>, floor: Parameters<typeof keepLater>[0], path: string, log?: (l: string) => void): Promise<T> {
  const value = await read();
  keepLater(floor, path, value, log);
  return value;
}

test('T4a ALLOW: a floor store whose put takes 5 s does not hold the read; the write still lands', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = floorHarness({
    siteId: SITE,
    store: { put: (key, body) => new Promise((done) => setTimeout(() => { h.held.set(key, body); h.puts.push(key); done(); }, 5_000)) },
  });
  const started = performance.now();
  const got = await readAndKeep(async () => VALUE, h.floor, MENU);
  assert.ok(performance.now() - started < 50, 'the read resolved under 50 ms');
  assert.deepEqual(got, VALUE);
  // The put starts once the stored copy's age is read (TPL-COST-2).
  await new Promise((done) => setImmediate(done));
  assert.equal(h.ageReads.length, 1);
  assert.equal(h.puts.length, 0, 'the write is still in flight');
  t.mock.timers.tick(5_000);
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(h.puts, [`${SITE}/1${MENU}`]);
  assert.deepEqual(JSON.parse(h.held.get(`${SITE}/1${MENU}`) ?? 'null'), VALUE);
});

test('T4a REFUSE: a failing put logs site.floor.write_failed, the value still returns, and nothing rejects unhandled', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const h = floorHarness({ siteId: SITE, store: { put: async () => { throw Object.assign(new Error('denied'), { name: 'AccessDenied' }); } } });
    assert.deepEqual(await readAndKeep(async () => VALUE, h.floor, MENU), VALUE);
    await new Promise((done) => setImmediate(done));
    assert.equal(h.events('site.floor.write_failed')[0]?.error, 'AccessDenied');

    // A floor whose keep itself rejects (the contract says it never does) is caught, not left to the process.
    const lines: string[] = [];
    const rejecting = { keep: async () => { throw Object.assign(new Error('boom'), { name: 'TypeError' }); } };
    assert.deepEqual(await readAndKeep(async () => VALUE, rejecting, `${MENU}`, (l) => lines.push(l)), VALUE);
    const throwing = { keep: () => { throw Object.assign(new Error('sync'), { name: 'RangeError' }); } };
    assert.deepEqual(await readAndKeep(async () => VALUE, throwing as never, MENU, (l) => lines.push(l)), VALUE);
    await new Promise((done) => setImmediate(done));
    assert.deepEqual(lines.map((l) => JSON.parse(l)), [
      { event: 'site.floor.write_failed', path: '/tenant/collectionObjects', error: 'TypeError' },
      { event: 'site.floor.write_failed', path: '/tenant/collectionObjects', error: 'RangeError' },
    ]);
    assert.equal(unhandled.length, 0, `unhandled: ${unhandled.map(String).join(', ')}`);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('T4a REFUSE: no floor keeps nothing and logs nothing', async () => {
  const lines: string[] = [];
  assert.deepEqual(await readAndKeep(async () => VALUE, null, MENU, (l) => lines.push(l)), VALUE);
  assert.equal(lines.length, 0);
});

test('T4a: clientFetchCached keeps through keepLater and never awaits the floor write', () => {
  const client = readFileSync(join(process.cwd(), 'src/lib/api/client.ts'), 'utf8');
  assert.match(client, /const readAndKeep = async \(readPath: string\): Promise<T> => \{\s*const value = await renderRead\(readPath\);\s*keepLater\(floor, floorPath, value\);\s*return value;\s*\};/);
  assert.doesNotMatch(client, /await floor\?*\.keep\(/, 'no awaited floor write anywhere in the client');
});
