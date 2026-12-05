/**
 * F582 (release D; R-C5): a base-path site (the help centre) links its icons
 * under its path through an explicit metadata `icons` entry; every other site
 * keeps no `icons` key (Next's convention links, unchanged). REFUSE (L-C-04):
 * the fix is metadata, never a config-wide header rule that could replace a
 * route's own header.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as rootMetadata from './rootMetadata.ts';
import type { SiteData } from '@/types/SiteData';

// Cast: the minimal live site this composition reads (no favicon, not a demo).
const site = { name: 'Help', domainName: 'vivreal.io', lifecycleState: 'live' } as unknown as SiteData;

test('F582 ALLOW: the help build links /help/icon and /help/apple-icon, with the routes\' type and sizes', () => {
  assert.equal(typeof rootMetadata.basePathIcons, 'function', 'basePathIcons is exported');
  const meta = rootMetadata.buildRootMetadata(site, '/help');
  assert.deepEqual(meta.icons, {
    icon: [{ url: '/help/icon', type: 'image/png', sizes: '32x32' }],
    apple: [{ url: '/help/apple-icon', type: 'image/png', sizes: '180x180' }],
  });
});

test('F582 REFUSE: no base path, no icons key (every other site byte-equal); a stored favicon still wins', () => {
  assert.equal(typeof rootMetadata.basePathIcons, 'function', 'basePathIcons is exported');
  assert.equal(rootMetadata.basePathIcons(''), undefined);
  assert.equal('icons' in rootMetadata.buildRootMetadata(site, ''), false);
  const withFavicon = { ...site, favicon: 'https://media.vivreal.io/f.png' } as unknown as SiteData;
  assert.deepEqual(rootMetadata.buildRootMetadata(withFavicon, '/help').icons, { icon: 'https://media.vivreal.io/f.png' });
});

test('F582 REFUSE (L-C-04): no config-wide header rule targets the icon routes or sets a Link header', () => {
  const config = readFileSync(new URL('../../../next.config.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(config, /source:\s*['"`][^'"`]*(?:apple-)?icon[^'"`]*['"`]/, 'no headers() rule for /icon or /apple-icon');
  assert.doesNotMatch(config, /key:\s*['"`]Link['"`]/i, 'no Link header standing in for the icon links');
});
