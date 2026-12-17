/**
 * Release E, BLESSED-BOWL-E (plan row 36, R-BB): six live sites showed a kit's
 * placeholder `https://www.instagram.com/` as the business's own account. The
 * engine (1.104.0) drops a network's bare front page on every social surface it
 * draws; Templates' half is the site JSON-LD's `sameAs`, a public claim of
 * identity, which must drop the same links. The engine's rule is not exported
 * (its find F18), so Templates states it once and this file pins the two
 * together on the engine's own function, read by path.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SiteData } from '@/types/SiteData';
import { buildSiteJsonLd } from './schema.ts';
import { socialProfileUrl } from '../../../node_modules/@hillbombcreations/site-renderer/dist/lib/linkStack.js';

// Cast: a fixture carries only the fields the builder reads.
const site = (links: string[], extra: Record<string, unknown> = {}) =>
  ({
    lifecycleState: 'live',
    canonicalUrl: 'https://cobaltcrumb.com',
    businessInfo: { name: 'Cobalt & Crumb', contactInfo: {}, ...extra },
    socialLinks: links.map((link) => ({ type: 'x', link })),
    pageConfigs: [],
  }) as unknown as SiteData;
const sameAs = (links: string[], extra?: Record<string, unknown>) => buildSiteJsonLd(site(links, extra), { hours: null, today: '2026-12-08' })[0].sameAs;

const FRONT_PAGES = [
  'https://www.instagram.com/',
  'https://instagram.com',
  'https://m.facebook.com/?ref=kit',
  'https://x.com/#top',
  'https://www.tiktok.com//',
  'https://www.youtube.com/',
  'https://www.linkedin.com/',
  'https://www.threads.net/',
  'https://www.pinterest.com/',
  'https://twitter.com/',
];
const PROFILES = ['https://www.instagram.com/cobaltcrumb', 'https://facebook.com/cobalt.crumb/', 'https://www.tiktok.com/@cobalt'];

test('BLESSED-BOWL-E ALLOW: a real profile is claimed in sameAs, beside the Google listing', () => {
  assert.deepEqual(sameAs(PROFILES, { googleBusinessUrl: 'https://maps.app.goo.gl/abc' }), [...PROFILES, 'https://maps.app.goo.gl/abc']);
  assert.deepEqual(sameAs(['https://cobaltcrumb.com/']), ['https://cobaltcrumb.com/'], "an owner's own bare website is no network front page");
});

test("BLESSED-BOWL-E REFUSE: a network's bare front page, or a non-https link, is never claimed", () => {
  assert.equal(sameAs(FRONT_PAGES), undefined, 'every placeholder dropped, so no sameAs at all');
  assert.deepEqual(sameAs([...FRONT_PAGES, PROFILES[0]]), [PROFILES[0]]);
  assert.equal(sameAs(['http://instagram.com/cobalt', 'javascript:alert(1)']), undefined);
});

test("BLESSED-BOWL-E parity: sameAs keeps exactly the links the engine's socialProfileUrl keeps", () => {
  const all = [...FRONT_PAGES, ...PROFILES, 'http://instagram.com/cobalt', 'https://cobaltcrumb.com/', 'not a url'];
  const engineKeeps = all.map((l) => socialProfileUrl(l)).filter((l): l is string => typeof l === 'string');
  assert.ok(engineKeeps.length >= 4 && engineKeeps.length < all.length, 'control: the engine keeps some and drops some');
  assert.deepEqual(sameAs(all), engineKeeps);
});
