import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Fix after part B2: the spike resolver's full `resolve` reads a promoted host's site version with a
// no-store fetch. Inside a static or ISR render Next answers that 500 "Page changed from static to
// dynamic at runtime" (the parked page, part B2), so `resolve` runs in the middleware alone, and
// every bundle shares one resolver, so a render reads the same host map the middleware routed on.

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(d.name) && !/\.test\.(ts|tsx)$/.test(d.name) ? [full] : [];
  });
}

/** Files whose code calls the resolver's `resolve` (through `getSpikeResolver()` or a variable named `resolver`). */
function resolveCallers(files: string[]): string[] {
  const call = /(getSpikeResolver\(\)|\bresolver)\s*\.\s*resolve\s*\(/;
  return files.filter((f) => call.test(code(fs.readFileSync(f, 'utf8')))).map((f) => path.relative(SRC, f).split(path.sep).join('/'));
}

test('REFUSE: no file but the middleware calls the resolver\'s resolve (no render may read a site version through it)', () => {
  const callers = resolveCallers(sourceFiles(SRC));
  // Positive control: the same scan finds the middleware's call.
  assert.ok(callers.includes('middleware.ts'), `the scan must find the middleware's resolve call, found ${JSON.stringify(callers)}`);
  assert.deepEqual(callers, ['middleware.ts']);
});

test('REFUSE: the scan catches the old parked page read, and passes a comment naming it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resolver-scan-'));
  try {
    const bad = path.join(dir, 'bad.tsx');
    const commented = path.join(dir, 'commented.tsx');
    fs.writeFileSync(bad, 'const resolution = await getSpikeResolver().resolve(host);\n');
    fs.writeFileSync(commented, '// never getSpikeResolver().resolve(host) here\nconst p = await getSpikeResolver().parkedIdentity(host);\n');
    assert.equal(resolveCallers([bad]).length, 1);
    assert.equal(resolveCallers([commented]).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ALLOW: one resolver per process, on a symbol-keyed slot of globalThis, never in module scope', () => {
  const wiring = code(fs.readFileSync(path.join(SRC, 'lib', 'spike', 'resolver.ts'), 'utf8'));
  assert.match(wiring, /const RESOLVER_SLOT = Symbol\.for\('vivreal\.spike\.resolver'\);/);
  assert.match(wiring, /return \(slot\[RESOLVER_SLOT\] \?\?= createWiredResolver\(\)\);/);
  // REFUSE the module-scope instance that gave the middleware and the page two maps read at different times.
  assert.doesNotMatch(wiring, /^let resolver\b/m);
  assert.doesNotMatch(wiring, /resolver \?\?= createWiredResolver/);
});
