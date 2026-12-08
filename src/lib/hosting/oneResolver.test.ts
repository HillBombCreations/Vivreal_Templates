// TPL-ONE-RESOLVER (release E delta 5): one resolver per server process, shared by the middleware and
// every page. The spike's 500 at part B2 was two resolvers, each holding its own map up to 60 s apart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createSiteResolver } from './resolverCore.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..', '..');
const OWNERS = new Set([path.join(HERE, 'resolver.ts'), path.join(HERE, 'resolverCore.ts')]);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx|mts|js|mjs)$/.test(name) && !/\.test\.(ts|tsx|mts|mjs)$/.test(name)) out.push(full);
  }
  return out;
}

/**
 * Whether a file builds a resolver of its own: any mention of the factory (a direct call, an aliased
 * import `{ createSiteResolver as make }`, a destructured dynamic import), or any value import of the
 * core module (a namespace import reaches the factory without naming it). Type-only imports are fine.
 */
function buildsOwnResolver(source: string): boolean {
  if (/\bcreateSiteResolver\b/.test(source)) return true;
  const valueImport = /(^|\n)\s*import\s+(?!type\b)[^;]*?from\s+['"][^'"]*resolverCore(\.ts)?['"]/;
  const dynamicImport = /\bimport\(\s*['"][^'"]*resolverCore(\.ts)?['"]\s*\)/;
  const requireCall = /\brequire\(\s*['"][^'"]*resolverCore(\.ts)?['"]\s*\)/;
  return valueImport.test(source) || dynamicImport.test(source) || requireCall.test(source);
}

test('ALLOW: in one request the middleware resolve and the page reads share one fleet read', async () => {
  let reads = 0;
  const resolver = createSiteResolver({
    readFleetSite: async () => {
      reads += 1;
      return {
        status: 'found',
        data: {
          state: 'parked',
          groupID: 'b0b'.padStart(24, '0'),
          canonicalHost: 'parked.example.test',
          redirectTo: null,
          parked: { businessName: 'Example', accent: null },
        },
      };
    },
    readSiteVersion: async () => null,
    now: () => 0,
    log: () => {},
  });
  await resolver.resolve('parked.example.test'); // the middleware
  await resolver.peekParked('parked.example.test'); // the parked page's render
  assert.equal(reads, 1);
  // resolver.ts keeps that one instance on the process global, never in module scope.
  const wiring = readFileSync(path.join(HERE, 'resolver.ts'), 'utf8');
  assert.match(wiring, /Symbol\.for\('vivreal\.hosting\.resolver'\)/);
  assert.match(wiring, /export function getSiteResolver\(\)/);
});

test('REFUSE: no file but the resolver wiring builds a resolver (the caller scan, direct, aliased and destructured)', () => {
  const offenders = sourceFiles(SRC).filter((file) => !OWNERS.has(file) && buildsOwnResolver(readFileSync(file, 'utf8')));
  assert.deepEqual(offenders.map((f) => path.relative(SRC, f)), []);
  // The scan's own controls: each shape it must catch, and the type-only import it must pass.
  assert.equal(buildsOwnResolver("import { createSiteResolver as make } from '@/lib/hosting/resolverCore';"), true);
  assert.equal(buildsOwnResolver("const { createSiteResolver: make } = await import('../hosting/resolverCore.ts');"), true);
  assert.equal(buildsOwnResolver("import * as core from '../hosting/resolverCore';\nconst r = core['create' + 'SiteResolver'];"), true);
  assert.equal(buildsOwnResolver("const core = await import('./resolverCore.ts');"), true);
  assert.equal(buildsOwnResolver("import type { SiteResolution } from '@/lib/hosting/resolverCore';"), false);
  assert.equal(buildsOwnResolver("import { getSiteResolver } from '@/lib/hosting/resolver';"), false);
});
