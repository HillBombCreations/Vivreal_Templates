/**
 * Release E, F842 (UPG-VC, the visitor count fixed), Templates' half: the
 * beacon is not sent from a hosting platform address no visitor is given, nor
 * for the owner's own browser, on every site. Analytics drops the same whole
 * beacons at ingest (R-F841 4.4); the app opens a site with `?vr_internal=1` to
 * mark the owner's browser (the portal's half).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as policy from './beaconPolicy.ts';
import { stripComments } from './source/stripComments.ts';

const CUSTOMER = { siteId: 'customer-site-id', vivrealOwnSite: false, hostname: 'cobaltcrumb.com', referrer: '', cookie: '', search: '' };

test('F842 ALLOW: a visitor on the site\'s own address, a subdomain or a custom domain, is counted', () => {
  for (const hostname of ['cobaltcrumb.com', 'www.cobaltcrumb.com', 'cobalt.vivreal.io', 'amplifyapp.com.example.org']) {
    assert.equal(policy.shouldSendBeacon({ ...CUSTOMER, hostname }), true, hostname);
  }
  assert.equal(policy.shouldSendBeacon({ ...CUSTOMER, search: '?utm_source=ig&vr_internal=0' }), true, 'only the marker value 1 marks');
});

test('F842 REFUSE: a platform address no visitor is given sends nothing', () => {
  for (const hostname of ['main.d1abc2def3.amplifyapp.com', 'D1ABC.AMPLIFYAPP.COM', 'd111111abcdef8.cloudfront.net', 'abc123.lambda-url.us-east-1.on.aws']) {
    assert.equal(policy.shouldSendBeacon({ ...CUSTOMER, hostname }), false, hostname);
  }
});

test("F842 REFUSE: the owner's browser, by its cookie or by the app's marker link, sends nothing on a customer site", () => {
  assert.equal(policy.shouldSendBeacon({ ...CUSTOMER, cookie: 'a=1; vr_internal=1' }), false);
  assert.equal(policy.shouldSendBeacon({ ...CUSTOMER, search: '?vr_internal=1' }), false);
  assert.equal(policy.shouldSendBeacon({ ...CUSTOMER, cookie: 'xvr_internal=1' }), true, 'control: the cookie name is exact');
});

test('F842: the marker link sets a first-party cookie for a year; nothing else does', () => {
  assert.equal(typeof policy.ownerMarkCookie, 'function', 'ownerMarkCookie is exported');
  assert.equal(policy.ownerMarkCookie('?vr_internal=1'), 'vr_internal=1; Max-Age=31536000; Path=/; SameSite=Lax; Secure');
  for (const search of ['', '?vr_internal=0', '?vr_internal=true', '?x=vr_internal=1', '?vr_internalx=1']) {
    assert.equal(policy.ownerMarkCookie(search), null, search);
  }
});

test('F842 wiring: the beacon sets the marker cookie before it reads the cookie, and hands the policy the query', () => {
  const src = stripComments(fs.readFileSync(new URL('../components/SiteBeacon/index.tsx', import.meta.url), 'utf8'));
  const set = src.indexOf('document.cookie = ownerMark;');
  const read = src.indexOf('cookie = document.cookie;');
  assert.ok(set > 0 && read > set, 'set first, then read');
  assert.match(src, /search: window\.location\.search \|\| ''/);
});
