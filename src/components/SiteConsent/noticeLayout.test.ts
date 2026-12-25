/**
 * COOKIE-START-FREE-E (release E, row 153): on a phone's first visit the cookie notice (394 to 474 px tall)
 * covered vivreal.io's Start Free. Measured on the live home (read only, 2026-12-08): Start Free ends at
 * y 414 of 568 at 320x568, the tightest size; the old notice started at y 78. With the classes pinned here,
 * emulated on the same page, the notice starts at y 432 (136 px, 18 px clear) with Accept inside the screen,
 * and at 320x640, 390x664 and 390x844 it is clear too. The walk row C-COOKIE-START-FREE-E measures the
 * real marketing build; this pins the layout so a later edit cannot quietly bring the tall card back.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const SRC = fs.readFileSync(new URL('./index.tsx', import.meta.url), 'utf8');
const banner = SRC.slice(SRC.indexOf('if (state.showBanner) {'), SRC.indexOf('if (state.showWithdraw) {'));

function classOf(marker: string): string[] {
  const at = banner.indexOf(marker);
  assert.ok(at >= 0, `found ${marker}`);
  const m = /className="([^"]+)"/.exec(banner.slice(at));
  assert.ok(m, `className after ${marker}`);
  return m[1].split(/\s+/);
}

test('COOKIE-START-FREE-E ALLOW: below sm the notice docks to the bottom edge at most 24% of the screen, the copy scrolling between the title and the buttons', () => {
  const region = classOf('return (\n      <div');
  assert.ok(region.includes('bottom-0') && region.includes('sm:bottom-4'), region.join(' '));
  const card = classOf('<div\n          className="relative');
  for (const c of ['max-h-[24dvh]', 'sm:max-h-[max(11rem,calc(100dvh-var(--vr-header-h,72px)-84px))]', 'p-3', 'sm:p-6', 'flex', 'flex-col']) assert.ok(card.includes(c), c);
  const copy = classOf('<div className="mb-2');
  for (const c of ['min-h-0', 'flex-1', 'flex-col']) assert.ok(copy.includes(c), c);
  assert.ok(classOf('<h2').includes('shrink-0'));
  assert.ok(classOf('<div className="mt-2').includes('shrink-0'), 'the buttons never shrink away');
  // Both copy variants scroll.
  assert.equal((banner.match(/className="text-sm min-h-0 overflow-y-auto"/g) ?? []).length, 2);
});

test('COOKIE-START-FREE-E REFUSE: no phone-width rule leaves the card tall or inset (the old layout)', () => {
  const card = classOf('<div\n          className="relative');
  for (const old of ['p-6', 'max-w-md', 'mx-4', 'rounded-xl']) assert.ok(!card.includes(old), `unprefixed ${old} is the old phone layout`);
  const region = classOf('return (\n      <div');
  assert.ok(!region.includes('bottom-4'), 'unprefixed bottom-4 floats the card above the edge on a phone');
});

test('COOKIE-START-FREE-E REFUSE: layout only, every approved word unchanged', () => {
  assert.match(banner, /We use cookies\n/);
  assert.match(banner, /We use cookies to see how people use this site and to make it better\. If you\n/);
  assert.match(banner, /settings at the bottom of the page\.\n/);
  assert.match(banner, />\n\s*Reject\n\s*</);
  assert.match(banner, />\n\s*Accept\n\s*</);
});
