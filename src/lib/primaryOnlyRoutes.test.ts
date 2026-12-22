import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Site-server capacity S22 (plan section 3, row B-6): CloudFront answers 403 to a write (POST, PUT,
// PATCH, DELETE) on any path outside its primary-only patterns, so every Templates route that
// takes a write must sit under one of them, or a visitor's form, checkout or MCP call is refused
// at the edge. The patterns, in order, as Vivreal_EventHandler's sites edge template sets them.
const PRIMARY_ONLY_PATTERNS: readonly string[] = Object.freeze(['/api/*', '/mcp']);

const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;
/** Next's default page extensions: the route file forms it serves (next.config.ts sets no pageExtensions). */
const ROUTE_FILE = /^route\.(ts|tsx|js|jsx)$/;

const APP_DIR = fileURLToPath(new URL('../app/', import.meta.url));
const NEXT_CONFIG = fileURLToPath(new URL('../../next.config.ts', import.meta.url));

/** Every route file under `appDir`, as a path relative to it with forward slashes. */
function routeFiles(appDir: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (ROUTE_FILE.test(entry.name)) found.push(path.relative(appDir, full).split(path.sep).join('/'));
    }
  };
  walk(appDir);
  return found.sort();
}

/** The write methods a route module exports: a function, a const, or a re-export under that name. */
function writeExports(source: string): string[] {
  const names = new Set<string>();
  for (const m of source.matchAll(/export\s+(?:async\s+)?(?:function\s*\*?|const|let|var)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of source.matchAll(/export\s*(?:type\s*)?\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) names.add(name);
    }
  }
  return WRITE_METHODS.filter((method) => names.has(method));
}

/** The URL path a route file serves: route groups `(x)` add no segment. */
function routeUrl(relative: string): string {
  const segments = relative.split('/').slice(0, -1).filter((s) => !(s.startsWith('(') && s.endsWith(')')));
  return `/${segments.join('/')}`;
}

/** CloudFront path-pattern match: `*` is any run of characters, everything else exact and case-sensitive. */
function matchesPattern(url: string, pattern: string): boolean {
  const escaped = pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${escaped.join('.*')}$`).test(url);
}

/** The write routes under `appDir` and every one that no primary-only pattern covers. */
function primaryOnlyProblems(appDir: string): { writes: string[]; problems: string[] } {
  const writes: string[] = [];
  const problems: string[] = [];
  for (const relative of routeFiles(appDir)) {
    const methods = writeExports(fs.readFileSync(path.join(appDir, relative), 'utf8'));
    if (methods.length === 0) continue;
    writes.push(relative);
    const url = routeUrl(relative);
    if (!PRIMARY_ONLY_PATTERNS.some((pattern) => matchesPattern(url, pattern))) {
      problems.push(`${relative} (${url}) exports ${methods.join(', ')} outside ${PRIMARY_ONLY_PATTERNS.join(', ')}`);
    }
  }
  return { writes, problems };
}

test('S22: the patterns are exactly ["/api/*", "/mcp"], in order', () => {
  assert.deepEqual([...PRIMARY_ONLY_PATTERNS], ['/api/*', '/mcp']);
});

test('S22 guard: next.config.ts sets no pageExtensions, so route.{ts,tsx,js,jsx} is every form Next serves', () => {
  const config = fs.readFileSync(NEXT_CONFIG, 'utf8');
  assert.match(config, /nextConfig/, 'control: the config file was read');
  assert.doesNotMatch(config, /pageExtensions/);
});

test('S22 ALLOW: every route exporting a write method sits under /api/* or /mcp', () => {
  const { problems } = primaryOnlyProblems(APP_DIR);
  assert.deepEqual(problems, []);
});

test('S22 floor: the walk finds at least the 14 write routes, two of them route.tsx, and never a test file', () => {
  const { writes } = primaryOnlyProblems(APP_DIR);
  assert.ok(writes.length >= 14, `found ${writes.length}: ${writes.join(', ')}`);
  for (const must of ['api/review/route.tsx', 'api/subscribe/route.tsx', 'api/checkout/route.ts', 'mcp/route.ts']) {
    assert.ok(writes.includes(must), `${must} in ${writes.join(', ')}`);
  }
  assert.ok(writes.every((w) => ROUTE_FILE.test(w.split('/').pop() ?? '')), 'only route files, never route.test.ts');
});

test('S22: write exports read in every form, and a read-only route has none', () => {
  assert.deepEqual(writeExports('export async function POST(req) {}'), ['POST']);
  assert.deepEqual(writeExports('export const PUT = handler;'), ['PUT']);
  assert.deepEqual(writeExports('export { handler as PATCH, other as GET };'), ['PATCH']);
  assert.deepEqual(writeExports("export { DELETE } from './shared';"), ['DELETE']);
  assert.deepEqual(writeExports('export async function GET() {}\nexport const dynamic = "force-dynamic";'), []);
  assert.deepEqual(writeExports('export function POSTAL() {}'), [], 'a name only starting with POST is no write');
});

test('S22: CloudFront pattern semantics: /api/* covers /api/x/y, /mcp is exact', () => {
  assert.equal(matchesPattern('/api/booking/create', '/api/*'), true);
  assert.equal(matchesPattern('/mcp', '/mcp'), true);
  assert.equal(matchesPattern('/mcp/', '/mcp'), false);
  assert.equal(matchesPattern('/apix', '/api/*'), false);
  assert.equal(routeUrl('(shop)/api/cart/route.ts'), '/api/cart', 'a route group adds no segment');
});

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'primary-only-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

for (const extension of ['ts', 'tsx', 'js', 'jsx']) {
  test(`S22 REFUSE: a planted foo/route.${extension} exporting POST fails`, () => {
    const appDir = fs.mkdtempSync(path.join(scratch, `${extension}-`));
    fs.mkdirSync(path.join(appDir, 'api', 'ok'), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'api', 'ok', 'route.ts'), 'export async function POST() {}\n');
    fs.mkdirSync(path.join(appDir, 'foo'), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'foo', `route.${extension}`), 'export async function POST() {}\n');
    const { writes, problems } = primaryOnlyProblems(appDir);
    assert.deepEqual(writes, ['api/ok/route.ts', `foo/route.${extension}`]);
    assert.equal(problems.length, 1);
    assert.match(problems[0], new RegExp(`^foo/route\\.${extension} \\(/foo\\) exports POST`));
  });
}
