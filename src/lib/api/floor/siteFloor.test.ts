import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWrittenFloorKeys, FLOOR_AGE_READ_BUDGET_MS, FLOOR_COPY_MAX_AGE_MS, floorKey } from './siteFloor.ts';
import { fakeBucket, floorHarness, type FakeBucket } from './testSupport.ts';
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
// value. The version in the key fixes the site, so a key this process wrote is not written again until it comes due
// (TPL-COST-2, below), not once per refill. Each request builds its own floor, so the record is the process's,
// shared by every floor (`../client.ts` floorKeysWritten).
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

test('B3 the record is bounded: past its limit the oldest key is forgotten (one more age read), never unbounded', () => {
  const written = createWrittenFloorKeys(2);
  assert.equal(written.claim('a', 0), false);
  assert.equal(written.claim('b', 0), false);
  assert.equal(written.claim('a', 0), true);
  assert.equal(written.claim('c', 0), false);
  assert.equal(written.claim('a', 0), false, 'the oldest was forgotten');
  assert.equal(written.claim('c', 0), true);
});

test('TPL-COST-2 the record stays bounded: a key that came due is the newest again, a forgotten one is not brought back', () => {
  const written = createWrittenFloorKeys(2);
  written.claim('a', 0);
  written.claim('b', 0);
  written.defer('b', 2 * FLOOR_COPY_MAX_AGE_MS);
  assert.equal(written.claim('a', FLOOR_COPY_MAX_AGE_MS), false, 'due again');
  assert.equal(written.claim('c', FLOOR_COPY_MAX_AGE_MS), false, 'forgets b, the oldest');
  assert.equal(written.claim('a', FLOOR_COPY_MAX_AGE_MS), true, 'a went back in as the newest');
  written.defer('b', 2 * FLOOR_COPY_MAX_AGE_MS);
  assert.equal(written.claim('b', FLOOR_COPY_MAX_AGE_MS), false, 'a late answer for b did not put it back');
});

// TPL-COST-2: before a key is written, the stored copy's age is read, and only a missing copy or one 12 hours old is
// written again. A harness with its own `written` record is a new server process; the bucket is what they share.
const HOUR = 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 8, 2, 0, 0);
const KEY = `${SITE}/1${MENU}`;

/** A bucket holding MENU's copy, written `ageMs` before T0 (a negative age is a stamp ahead of the clock). */
function bucketWithCopy(ageMs: number): FakeBucket {
  const bucket = fakeBucket();
  bucket.held.set(KEY, '"the stored copy"');
  bucket.writtenAt.set(KEY, T0 - ageMs);
  return bucket;
}

test('TPL-COST-2 ALLOW: a key the store does not hold is written, after one age read', async () => {
  const h = floorHarness({ siteId: SITE });
  await h.floor.keep(MENU, VALUE);
  assert.deepEqual(h.ageReads, [KEY]);
  assert.deepEqual(h.puts, [KEY]);
  assert.equal(h.logs.length, 0, 'a missing copy is not a failure');
});

test('TPL-COST-2 REFUSE: a new process does not write a copy again that is an hour old, or just under 12 hours', async () => {
  for (const ageMs of [HOUR, FLOOR_COPY_MAX_AGE_MS - 1]) {
    const bucket = bucketWithCopy(ageMs);
    const h = floorHarness({ siteId: SITE, bucket, now: T0 });
    await h.floor.keep(MENU, VALUE);
    assert.deepEqual(h.ageReads, [KEY], 'control: the age was read');
    assert.deepEqual(h.puts, [], `${ageMs} ms old`);
    assert.equal(bucket.held.get(KEY), '"the stored copy"');
  }
});

test('TPL-COST-2 ALLOW: a copy 13 hours old, or exactly 12, is written again', async () => {
  for (const ageMs of [13 * HOUR, FLOOR_COPY_MAX_AGE_MS]) {
    const bucket = bucketWithCopy(ageMs);
    const h = floorHarness({ siteId: SITE, bucket, now: T0 });
    await h.floor.keep(MENU, VALUE);
    assert.deepEqual(h.puts, [KEY], `${ageMs} ms old`);
    assert.deepEqual(JSON.parse(bucket.held.get(KEY) ?? 'null'), VALUE);
  }
});

test('TPL-COST-2 ALLOW: an age read that fails, or gives no usable time, still writes; only the failure is logged', async () => {
  const denied = () => Object.assign(new Error('denied'), { name: 'AccessDenied' });
  const rejects = async () => { throw denied(); };
  const throws = () => { throw denied(); };
  for (const storedAt of [rejects, throws]) {
    const h = floorHarness({ siteId: SITE, bucket: bucketWithCopy(HOUR), now: T0, store: { storedAt } });
    await h.floor.keep(MENU, { secretish: 'VALUE-NOT-LOGGED' });
    assert.deepEqual(h.puts, [KEY]);
    const [line] = h.events('site.floor.age_read_failed');
    assert.equal(line.error, 'AccessDenied');
    assert.equal(line.path, '/tenant/collectionObjects');
    assert.equal(h.logs.length, 1);
    assert.doesNotMatch(h.logs[0], /VALUE-NOT-LOGGED|collectionId=menu/);
  }
  const h = floorHarness({ siteId: SITE, bucket: bucketWithCopy(HOUR), now: T0, store: { storedAt: async () => NaN } });
  await h.floor.keep(MENU, VALUE);
  assert.deepEqual(h.puts, [KEY]);
});

