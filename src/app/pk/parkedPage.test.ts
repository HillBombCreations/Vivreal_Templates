import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as copy from '../../lib/parked/copy.ts';

// R-SPIKE-SERVER T9: the holding page under /pk/[host] (R-PARK 3.3). Its words are R-PARK 3.3's,
// unchanged; it renders from the host map for its own host and nothing else.

const PK = path.join(path.dirname(fileURLToPath(import.meta.url)), '[host]');
const read = (name: string) => fs.readFileSync(path.join(PK, name), 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

test("the words are R-PARK 3.3's table, unchanged", () => {
  assert.equal(copy.HOLDING_HEADLINE, 'Something new is coming.');
  assert.equal(copy.HOLDING_SUBLINE, 'Leave your email and we will let you know when it is ready.');
  assert.deepEqual([copy.EMAIL_LABEL, copy.EMAIL_PLACEHOLDER, copy.SUBMIT_LABEL, copy.SUBMIT_PENDING_LABEL], ['Your email', 'you@example.com', 'Keep me posted', 'Sending']);
  assert.equal(copy.SUCCESS_MESSAGE, 'You are on the list. We will email you when the site is live.');
  assert.equal(copy.INVALID_EMAIL_MESSAGE, 'That email does not look right. Please check it and try again.');
  assert.equal(copy.RATE_LIMITED_MESSAGE, 'We cannot take any more sign ups right now. Please try again in a little while.');
  assert.equal(copy.GENERIC_ERROR_MESSAGE, 'That did not go through. Please try again in a little while.');
  assert.equal(copy.BUILT_WITH_LABEL, 'built with Vivreal');
  assert.equal(copy.BUILT_WITH_HREF, 'https://vivreal.io');
  assert.equal(
    copy.consentLine('Gate Bakery'),
    'Your email goes to Gate Bakery so they can tell you when their site is live. You can unsubscribe from the first email, and Vivreal never uses your address for its own marketing.',
  );
  assert.equal(copy.pageTitle('Gate Bakery'), 'Gate Bakery | Something new is coming');
  assert.equal(copy.pageDescription('Gate Bakery'), 'Gate Bakery has something new on the way. Leave your email and they will let you know when the site is live.');
});

test('REFUSE: no em or en dash in any word; Vivreal appears exactly twice in what a visitor reads', () => {
  const words = Object.values(copy).map((v) => (typeof v === 'function' ? (v as (n: string) => string)('Gate Bakery') : String(v))); // every export is a string or a one-name function
  for (const w of words) assert.doesNotMatch(w, /[–—]/, w);
  const visible = words.filter((w) => !w.startsWith('https://')).join(' ');
  assert.equal((visible.match(/Vivreal/g) ?? []).length, 2);
});

test('the page renders from the host map for its own host only: ISR at 30 s, nothing built ahead, 404 unless parked, no request read', () => {
  const page = code(read('page.tsx'));
  assert.match(page, /export const revalidate = 30;/);
  assert.match(page, /export function generateStaticParams\(\)[^\n]*\{\s*return \[\];/);
  // Fix after part B2: the map alone. REFUSE `resolve`, whose version read (a no-store fetch) is a
  // 500 "static to dynamic" inside this ISR render when the host is promoted under it.
  assert.match(page, /getSpikeResolver\(\)\.parkedIdentity\(host\)/);
  assert.doesNotMatch(page, /\.resolve\(/);
  assert.match(page, /if \(!parked\) notFound\(\);/);
  assert.match(page, /robots: \{ index: false, follow: false \}/);
  // REFUSE: no Host header, no request headers or cookies, no site context.
  assert.doesNotMatch(page, /next\/headers|headers\(\)|cookies\(\)|currentSite|x-forwarded-host/);
});

test('its own root layout: html and body, the plain stylesheet, no provider, analytics, font or site read', () => {
  const layout = code(read('layout.tsx'));
  assert.match(layout, /<html lang="en">/);
  assert.match(layout, /import '\.\/parked\.css';/);
  assert.doesNotMatch(layout, /Provider|Analytics|Beacon|next\/font|currentSite|getSiteData/);
});
