/**
 * Release E, ACCENT-LEFTOVER-E (owners' call, 2026-12-02: "Release E", with its
 * own check) and BRAND-FALLBACK-E's Templates half (the engine's find F11, D12).
 *
 * `src/styles/globals.css` kept the starter kit's HSL triplets for `--primary`,
 * `--secondary` and `--accent` on `:root`. A triplet (`210 40% 96%`) is not a
 * colour, so on a site that never stored its accent (`secondary`) every engine
 * read `var(--secondary, var(--primary))` took the triplet instead of its
 * fallback: the property went invalid and the mesh's accent stops drew
 * nothing, the "leftover starter colour". With no `:root` value the brand
 * fallback applies; a stored colour is stamped on `<html>` by the engine's
 * `themeTokenStyle` and wins either way.
 *
 * THE CHECK: no colour the engine reads (`--primary`, `--secondary`,
 * `--accent`, and every token it stamps) has a non-colour default here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { THEME_TOKEN_KEYS, themeTokenStyle } from '@hillbombcreations/site-renderer/theme';

const CSS = fs.readFileSync(new URL('../../styles/globals.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const TRIPLET = /^\s*-?\d+(?:\.\d+)?(?:deg)?\s+\d+(?:\.\d+)?%\s+\d+(?:\.\d+)?%\s*$/;
const BRAND_COLOURS = ['primary', 'secondary', 'accent', ...THEME_TOKEN_KEYS.filter((k) => !/radius|case|tracking|font/.test(k))];

/** Every `--name: value` declared anywhere in the stylesheet. */
function declarations(css: string): Array<{ name: string; value: string }> {
  return [...css.matchAll(/(?:^|[;{\s])--([a-z0-9-]+)\s*:\s*([^;}]+)/gi)].map((m) => ({ name: m[1], value: m[2].trim() }));
}

const starterDefaults = (css: string) =>
  declarations(css).filter((d) => BRAND_COLOURS.includes(d.name) && TRIPLET.test(d.value)).map((d) => `--${d.name}: ${d.value}`);

test('ACCENT-LEFTOVER-E REFUSE: no brand colour the engine reads has a starter triplet default', () => {
  assert.ok(declarations(CSS).some((d) => d.name === 'border'), 'control: the scan reads the :root block');
  assert.deepEqual(starterDefaults(CSS), []);
});

test('control: the scan finds the starter triplets the stylesheet held', () => {
  const before = ':root { --primary: 220 14% 20%; --secondary: 210 40% 96%; --accent: 210 40% 96%; --border: color-mix(in srgb, currentColor 15%, transparent); }';
  assert.deepEqual(starterDefaults(before), ['--primary: 220 14% 20%', '--secondary: 210 40% 96%', '--accent: 210 40% 96%']);
});

test('ACCENT-LEFTOVER-E ALLOW: a stored primary and accent still reach the page, as real colours', () => {
  const style = themeTokenStyle({ primary: '#365b99', secondary: '#c2410c' }) as Record<string, string>;
  assert.equal(style['--primary'], '#365b99');
  assert.equal(style['--secondary'], '#c2410c');
  const unset = themeTokenStyle({}) as Record<string, string>;
  assert.equal('--secondary' in unset, false, 'an unset accent is left to the fallback, never a starter value');
});
