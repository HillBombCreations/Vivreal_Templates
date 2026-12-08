import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicPathname } from './publicPath.ts';

// Release E (hosting design 6.3): the six pathname components read the visitor's path through one helper.

const SITE = 'a01'.padStart(24, '0');
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('ALLOW: each internal prefix comes off, leaving the visitor path', () => {
  assert.equal(publicPathname(`/sr/${SITE}/1764583200000`), '/');
  assert.equal(publicPathname(`/sr/${SITE}/1764583200000/about`), '/about');
  assert.equal(publicPathname(`/sr/${SITE.toUpperCase()}/0/blog/first-post`), '/blog/first-post');
  assert.equal(publicPathname('/_h/bakery-a.example.test'), '/');
  assert.equal(publicPathname('/_h/bakery-a.example.test/menu'), '/menu');
  assert.equal(publicPathname('/pk/parked.example.test'), '/');
  // TPL-F794: the per-request twin of a page that carries a query.
  assert.equal(publicPathname(`/sr/${SITE}/1764583200000/~q/search`), '/search');
  assert.equal(publicPathname(`/sr/${SITE}/1764583200000/~q/help/search`), '/help/search');
  assert.equal(publicPathname(null), null);
});

test('REFUSE: a visitor path that only looks like one is left whole', () => {
  for (const p of ['/', '/about', '/srx/a', '/sr/not-a-site/1/about', `/sr/${SITE}/v1/about`, `/about/sr/${SITE}/1`, '/pkg/x', '/_hx/y', '/~qx/a', '/about/~q/x']) {
    assert.equal(publicPathname(p), p, p);
  }
});

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

const PATH_HOOK = /\busePathname\b/;

test('the six components read the path through usePublicPathname; nothing else in src calls usePathname', () => {
  const callers = walk(SRC)
    .filter((file) => PATH_HOOK.test(fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')))
    .map((file) => path.relative(SRC, file).split(path.sep).join('/'));
  assert.deepEqual(callers, ['hooks/usePublicPathname.ts']);
  const six = [
    'components/ContactButtonsChrome.tsx',
    'components/HomeSections/EmailPopup/index.tsx',
    'components/Navigation/NavbarChrome.tsx',
    'components/Navigation/RouteProgress.tsx',
    'components/PageTemplates/CoordinatedScheduleComposed/index.tsx',
    'components/SiteBeacon/index.tsx',
  ];
  for (const rel of six) {
    assert.match(fs.readFileSync(path.join(SRC, rel), 'utf8'), /const pathname = usePublicPathname\(\);/, rel);
  }
});

test('REFUSE control: the same scan finds a usePathname call when one is there', () => {
  assert.equal(PATH_HOOK.test("const p = usePathname();"), true);
});
