import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWrittenFloorKeys, floorKey } from './siteFloor.ts';
import { floorHarness } from './testSupport.ts';
import { isFloorValue } from './floorValue.ts';
import { collectionObjectsPath, integrationObjectsPath, siteDetailsPath } from '../readPaths.ts';

/** The floor store's keep and lookup (release E, design 6.3; A8). Ids invented at runtime. */

const SITE = 'a1'.repeat(12);
const MENU = collectionObjectsPath('menu', { limit: 100 });
const VALUE = { items: [{ _id: 'i1' }], totalCount: 1 };

test('ALLOW: a kept read is stored under <siteId>/<version><path> and answers its lookup, marked', async () => {
  const h = floorHarness({ siteId: SITE, version: '42' });
  await h.floor.keep(MENU, VALUE);
  assert.deepEqual(h.puts, [`${SITE}/42${MENU}`]);
  const got = await h.floor.lookup<typeof VALUE>(MENU);
  assert.deepEqual(got, VALUE);
  assert.equal(isFloorValue(got), true);
});

test('REFUSE: a payments read, a search and another site\'s siteDetails are never kept', async () => {
  const h = floorHarness({ siteId: SITE });
  await h.floor.keep(integrationObjectsPath('stripe', { limit: 100 }), VALUE);
  await h.floor.keep(`${MENU}&search=tart`, VALUE);
  await h.floor.keep(siteDetailsPath('b2'.repeat(12)), VALUE);
  await h.floor.keep(siteDetailsPath(SITE), VALUE);
  assert.deepEqual(h.puts, [`${SITE}/1${siteDetailsPath(SITE)}`]);
});

test('REFUSE: undefined is never kept', async () => {
  const h = floorHarness({ siteId: SITE });
  await h.floor.keep(MENU, undefined);
  assert.equal(h.puts.length, 0);
});

test('REFUSE: a store that fails to write costs the floor only, logged by path and hash, never the value', async () => {
  const h = floorHarness({ siteId: SITE, store: { put: async () => { throw Object.assign(new Error('denied'), { name: 'AccessDenied' }); } } });
  await h.floor.keep(MENU, { secretish: 'VALUE-NOT-LOGGED' });
  const [line] = h.events('site.floor.write_failed');
  assert.equal(line.error, 'AccessDenied');
  assert.equal(line.path, '/tenant/collectionObjects');
  assert.doesNotMatch(h.logs.join('\n'), /VALUE-NOT-LOGGED|collectionId=menu/);
});

test('REFUSE: a store that fails to read, or holds bad JSON, answers undefined and logs', async () => {
  const failing = floorHarness({ siteId: SITE, store: { get: async () => { throw new Error('timeout'); } } });
  assert.equal(await failing.floor.lookup(MENU), undefined);
  assert.equal(failing.events('site.floor.read_failed').length, 1);
  const bad = floorHarness({ siteId: SITE });
  bad.held.set(`${SITE}/1${MENU}`, '{not json');
  assert.equal(await bad.floor.lookup(MENU), undefined);
  assert.equal(bad.events('site.floor.read_failed')[0].error, 'SyntaxError');
});

test('ALLOW: a miss answers undefined with no log', async () => {
  const h = floorHarness({ siteId: SITE });
  assert.equal(await h.floor.lookup(MENU), undefined);
  assert.equal(h.logs.length, 0);
});

test('a floor answer drops rich-text image links within 15 minutes of expiry', async () => {
  const now = Date.UTC(2026, 11, 8, 2, 0, 0);
  const dying = `https://media.example.test/a.jpg?Expires=${Math.floor(now / 1000) + 60}`;
  const fine = `https://media.example.test/b.jpg?Expires=${Math.floor(now / 1000) + 86_400}`;
  const h = floorHarness({ siteId: SITE, now, kept: { [MENU]: { items: [], totalCount: 0, richTextImageUrls: { a: dying, b: fine } } } });
  const got = await h.floor.lookup<{ richTextImageUrls: Record<string, string> }>(MENU);
  assert.deepEqual(got?.richTextImageUrls, { b: fine });
});

test('floorKey REFUSE: a bad site id, a bad version, a relative path or a key past 1,024 bytes makes none', () => {
  assert.equal(floorKey('not-a-site', '1', MENU), null);
  assert.equal(floorKey(SITE, 'v1', MENU), null);
  assert.equal(floorKey(SITE, '1', 'tenant/x'), null);
  assert.equal(floorKey(SITE, '1', `/${'x'.repeat(1024)}`), null);
  assert.equal(floorKey(SITE.toUpperCase(), '1', MENU), `${SITE}/1${MENU}`);
});

// B3 (review pass 1): the data cache refills each read every minute in every instance, and every refill keeps its
// value. The version in the key fixes the site, so a key this process wrote is never written again: one S3 write
// per key per process, as the design costed (per save), not one per refill. Each request builds its own floor, so
// the record is the process's, shared by every floor (`../client.ts` floorKeysWritten).
test('B3 ALLOW: the first keep of a key writes it; a new version of the site writes its key once', async () => {
  const written = createWrittenFloorKeys();
  const v1 = floorHarness({ siteId: SITE, version: '1', written });
  await v1.floor.keep(MENU, VALUE);
  assert.deepEqual(v1.puts, [`${SITE}/1${MENU}`]);
  const v2 = floorHarness({ siteId: SITE, version: '2', written });
  await v2.floor.keep(MENU, VALUE);
  await v2.floor.keep(MENU, VALUE);
  assert.deepEqual(v2.puts, [`${SITE}/2${MENU}`]);
});

test('B3 REFUSE: a refill of a key this process wrote writes nothing, from the same floor or the next request\'s', async () => {
  const written = createWrittenFloorKeys();
  const first = floorHarness({ siteId: SITE, written });
  await first.floor.keep(MENU, VALUE);
  await first.floor.keep(MENU, VALUE);
  const next = floorHarness({ siteId: SITE, written });
  await Promise.all([next.floor.keep(MENU, VALUE), next.floor.keep(MENU, VALUE)]);
  assert.deepEqual(first.puts, [`${SITE}/1${MENU}`]);
  assert.deepEqual(next.puts, []);
});

test('B3 ALLOW: a failed write is given back, so the next refill writes the key; another site\'s key is its own', async () => {
  const written = createWrittenFloorKeys();
  const failing = floorHarness({ siteId: SITE, written, store: { put: async () => { throw new Error('throttled'); } } });
  await failing.floor.keep(MENU, VALUE);
  const retry = floorHarness({ siteId: SITE, written });
  await retry.floor.keep(MENU, VALUE);
  assert.deepEqual(retry.puts, [`${SITE}/1${MENU}`]);
  const other = floorHarness({ siteId: 'b2'.repeat(12), written });
  await other.floor.keep(MENU, VALUE);
  assert.deepEqual(other.puts, [`${'b2'.repeat(12)}/1${MENU}`]);
});

test('B3 the record is bounded: past its limit the oldest key is forgotten (one more write), never unbounded', () => {
  const written = createWrittenFloorKeys(2);
  assert.equal(written.claim('a'), false);
  assert.equal(written.claim('b'), false);
  assert.equal(written.claim('a'), true);
  assert.equal(written.claim('c'), false);
  assert.equal(written.claim('a'), false, 'the oldest was forgotten');
  assert.equal(written.claim('c'), true);
});
