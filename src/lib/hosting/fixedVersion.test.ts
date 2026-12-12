// Release E hosting 6.3: the front-door builds' version (5 s, 15 min last known, then 0).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFixedSiteReader, FIXED_VERSION_LAST_KNOWN_MS, FIXED_VERSION_TTL_MS } from './fixedVersion.ts';

const SITE = 'c01'.padStart(24, '0');
const V1 = '2026-12-01T10:00:00.000Z';

function reader(answer: () => Promise<string | null>, site: { siteId: string; apiKey: string } | null = { siteId: SITE, apiKey: 'k-made-up' }) {
  let clock = 0;
  let reads = 0;
  const read = createFixedSiteReader({
    site: () => site,
    readVersion: async () => ((reads += 1), answer()),
    now: () => clock,
    log: () => {},
  });
  return { read, advance: (ms: number) => (clock += ms), reads: () => reads };
}

test('ALLOW: the fixed site with its version token, read at most every 5 s', async () => {
  const r = reader(async () => V1);
  assert.deepEqual(await r.read(), { siteId: SITE, version: String(Date.parse(V1)), host: 'fixed.site.invalid' });
  await r.read();
  assert.equal(r.reads(), 1);
  r.advance(FIXED_VERSION_TTL_MS);
  await r.read();
  assert.equal(r.reads(), 2);
});

test('REFUSE: a failed read keeps the last good version at most 15 minutes, then 0; no site, no answer', async () => {
  let fail = false;
  const r = reader(async () => {
    if (fail) throw new Error('down');
    return V1;
  });
  await r.read();
  fail = true;
  r.advance(FIXED_VERSION_TTL_MS);
  assert.equal((await r.read())?.version, String(Date.parse(V1)));
  r.advance(FIXED_VERSION_LAST_KNOWN_MS);
  assert.equal((await r.read())?.version, '0');
  assert.equal(await reader(async () => V1, null).read(), null);
});
