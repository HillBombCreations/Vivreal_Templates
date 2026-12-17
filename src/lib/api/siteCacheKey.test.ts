import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contentReadPath, dataCacheKey, siteReadKey } from './siteCacheKey.ts';
import { createFailureMemo, readWithFailureMemo } from './failureMemo.ts';

// Release E (hosting design 6.3): the data cache, the failure memo and the in-flight join keyed by site. Each
// ALLOW sits beside its REFUSE on the same mechanism.

const A = 'a01'.padStart(24, '0');
const B = 'b01'.padStart(24, '0');
const INSTAGRAM = '/tenant/integrationObjects?type=instagram';

test('ALLOW: the same site, version and path share one data cache entry', () => {
  assert.deepEqual(dataCacheKey(A, '1', INSTAGRAM), dataCacheKey(A, '1', INSTAGRAM));
  assert.deepEqual(dataCacheKey(A, '1', INSTAGRAM), ['vr-client-api', A, '1', INSTAGRAM]);
});

test('REFUSE: two sites reading the same path (an integration read names no site) never share an entry; nor two versions', () => {
  assert.notDeepEqual(dataCacheKey(A, '1', INSTAGRAM), dataCacheKey(B, '1', INSTAGRAM));
  assert.notDeepEqual(dataCacheKey(A, '1', INSTAGRAM), dataCacheKey(A, '2', INSTAGRAM));
  assert.notEqual(siteReadKey(A, INSTAGRAM), siteReadKey(B, INSTAGRAM));
});

test('F453-TPL-1 REFUSE: site A\'s repeated failures pause A\'s read and never B\'s; ALLOW: A\'s own next read is paused', async () => {
  const memo = createFailureMemo({ now: () => 1_000 });
  let upstream = 0;
  const failing = async () => {
    upstream += 1;
    throw new Error('upstream down for A');
  };
  for (let i = 0; i < 2; i += 1) {
    await readWithFailureMemo(memo, siteReadKey(A, INSTAGRAM), failing, 'fallback', () => 'fallback');
  }
  assert.equal(memo.hasRecentFailure(siteReadKey(A, INSTAGRAM)), true);
  assert.equal(memo.hasRecentFailure(siteReadKey(B, INSTAGRAM)), false);
  const before = upstream;
  assert.equal(await readWithFailureMemo(memo, siteReadKey(A, INSTAGRAM), failing, 'fallback', () => 'fallback'), 'fallback');
  assert.equal(upstream, before, 'A paused: no upstream call');
  assert.equal(await readWithFailureMemo(memo, siteReadKey(B, INSTAGRAM), async () => 'B content', 'fallback', () => 'fallback'), 'B content');
});

test('REFUSE: a read of site B never joins site A\'s read in flight; ALLOW: a second read of A joins it', async () => {
  const memo = createFailureMemo();
  let releaseA: (v: string) => void = () => {};
  let aCalls = 0;
  const readA = () => {
    aCalls += 1;
    return new Promise<string>((resolve) => {
      releaseA = resolve;
    });
  };
  const first = readWithFailureMemo(memo, siteReadKey(A, INSTAGRAM), readA, 'fallback', () => 'fallback');
  const joined = readWithFailureMemo(memo, siteReadKey(A, INSTAGRAM), readA, 'fallback', () => 'fallback');
  const b = await readWithFailureMemo(memo, siteReadKey(B, INSTAGRAM), async () => 'B content', 'fallback', () => 'fallback');
  releaseA('A content');
  assert.equal(await first, 'A content');
  assert.equal(await joined, 'A content');
  assert.equal(aCalls, 1);
  assert.equal(b, 'B content');
});

test('client.ts keys the data cache and the memo through siteCacheKey (it cannot load under node --test, so its source is read)', () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'client.ts'), 'utf8');
  assert.match(src, /async \(\) => readAndKeep\(contentReadPath\(path, version\)\),\s*\/\/[^\n]*\n\s*dataCacheKey\(siteId, version, path\),/);
  assert.match(src, /path: siteReadKey\(siteId, /);
  // REFUSE: the path-alone key is gone.
  assert.doesNotMatch(src, /\['vr-client-api', path\]/);
});

test('plan 7.2 ALLOW: every content read carries v=<the site version> as an ISO instant', () => {
  const v = String(Date.parse('2026-12-01T10:00:00.000Z'));
  assert.equal(contentReadPath('/tenant/siteDetails?siteId=x', v), '/tenant/siteDetails?siteId=x&v=2026-12-01T10%3A00%3A00.000Z');
  assert.equal(contentReadPath('/tenant/collectionObjects?collectionId=c', v), '/tenant/collectionObjects?collectionId=c&v=2026-12-01T10%3A00%3A00.000Z');
  assert.equal(contentReadPath('/tenant/integrationObjects?type=instagram', v), '/tenant/integrationObjects?type=instagram&v=2026-12-01T10%3A00%3A00.000Z');
});

test('plan 7.2 REFUSE: no v on another route, none twice, none for a site with no version', () => {
  const v = String(Date.parse('2026-12-01T10:00:00.000Z'));
  assert.equal(contentReadPath('/tenant/siteVersion?siteId=x', v), '/tenant/siteVersion?siteId=x');
  assert.equal(contentReadPath('/tenant/siteDetails?siteId=x&v=2026-01-01T00:00:00.000Z', v), '/tenant/siteDetails?siteId=x&v=2026-01-01T00:00:00.000Z');
  assert.equal(contentReadPath('/tenant/siteDetails?siteId=x', '0'), '/tenant/siteDetails?siteId=x');
  assert.equal(contentReadPath('/tenant/siteDetails?siteId=x', 'abc'), '/tenant/siteDetails?siteId=x');
});
