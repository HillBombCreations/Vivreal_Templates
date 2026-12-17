import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Release E PARK-TPL-2 and TPL-PARKED-STATIC: the holding page under /pk/[host] (R-PARK 3.3). It
// renders from the resolver's held entry for its own host and nothing else. Its words are pinned in
// src/lib/parked/copy.test.ts; the render is compared with the shipped page at the walk (W-PARK-1).

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PK = path.join(HERE, '[host]');
const read = (file: string) => fs.readFileSync(file, 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

test('ISR at 30 s, nothing built ahead, 404 unless parked, noindex, no request read', () => {
  const page = code(read(path.join(PK, 'page.tsx')));
  assert.match(page, /export const revalidate = 30;/);
  assert.match(page, /export function generateStaticParams\(\)[^\n]*\{\s*return \[\];/);
  assert.match(page, /if \(!parked\) notFound\(\);/);
  assert.match(page, /const robots = \{ index: false, follow: false \};/);
  // REFUSE: no Host header, no request headers or cookies, no site context.
  assert.doesNotMatch(page, /next\/headers|headers\(\)|cookies\(\)|currentSite|x-forwarded-host/);
});

test('TPL-PARKED-STATIC ALLOW: the page reads the held map only (peekParked)', () => {
  const page = code(read(path.join(PK, 'page.tsx')));
  assert.match(page, /getSiteResolver\(\)\.peekParked\(host\)/);
});

test('TPL-PARKED-STATIC REFUSE: no version read, no resolve, no fetch anywhere under /pk/', () => {
  // `resolve` reads a promoted host's site version with a no-store fetch: inside this ISR render
  // that is a 500 "static to dynamic" (phase 0 part B2).
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else if (/\.tsx?$/.test(name) && !name.endsWith('.test.ts')) files.push(full);
    }
  };
  walk(HERE);
  assert.ok(files.length >= 2, `positive control: the page and the layout (${files.length})`);
  for (const file of files) {
    const src = code(read(file));
    assert.doesNotMatch(src, /\.resolve\(|credentialsFor\(|fetchSiteVersion|versionToken|\bfetch\(|no-store/, file);
  }
});

test('the neutral page: no business name renders the headline and the neutral line, with no form', () => {
  const page = code(read(path.join(PK, 'page.tsx')));
  assert.match(page, /parked\.businessName \? \(/);
  assert.match(page, /<p className="subline">\{NEUTRAL_SUBLINE\}<\/p>/);
  const neutral = page.slice(page.indexOf(') : ('));
  assert.doesNotMatch(neutral.slice(0, neutral.indexOf('</div>')), /ParkedSignupForm/);
});

test('its own root layout: html and body, the plain stylesheet, no provider, analytics, font or site read', () => {
  const layout = code(read(path.join(PK, 'layout.tsx')));
  assert.match(layout, /<html lang="en">/);
  assert.match(layout, /import '\.\/parked\.css';/);
  assert.doesNotMatch(layout, /Provider|Analytics|Beacon|next\/font|currentSite|getSiteData/);
});

test('the form posts same-origin and by POST; the honeypot is out of reach; the consent line names the business', () => {
  const form = code(read(path.join(HERE, '..', '..', 'components', 'Parked', 'SignupForm.tsx')));
  // Through sitePath like every own-route fetch (TP-13, src/lib/sitePathCoverage.test.ts); the
  // shared server has no base path, so this is still the same-origin /api/subscribe.
  assert.match(form, /fetch\(sitePath\(SUBSCRIBE_PATH\), \{\s*method: 'POST'/);
  assert.match(form, /<form className="signup" method="post" action=\{SUBSCRIBE_PATH\}/);
  assert.match(form, /<div className="honeypot" aria-hidden="true">/);
  assert.match(form, /tabIndex=\{-1\}/);
  assert.match(form, /\{consentLine\(businessName\)\}/);
  const contract = read(path.join(HERE, '..', '..', 'lib', 'parked', 'formContract.ts'));
  assert.match(contract, /export const SUBSCRIBE_PATH = '\/api\/subscribe';/);
});

// PARK-HQ-1 (hq's parked-domain probe, R-PARK 10): a parked host's page answers 200 with
// `x-vivreal-served-by: shared` and a `data-vivreal-parked` attribute in an opening tag; the probe
// reads nothing else of the body. The marker is the holding page's own root element, so it is in the
// server-rendered HTML of both forms (named and neutral), and no other page can carry it.
const MARKER = 'data-vivreal-parked';

test('PARK-HQ-1 ALLOW: the holding page\'s root element carries the parked marker, around both forms', () => {
  const page = code(read(path.join(PK, 'page.tsx')));
  const root = /return \(\s*<main\b[^>]*>/.exec(page)?.[0] ?? '';
  assert.match(root, /\sdata-vivreal-parked="true"/, 'on the root element the page returns');
  const body = page.slice(page.indexOf(root) + root.length);
  assert.ok(body.indexOf('parked.businessName ? (') < body.indexOf('</main>'), 'the named and the neutral form both sit inside it');
});

test('PARK-HQ-1 REFUSE: no other page, layout or component carries the parked marker', () => {
  const SRC = path.join(HERE, '..', '..');
  const carriers: string[] = [];
  const walk = (dir: string) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else if (/\.(tsx?|mjs|js)$/.test(name) && !/\.test\.tsx?$/.test(name) && code(read(full)).includes(MARKER)) {
        carriers.push(path.relative(SRC, full).split(path.sep).join('/'));
      }
    }
  };
  walk(SRC);
  assert.deepEqual(carriers, ['app/pk/[host]/page.tsx'], 'the holding page alone (positive control: the scan finds it there)');
  // An active site's pages are the engine's drawing: it never carries the marker either.
  const engine = path.join(SRC, '..', 'node_modules', '@hillbombcreations', 'site-renderer', 'dist');
  const engineCarriers: string[] = [];
  const walkEngine = (dir: string) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walkEngine(full);
      else if (name.endsWith('.js') && read(full).includes(MARKER)) engineCarriers.push(name);
    }
  };
  walkEngine(engine);
  assert.deepEqual(engineCarriers, []);
});
