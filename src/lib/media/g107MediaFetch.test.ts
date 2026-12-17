/**
 * Release E, F165 G1-07 (R-F165): the share-card proxy fetched any address the
 * site data held (`mediaOnly: false`) and followed any redirect
 * (`redirect: 'follow'`), so a stored link could make the server fetch another
 * host. Now the OG proxy is media-only, and a redirect is followed only to a
 * Vivreal media host (the stable `client.vivreal.io/media` link answers 302 to
 * its signed `media.vivreal.io` address, which must keep working), at most two
 * hops, each fetched with `redirect: 'manual'`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { proxyImage } from './stableImage.ts';
import { stripComments } from '../source/stripComments.ts';

const STABLE = 'https://client.vivreal.io/media?bucket=b&key=og.png';
const SIGNED = 'https://media.vivreal.io/og.png?Expires=1&Signature=s&Key-Pair-Id=k';
const OPTS = { cacheControl: 'public, max-age=60', mediaOnly: true, oversize: 'none' as const };
const png = () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/png' } });
const redirectTo = (location: string) => new Response(null, { status: 302, headers: { location } });

/** A fetch that answers by URL and records each call with its redirect mode. */
function routes(map: Record<string, () => Response>) {
  const calls: Array<{ url: string; redirect: string | undefined }> = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, redirect: init?.redirect });
    const answer = map[url];
    if (!answer) throw new Error(`unexpected fetch: ${url}`);
    return answer();
  }) as typeof fetch; // the stub implements only the call shape the module uses
  return { impl, calls };
}

test('G1-07 ALLOW: the stable media link is followed to its signed media address, every hop manual', async () => {
  const { impl, calls } = routes({ [STABLE]: () => redirectTo(SIGNED), [SIGNED]: png });
  const res = await proxyImage(STABLE, { ...OPTS, fetchImpl: impl });
  assert.ok(res, 'the picture is served');
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [{ url: STABLE, redirect: 'manual' }, { url: SIGNED, redirect: 'manual' }]);
});

test('G1-07 REFUSE: a redirect off the media hosts is never followed', async () => {
  for (const location of ['https://evil.example/x.png', 'http://media.vivreal.io/og.png', 'https://media.vivreal.io:8443/og.png', 'http://169.254.169.254/latest/meta-data/']) {
    const { impl, calls } = routes({ [STABLE]: () => redirectTo(location) });
    assert.equal(await proxyImage(STABLE, { ...OPTS, fetchImpl: impl }), null, location);
    assert.equal(calls.length, 1, `${location} not fetched`);
  }
});

test('G1-07 REFUSE: a redirect chain longer than two hops stops, and a non-media start is never fetched', async () => {
  const hop = (n: number) => `https://media.vivreal.io/hop${n}.png`;
  const { impl, calls } = routes({ [STABLE]: () => redirectTo(hop(1)), [hop(1)]: () => redirectTo(hop(2)), [hop(2)]: () => redirectTo(hop(3)), [hop(3)]: png });
  assert.equal(await proxyImage(STABLE, { ...OPTS, fetchImpl: impl }), null);
  assert.equal(calls.length, 3, 'the start and two hops, never the third');
  const none = routes({});
  assert.equal(await proxyImage('https://evil.example/og.png', { ...OPTS, fetchImpl: none.impl }), null);
  assert.equal(none.calls.length, 0);
});

test('G1-07 wiring: the share-card proxy is media-only', () => {
  const og = stripComments(readFileSync(new URL('../og/ogCardRender.tsx', import.meta.url), 'utf8'));
  assert.ok(og.includes("return proxyImage(signedUrl, { cacheControl: OG_CACHE_CONTROL, mediaOnly: true, oversize: 'none' });"));
  const media = stripComments(readFileSync(new URL('./stableImage.ts', import.meta.url), 'utf8'));
  assert.doesNotMatch(media, /redirect: 'follow'/);
});
