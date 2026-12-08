import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSiteParams,
  readSiteHeaders,
  withSiteHeaders,
  SITE_ID_HEADER,
  SITE_VERSION_HEADER,
  SITE_HOST_HEADER,
} from './siteContextCore.ts';
import { currentSite, currentSiteId, currentApiKey, boundSiteIdForTags } from './currentSite.ts';

// Release E (hosting design 6.3): the one site context. Each ALLOW sits beside its REFUSE on the same mechanism.

const SITE = 'ab'.repeat(12);
const OTHER = 'cd'.repeat(12);

test('ALLOW: /sr/[site]/[v] params with a 24 hex site id and a digit version bind a site', () => {
  assert.deepEqual(parseSiteParams({ site: SITE.toUpperCase(), v: '1796119200000' }), { siteId: SITE, version: '1796119200000', host: null });
});

test('REFUSE: params that are not a site bind nothing (the page answers 404)', () => {
  for (const params of [{ site: 'abc', v: '1' }, { site: SITE, v: '' }, { site: SITE, v: '12a' }, { site: SITE }, {}, null, { site: ['x'], v: '1' }]) {
    assert.equal(parseSiteParams(params as never), null, JSON.stringify(params)); // malformed on purpose
  }
});

test('ALLOW: the three middleware headers give a root or API route its site', () => {
  const h = new Headers({ [SITE_ID_HEADER]: SITE, [SITE_VERSION_HEADER]: '0', [SITE_HOST_HEADER]: 'Bakery-A.example.test' });
  assert.deepEqual(readSiteHeaders(h), { siteId: SITE, version: '0', host: 'bakery-a.example.test' });
});

test('REFUSE: a missing or malformed header gives no site at all', () => {
  assert.equal(readSiteHeaders(new Headers()), null);
  assert.equal(readSiteHeaders(new Headers({ [SITE_ID_HEADER]: SITE, [SITE_VERSION_HEADER]: '0' })), null);
  assert.equal(readSiteHeaders(new Headers({ [SITE_ID_HEADER]: 'nope', [SITE_VERSION_HEADER]: '0', [SITE_HOST_HEADER]: 'a.example.test' })), null);
  assert.equal(readSiteHeaders(new Headers({ [SITE_ID_HEADER]: SITE, [SITE_VERSION_HEADER]: 'x', [SITE_HOST_HEADER]: 'a.example.test' })), null);
});

test("REFUSE: a visitor's own copy of a site header never survives the middleware; ALLOW: the resolved site is set", () => {
  const incoming = new Headers({ [SITE_ID_HEADER]: OTHER, [SITE_VERSION_HEADER]: '9', [SITE_HOST_HEADER]: 'evil.example.test', accept: 'text/html' });
  const none = withSiteHeaders(incoming, null);
  assert.equal(none.get(SITE_ID_HEADER), null);
  assert.equal(none.get(SITE_VERSION_HEADER), null);
  assert.equal(none.get(SITE_HOST_HEADER), null);
  assert.equal(none.get('accept'), 'text/html');
  const set = withSiteHeaders(incoming, { siteId: SITE, version: '5', host: 'bakery-a.example.test' });
  assert.deepEqual(readSiteHeaders(set), { siteId: SITE, version: '5', host: 'bakery-a.example.test' });
});

test('REFUSE: outside a request there is no site, even with SITE_ID and API_KEY in the process environment', async (t) => {
  const saved = { SITE_ID: process.env.SITE_ID, API_KEY: process.env.API_KEY };
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  process.env.SITE_ID = SITE;
  process.env.API_KEY = 'a-process-key-that-must-never-be-used';
  assert.equal(await currentSite(), null);
  assert.equal(await currentSiteId(), '');
  assert.equal(await currentApiKey(), '');
  assert.equal(boundSiteIdForTags(), '');
});
