/**
 * F698 (release D, T-6, T-698-6): the ISR build check's seed verdicts, fed
 * planted manifests, metas and build logs, so a PASS can fail. Namespace import,
 * exports asserted first.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as check from './isr-build-check.mjs';

const MANIFEST = { routes: { '/': { initialRevalidateSeconds: 300 }, '/about': { initialRevalidateSeconds: 300 }, '/_not-found': { initialRevalidateSeconds: false } } };
const STAMP = Date.UTC(2026, 11, 1, 6, 0, 0);
const LOG = `build seeds: dated 2 of 2 stored pages at ${new Date(STAMP).toISOString()}`;
const metas = (over = {}) => (route) => ({ '/': { routeCacheLastModified: STAMP }, '/about': { routeCacheLastModified: STAMP }, '/_not-found': {}, ...over })[route] ?? null;

test('T-698-6 ALLOW: every listed seed carries the logged stamp, /_not-found none; the OFF pass stamps nothing', () => {
  assert.equal(typeof check.checkSeedStamps, 'function', 'checkSeedStamps is exported');
  assert.deepEqual(check.checkSeedStamps(MANIFEST, metas(), LOG, { off: false }), { failures: [], stampMs: STAMP });
  const off = check.checkSeedStamps(MANIFEST, metas({ '/': {}, '/about': {} }), 'build seeds: OFF by VIVREAL_SEED_DATING', { off: true });
  assert.deepEqual(off.failures, []);
});

test('T-698-6 REFUSE: an unstamped seed, a stamped /_not-found, no dated line, or a stamp with the switch off each fail', () => {
  assert.equal(typeof check.checkSeedStamps, 'function', 'checkSeedStamps is exported');
  assert.match(check.checkSeedStamps(MANIFEST, metas({ '/about': {} }), LOG, { off: false }).failures.join(' '), /\/about is not stamped/);
  assert.match(check.checkSeedStamps(MANIFEST, metas({ '/_not-found': { routeCacheLastModified: STAMP } }), LOG, { off: false }).failures.join(' '), /_not-found \(false\) was stamped/);
  assert.match(check.checkSeedStamps(MANIFEST, metas(), 'no line', { off: false }).failures.join(' '), /no "build seeds: dated" line/);
  assert.match(check.checkSeedStamps(MANIFEST, metas(), 'build seeds: OFF by VIVREAL_SEED_DATING', { off: true }).failures.join(' '), /stamped with seed dating off/);
});

test('T-698-6: gate off stores nothing at a number, so 0 of 0 passes; gate on, 0 of 0 fails', () => {
  const empty = { routes: { '/_not-found': { initialRevalidateSeconds: false } } };
  const log0 = `build seeds: dated 0 of 0 stored pages at ${new Date(STAMP).toISOString()}`;
  assert.deepEqual(check.checkSeedStamps(empty, () => null, log0, { off: false, gateOn: false }).failures, []);
  assert.match(check.checkSeedStamps(empty, () => null, log0, { off: false, gateOn: true }).failures.join(' '), /dated 0 of 0/);
});

test('brief note 1: above 240 s from the stamp to the first read the window phases are VOID', () => {
  assert.equal(typeof check.seedGapVerdict, 'function', 'seedGapVerdict is exported');
  assert.equal(check.SEED_GAP_VOID_SECONDS, 240);
  assert.deepEqual(check.seedGapVerdict(STAMP, STAMP + 200_000), { gapSeconds: 200, void: false });
  assert.deepEqual(check.seedGapVerdict(STAMP, STAMP + 241_000), { gapSeconds: 241, void: true });
  assert.deepEqual(check.seedGapVerdict(null, STAMP), { gapSeconds: null, void: false });
});
