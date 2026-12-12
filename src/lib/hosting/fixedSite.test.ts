// Release E hosting design 6.3 / 6.12: the fixed site for the two front-door builds, and the build-time mode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readFixedSite } from './fixedSite.ts';
import { readSiteMode, SiteModeError } from './siteMode.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SITE = 'c01'.padStart(24, '0');
const ENV = { SITE_ID: SITE, API_KEY: 'key-made-up-0003', INTERNAL_METER_KEY: 'e'.repeat(64), INTERNAL_METER_GROUP_ID: 'c0c'.padStart(24, '0') };

test('ALLOW: in fixed mode the build serves its one site from the four values it holds', () => {
  assert.deepEqual(readFixedSite('fixed', ENV), {
    siteId: SITE,
    apiKey: 'key-made-up-0003',
    meter: { key: 'e'.repeat(64), groupID: 'c0c'.padStart(24, '0') },
  });
});

test('REFUSE: in shared mode the fixed module returns nothing even when the variables are set; a fixed build missing them serves none', () => {
  assert.equal(readFixedSite('shared', ENV), null);
  assert.equal(readFixedSite('fixed', { ...ENV, SITE_ID: 'not-a-site' }), null);
  assert.equal(readFixedSite('fixed', { ...ENV, API_KEY: '' }), null);
});

test('ALLOW unset or fixed; REFUSE any other mode value (the build fails)', () => {
  assert.equal(readSiteMode(undefined), 'shared');
  assert.equal(readSiteMode(''), 'shared');
  assert.equal(readSiteMode('fixed'), 'fixed');
  for (const bad of ['Fixed', 'shared', 'dual', ' fixed']) assert.throws(() => readSiteMode(bad), SiteModeError);
});

test('the mode is baked in at build: next.config.ts inlines VIVREAL_SITE_MODE through env, read by readSiteMode', () => {
  const config = readFileSync(path.join(ROOT, 'next.config.ts'), 'utf8');
  assert.match(config, /const siteMode = readSiteMode\(process\.env\.VIVREAL_SITE_MODE\);/);
  assert.match(config, /VIVREAL_SITE_MODE: siteMode === "fixed" \? "fixed" : ""/);
});
