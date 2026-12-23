import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { register } from 'node:module';
import type { AddressInfo } from 'node:net';
import { createSiteFloor, createWrittenFloorKeys, FLOOR_COPY_MAX_AGE_MS, type FloorStore } from '../api/floor/siteFloor.ts';
import { collectionObjectsPath } from '../api/readPaths.ts';

/**
 * TPL-COST-2: the REAL floor store and the REAL S3 client, against an in-memory bucket served on this
 * machine. What a fake store cannot prove: which error a HEAD of a missing key raises, that a HEAD asks
 * for the same object the PUT wrote (a floor key holds `?` and `&`), and that the signal cuts a hung HEAD.
 */

// `server-only` exists to fail a client bundle; plain Node has nothing to resolve it to.
const NO_SERVER_ONLY = `export async function resolve(specifier, context, next) {
  return specifier === 'server-only' ? { url: 'data:text/javascript,', shortCircuit: true } : next(specifier, context);
}`;
register(`data:text/javascript,${encodeURIComponent(NO_SERVER_ONLY)}`);

const SITE = 'd4'.repeat(12);
const MENU = collectionObjectsPath('menu', { limit: 100 });
const VALUE = { items: [{ _id: 'i1' }], totalCount: 1 };

/** The bucket: each object's last write, by the path the client asked for. */
const objects = new Map<string, Date>();
const calls: string[] = [];
let answer: 'normal' | 'denied' | 'hang' = 'normal';

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url ?? '/', 'http://bucket.test');
  calls.push(req.method ?? '');
  if (answer === 'hang') return;
  if (answer === 'denied') {
    res.statusCode = 403;
  } else if (req.method === 'PUT') {
    objects.set(pathname, new Date());
  } else {
    const writtenAt = objects.get(pathname);
    if (writtenAt) res.setHeader('Last-Modified', writtenAt.toUTCString());
    else res.statusCode = 404;
  }
  req.resume();
  res.end();
});

let store: FloorStore;

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  // Cast: a listening TCP server's address is an AddressInfo.
  process.env.AWS_ENDPOINT_URL_S3 = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.AWS_REGION = 'us-east-1';
  process.env.VIVREAL_FLOOR_BUCKET = 'floor-under-test';
  const { getFloorStore } = await import('./floorStore.ts');
  const real = getFloorStore();
  assert.ok(real, 'a floor store with a bucket named');
  store = real;
});

after(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  objects.clear();
  calls.length = 0;
  answer = 'normal';
});

const never = new AbortController().signal;

/** One server process's keep of MENU over the real store: a fresh record of due keys. */
async function keepInNewProcess(): Promise<string[]> {
  const logs: string[] = [];
  const floor = createSiteFloor({ store, written: createWrittenFloorKeys(), siteId: SITE, version: '7', now: Date.now, log: (l) => logs.push(l), report: () => {} });
  await floor.keep(MENU, VALUE);
  return logs;
}

test('TPL-COST-2 ALLOW: a missing key is a miss (null), not a failure, and is written', async () => {
  assert.equal(await store.storedAt('no/such/key', never), null);
  calls.length = 0;
  assert.deepEqual(await keepInNewProcess(), [], 'nothing logged');
  assert.deepEqual(calls, ['HEAD', 'PUT']);
  assert.equal(objects.size, 1);
});

test('TPL-COST-2 REFUSE: the next process finds the copy the first one wrote and does not write it again', async () => {
  await keepInNewProcess();
  calls.length = 0;
  await keepInNewProcess();
  assert.deepEqual(calls, ['HEAD']);
});

test('TPL-COST-2 ALLOW: a copy past its 12 hours is written again', async () => {
  await keepInNewProcess();
  for (const key of objects.keys()) objects.set(key, new Date(Date.now() - FLOOR_COPY_MAX_AGE_MS - 60_000));
  calls.length = 0;
  await keepInNewProcess();
  assert.deepEqual(calls, ['HEAD', 'PUT']);
});

test('TPL-COST-2 REFUSE: a refused HEAD rejects (it is not a miss), and so does one its signal cuts', { timeout: 5_000 }, async () => {
  answer = 'denied';
  await assert.rejects(store.storedAt('any/key', never));
  answer = 'hang';
  const cut = new AbortController();
  const pending = store.storedAt('any/key', cut.signal);
  setTimeout(() => cut.abort(), 50);
  await assert.rejects(pending, { name: 'AbortError' });
});