test('TPL-COST-2 ALLOW: a skipped key is written once it comes due in the same process, and costs no request before', async () => {
  const clock = { ms: T0 };
  const h = floorHarness({ siteId: SITE, bucket: bucketWithCopy(HOUR), clock });
  await h.floor.keep(MENU, VALUE);
  clock.ms = T0 + 11 * HOUR - 1;
  await h.floor.keep(MENU, VALUE);
  assert.deepEqual(h.puts, [], 'the copy is not 12 hours old yet');
  assert.equal(h.ageReads.length, 1, 'and the refill in between read no age');
  clock.ms = T0 + 11 * HOUR;
  await h.floor.keep(MENU, VALUE);
  await h.floor.keep(MENU, VALUE);
  assert.deepEqual(h.puts, [KEY], 'written once, when the copy turned 12 hours old');
  assert.equal(h.ageReads.length, 2);
});

test('TPL-COST-2 ALLOW: a key this process wrote is due 12 hours after the write landed, and is written again then', async () => {
  const clock = { ms: T0 };
  const bucket = fakeBucket();
  const puts: number[] = [];
  const h = floorHarness({
    siteId: SITE,
    bucket,
    clock,
    store: { put: async (key) => { clock.ms += 30_000; bucket.writtenAt.set(key, clock.ms); puts.push(clock.ms); } },
  });
  await h.floor.keep(MENU, VALUE);
  const landed = T0 + 30_000;
  clock.ms = landed + FLOOR_COPY_MAX_AGE_MS - 1;
  await h.floor.keep(MENU, VALUE);
  assert.equal(h.ageReads.length, 1, 'not due: no request');
  clock.ms = landed + FLOOR_COPY_MAX_AGE_MS;
  await h.floor.keep(MENU, VALUE);
  assert.deepEqual(puts, [landed, landed + FLOOR_COPY_MAX_AGE_MS + 30_000]);
});

test('TPL-COST-2 REFUSE: two refills racing on one key, missing or due, send one age read and one write', async () => {
  for (const bucket of [fakeBucket(), bucketWithCopy(13 * HOUR)]) {
    const written = createWrittenFloorKeys();
    const one = floorHarness({ siteId: SITE, bucket, now: T0, written });
    const two = floorHarness({ siteId: SITE, bucket, now: T0, written });
    await Promise.all([one.floor.keep(MENU, VALUE), two.floor.keep(MENU, VALUE), one.floor.keep(MENU, VALUE)]);
    assert.deepEqual([...one.ageReads, ...two.ageReads], [KEY]);
    assert.deepEqual([...one.puts, ...two.puts], [KEY]);
  }
});

test('TPL-COST-2 ALLOW: a new version is a new key and is written, however young the old version\'s copy is', async () => {
  const bucket = bucketWithCopy(HOUR);
  const h = floorHarness({ siteId: SITE, version: '2', bucket, now: T0 });
  await h.floor.keep(MENU, VALUE);
  assert.deepEqual(h.puts, [`${SITE}/2${MENU}`]);
  assert.equal(bucket.held.get(KEY), '"the stored copy"', 'the old version keeps its copy');
});

test('TPL-COST-2 a copy stamped ahead of the clock: under 12 hours ahead is fresh and due 12 hours from now; more is written', async () => {
  const clock = { ms: T0 };
  const ahead = floorHarness({ siteId: SITE, bucket: bucketWithCopy(-11 * HOUR), clock });
  await ahead.floor.keep(MENU, VALUE);
  assert.deepEqual(ahead.puts, []);
  clock.ms = T0 + 12 * HOUR;
  await ahead.floor.keep(MENU, VALUE);
  assert.equal(ahead.ageReads.length, 2, 'checked again 12 hours on, not 23');
  const far = floorHarness({ siteId: SITE, bucket: bucketWithCopy(-13 * HOUR), now: T0 });
  await far.floor.keep(MENU, VALUE);
  assert.deepEqual(far.puts, [KEY]);
});

test('TPL-COST-2 an age read that never answers is cut after its budget of awake time, never by a freeze, and the key is written', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: T0 });
  const hung = (_key: string, signal: AbortSignal) =>
    new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  const h = floorHarness({ siteId: SITE, bucket: bucketWithCopy(HOUR), now: T0, store: { storedAt: hung } });
  const kept = h.floor.keep(MENU, VALUE);
  const awakeFor = async (ms: number) => {
    for (let at = 0; at < ms; at += 100) t.mock.timers.tick(100);
    await new Promise((done) => setImmediate(done));
  };
  // The process is frozen for an hour, then thaws: the hour is not awake time, so the read keeps its budget.
  t.mock.timers.setTime(T0 + HOUR);
  await awakeFor(FLOOR_AGE_READ_BUDGET_MS / 2);
  assert.deepEqual(h.puts, [], 'the thaw did not cut the read');
  await awakeFor(FLOOR_AGE_READ_BUDGET_MS / 2);
  assert.deepEqual(h.puts, [KEY]);
  assert.equal(h.events('site.floor.age_read_failed')[0]?.error, 'AbortError');
  await kept;
});
