import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { meterConfigForSite } from './siteMeter.ts';
import { createSpikeResolver } from './resolverCore.ts';
import { internalTokenForRequest, meterConfigFor } from '../api/internalTokenCore.ts';
import { getEdgeSiteMap, __resetEdgeSiteMapCacheForTests } from '../edgeSiteMap.ts';

// R-SPIKE-SERVER T7: the internal-meter token per site, minted with the resolved site's derived
// key, never a process value. Each ALLOW sits beside its REFUSE on the same mechanism.

const id = (suffix: string) => suffix.padStart(24, '0');
const SITE_A = id('a1');
const SITE_NOKEY = id('a2');
const GROUP_A = id('b1');
const GROUP_NOKEY = id('b2');
const KEY_A = 'a7'.repeat(32);
const PROCESS_KEY = 'e9'.repeat(32);
const PROCESS_GROUP = id('e9');
const READ = `/tenant/siteDetails?siteId=${SITE_A}`;

function resolverWith(opts: { credsFail?: boolean } = {}) {
  return createSpikeResolver({
    readHostMap: async () => ({ v: 1, hosts: {} }),
    readCredentials: async () => {
      if (opts.credsFail) throw new Error('credentials refused by the test');
      return {
        [SITE_A]: { apiKey: 'meter-test-key-a', internalMeterKey: KEY_A, groupID: GROUP_A },
        [SITE_NOKEY]: { apiKey: 'meter-test-key-b', internalMeterKey: null, groupID: GROUP_NOKEY },
      };
    },
    readSiteVersion: async () => null,
    now: () => 0,
    log: () => {},
  });
}

/** The group a token names, and whether its signature is `key`'s. */
function readToken(token: string, key: string): { group: string; signedBy: boolean } {
  const [, b64, sig] = token.split('.');
  const payload = Buffer.from(b64.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  return { group: payload.split(':')[0], signedBy: createHmac('sha256', key).update(payload).digest('hex') === sig };
}

beforeEach(() => {
  process.env.INTERNAL_METER_KEY = PROCESS_KEY;
  process.env.INTERNAL_METER_GROUP_ID = PROCESS_GROUP;
});

test("ALLOW: a site's render read mints with that site's own key and group", async () => {
  const config = await meterConfigForSite(resolverWith(), SITE_A);
  assert.deepEqual(config, { key: KEY_A, groupID: GROUP_A });
  const token = await internalTokenForRequest(config, READ, 'GET', Date.now());
  assert.ok(token);
  const read = readToken(token, KEY_A);
  assert.equal(read.group, GROUP_A);
  assert.equal(read.signedBy, true);
});

test('REFUSE: the process values are never used, even when set: a site with no key mints nothing, as does no site or unreadable credentials', async () => {
  assert.equal(await meterConfigForSite(resolverWith(), SITE_NOKEY), null);
  assert.equal(await meterConfigForSite(resolverWith(), id('ff')), null);
  assert.equal(await meterConfigForSite(resolverWith(), ''), null);
  assert.equal(await meterConfigForSite(resolverWith({ credsFail: true }), SITE_A), null);
  const token = await internalTokenForRequest(await meterConfigForSite(resolverWith(), SITE_A), READ, 'GET', Date.now());
  assert.equal(readToken(token ?? '..', PROCESS_KEY).signedBy, false, 'never signed with the process key');
  assert.equal(meterConfigFor({ internalMeterKey: 'not-a-derived-key', groupID: GROUP_A }), null, 'a malformed key mints nothing');
});

test("the edge map's own read: ALLOW with the site's config it carries that site's token; REFUSE with none it carries none, process values set", async () => {
  delete process.env.VIVREAL_SPIKE_FIXTURES;
  __resetEdgeSiteMapCacheForTests();
  const seen: Array<string | null> = [];
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    seen.push(new Headers(init?.headers).get('x-vivreal-internal'));
    return new Response(JSON.stringify({ success: true, data: { pages: [] } }), { status: 200 });
  }) as typeof fetch; // the stub implements only the call shape the edge map uses
  await getEdgeSiteMap({ siteId: SITE_A, apiKey: 'meter-test-key-a', meter: { key: KEY_A, groupID: GROUP_A } });
  await getEdgeSiteMap({ siteId: SITE_NOKEY, apiKey: 'meter-test-key-b' });
  assert.equal(seen.length, 2);
  assert.ok(seen[0]);
  assert.equal(readToken(seen[0], KEY_A).group, GROUP_A);
  assert.equal(readToken(seen[0], KEY_A).signedBy, true);
  assert.equal(seen[1], null);
});

test('no minter reads the process env any more (sources read, with a control that the pattern matches)', () => {
  const lib = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const PROCESS_READ = /readInternalMeterConfig\(process\.env\)|process\.env\.INTERNAL_METER/;
  for (const rel of ['api/internalToken.ts', 'edgeSiteMap.ts', 'api/client.ts']) {
    assert.doesNotMatch(fs.readFileSync(path.join(lib, rel), 'utf8'), PROCESS_READ, rel);
  }
  assert.match('const CONFIG = readInternalMeterConfig(process.env);', PROCESS_READ);
  assert.match(fs.readFileSync(path.join(lib, 'api/client.ts'), 'utf8'), /const resolver = getSpikeResolver\(\);\s*const meter = await meterConfigForSite\(resolver, siteId\);/);
});
