// Release E hosting, isolation boundary 6 (design 6.6): one site's render never sends another site's key. Proven on
// the real per-request binding: `bindSiteFromParams` and `currentApiKey` of ./currentSite.ts, keyed by Next's own
// work store, run inside two interleaved `workAsyncStorage.run` renders on one process. Only `credentialsFor` (the
// resolver's answer) is replaced; the binding, its process-wide map and its read are the code the server runs.
// src/lib/hosting/isolation.test.ts names this test, so removing it fails that file too. Every id and key is invented.
//
// ./currentSite.ts loads the work store by its bare name, which the bundler resolves and plain Node cannot (Next has
// no exports map). The resolve hook below maps that one name to its `.js` file, the module this test loads too, so
// the binding runs here on the same store instance a request would use. Next's async storage reads
// `globalThis.AsyncLocalStorage`, which the server sets and plain Node does not, so it is set before Next loads
// (static imports would be hoisted above this, hence the dynamic imports).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { register } from 'node:module';
import type { WorkStore } from 'next/dist/server/app-render/work-async-storage.external';

const WORK_STORE = 'next/dist/server/app-render/work-async-storage.external';
// `as unknown as`: a Node lib declares no `AsyncLocalStorage` on `globalThis`; Next puts it there at runtime.
const globalWithAls = globalThis as unknown as { AsyncLocalStorage?: typeof AsyncLocalStorage };
globalWithAls.AsyncLocalStorage ??= AsyncLocalStorage;
register(
  `data:text/javascript,${encodeURIComponent(
    `export async function resolve(s, c, next) { return next(s === ${JSON.stringify(WORK_STORE)} ? ${JSON.stringify(`${WORK_STORE}.js`)} : s, c); }`,
  )}`,
);

const { workAsyncStorage } = await import(`${WORK_STORE}.js`);
const { bindSiteFromParams, boundSiteIdForTags, currentApiKey, siteSource } = await import('./currentSite.ts');

const SITE_A = 'a1'.repeat(12);
const SITE_B = 'b2'.repeat(12);
const KEY_A = 'key-a-invented-0001';
const KEY_B = 'key-b-invented-0002';
const KEYS: Record<string, string> = { [SITE_A]: KEY_A, [SITE_B]: KEY_B };

/** A work store as a render creates one; the binding only uses it as a key. */
// `as unknown as`: WorkStore declares about 30 fields a real render fills; the binding reads none of them.
const workStore = (route: string) => ({ route }) as unknown as WorkStore;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One render: waits `startMs`, binds `site` from its params (unless null), then reads the key after each delay. */
function render(site: string | null, startMs: number, delays: number[]): Promise<{ tag: string; sent: string[] }> {
  return workAsyncStorage.run(workStore('/sr/[site]/[v]'), async () => {
    await sleep(startMs);
    if (site) assert.equal((await bindSiteFromParams({ site, v: '1' }))?.siteId, site);
    const tag = boundSiteIdForTags();
    const sent: string[] = [];
    for (const ms of delays) {
      await sleep(ms);
      sent.push(await currentApiKey());
    }
    return { tag, sent };
  });
}

test("boundary 6 ALLOW and REFUSE: two renders interleaved on one server each send only their own site's key, through the real binding", async (t) => {
  t.mock.method(siteSource, 'credentialsFor', async (siteId: string) =>
    KEYS[siteId] ? { groupID: `group-of-${siteId}`, apiKey: KEYS[siteId], internalMeterKey: null } : null,
  );
  // B binds after A has bound and before A's reads, and A binds before B's: whichever binding is shared, one fails.
  const [a, b, unbound] = await Promise.all([render(SITE_A, 0, [6, 0, 6]), render(SITE_B, 3, [0, 6, 0]), render(null, 1, [2, 6, 2])]);
  // Positive control: the work store really loaded, so the binding ran (a missing store binds nothing and reads '').
  assert.equal(a.tag, SITE_A);
  assert.equal(b.tag, SITE_B);
  assert.deepEqual(a.sent, [KEY_A, KEY_A, KEY_A]);
  assert.deepEqual(b.sent, [KEY_B, KEY_B, KEY_B]);
  // A render that has not bound its site sends no key, never the last site another render bound.
  assert.deepEqual(unbound.sent, ['', '', '']);
  assert.equal(unbound.tag, '');
});

test('boundary 6 REFUSE: outside a render (no work store) a bind holds nothing, so no key is sent', async (t) => {
  t.mock.method(siteSource, 'credentialsFor', async (siteId: string) =>
    KEYS[siteId] ? { groupID: `group-of-${siteId}`, apiKey: KEYS[siteId], internalMeterKey: null } : null,
  );
  assert.equal((await bindSiteFromParams({ site: SITE_A, v: '1' }))?.siteId, SITE_A);
  assert.equal(await currentApiKey(), '');
  assert.equal(boundSiteIdForTags(), '');
});
