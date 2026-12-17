/**
 * Release E F376 N2 (Templates PR #230 review note, re-read against the
 * request-scoped server): the help centre is served at vivreal.io/help
 * (`SITE_BASE_PATH`) beside the marketing site at the same host's root, so a
 * preview cookie written with `path: '/'` by the help app reached the marketing
 * app, whose middleware skips its redirect step while the token cookie is
 * present. Both preview cookies are now written, deleted and cleared under the
 * site's base path.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { PREVIEW_BACKSTOP_SCRIPT, PREVIEW_COOKIE_PATH, previewCookiePath } from './previewGuard.ts';

const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');

test('F376 N2 ALLOW: a site with no base path keeps its preview cookies at /', () => {
  assert.equal(previewCookiePath(''), '/');
  // This test process has no VIVREAL_SITE_BASE_PATH, like every site but the help centre.
  assert.equal(PREVIEW_COOKIE_PATH, '/');
});

test('F376 N2 REFUSE: the help centre never writes its preview cookies at the host root', () => {
  assert.equal(previewCookiePath('/help'), '/help');
  assert.notEqual(previewCookiePath('/help'), '/');
});

test('F376 N2 REFUSE: the enable route writes both cookies under the base path, never a literal /', () => {
  const src = read('../app/api/preview/enable/route.ts');
  assert.equal((src.match(/path: PREVIEW_COOKIE_PATH,/g) ?? []).length, 2);
  assert.doesNotMatch(src, /path: '\/'/);
});

test('F376 N2 REFUSE: the disable route deletes both cookies under the same path', () => {
  const src = read('../app/api/preview/disable/route.ts');
  assert.match(src, /jar\.delete\(\{ name: PREVIEW_TOKEN_COOKIE, path: PREVIEW_COOKIE_PATH \}\)/);
  assert.match(src, /jar\.delete\(\{ name: PREVIEW_MARKER_COOKIE, path: PREVIEW_COOKIE_PATH \}\)/);
  assert.doesNotMatch(src, /jar\.delete\(PREVIEW_(TOKEN|MARKER)_COOKIE\)/);
});

test('F376 N2 ALLOW: the backstop clears its marker under the same path the route set it on', () => {
  const doc = { cookie: 'vr_pv_on=1', querySelector: () => null };
  const location = { href: 'https://example.com/about?vr_pv=abc12345&vr_pv_r=1', replace: () => assert.fail('no second reload') };
  vm.runInNewContext(PREVIEW_BACKSTOP_SCRIPT, { document: doc, window: { location }, URL });
  assert.equal(doc.cookie, `vr_pv_on=; Path=${PREVIEW_COOKIE_PATH}; Max-Age=0`);
});
