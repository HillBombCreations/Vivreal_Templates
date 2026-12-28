import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Explicit .ts extension: runs under `node --experimental-strip-types --test`.
import { hasProbeExtension, isNeverAPagePath, NEVER_A_PAGE_HEADERS } from './neverAPagePath.ts';

// research-site-5xx-2026-10-17.md fix 1: scanner probes answered 500 during a
// VR_Client_API outage because only the page list could prove them absent.
// These pin which paths are provably not a page (REFUSE, 404 with no data)
// and, just as hard, that nothing real is caught (ALLOW).

// Extension probes: not a page, but possibly an authored redirect's `from`
// (Site_Migrator writes `/about.php`), so they are NOT data-free. Middleware
// checks the redirects before the 404 (middleware.test.ts).
const EXTENSION_PROBES = [
  '/ebkid.php',
  '/xmlrpc.php',
  '/wp-login.php',
  '/magento/index.php/admin',
  '/index.php/apps/files',
  '/admin/config.PHP',
  '/default.asp',
  '/login.aspx',
  '/index.jsp',
  '/test.cgi',
  '/about.php',
];

for (const probe of EXTENSION_PROBES) {
  test(`REFUSE: ${probe} has a probe extension and is not data-free`, () => {
    assert.equal(hasProbeExtension(probe), true);
    assert.equal(isNeverAPagePath(probe), false);
  });
}

const PROBES = [
  '/wp-admin',
  '/wp-admin/',
  '/wp-admin/css/install.css',
  '/WP-Admin/setup-config',
  '/wp-content/plugins/x/readme',
  '/wp-includes/wlwmanifest',
  '/wp-json/wp/v2/users',
  '/wp-config.php.bak',
  '/wp-config.old',
  '/cgi-bin/luci',
  '/phpmyadmin/index',
  '/.env',
  '/.env.local',
  '/.env.production',
  '/.envrc',
  '/.git/config',
  '/.git/HEAD',
  '/.gitignore',
  '/.aws/credentials',
  '/.ssh/id_rsa',
  '/.svn/entries',
  '/.hg/store',
  '/.htaccess',
  '/.htpasswd',
  '/.DS_Store',
];

for (const probe of PROBES) {
  test(`REFUSE: ${probe} can never be a page`, () => {
    assert.equal(isNeverAPagePath(probe), true);
  });
}

// TEMPLATES-5 R1 (triage-sentry-clickup-2026-10-22.md): the 2026-10-22 scanner
// burst, nested git metadata, lockfiles and stray source maps. Each read site
// data before this rule, and each fallback render was a Sentry event.
const DEEP_PROBES = [
  '/html/.git/config',
  '/app/.git/HEAD',
  '/a/b/.git/',
  '/backend/.env',
  '/api/.env.local',
  '/public/.DS_Store',
  '/x/.htaccess',
  '/.vscode/settings.json',
  '/yarn.lock',
  '/Gemfile.lock',
  '/poetry.lock',
  '/frontend/package.lock',
  '/composer.json',
  '/composer.lock',
  '/vendor/composer.json',
  '/COMPOSER.JSON',
  '/main.js.map',
  '/assets/app.js.map',
  '/static/js/main.chunk.js.map',
  '/styles.css.map',
  '/_next/main.js.map',
  '/_NEXT/static/chunks/main.js.map',
  '/.well-known/.env',
];

for (const probe of DEEP_PROBES) {
  test(`REFUSE: ${probe} can never be a page (R1)`, () => {
    assert.equal(isNeverAPagePath(probe), true);
  });
}

// R1 follow-up: every package-manager manifest and lockfile, at the root and
// nested, in any case.
const PACKAGE_MANAGER_FILES = [
  'pnpm-lock.yaml',
  'package-lock.json',
  'package.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'npm-shrinkwrap.json',
  'composer.json',
  'composer.lock',
  'Gemfile.lock',
];

for (const name of PACKAGE_MANAGER_FILES) {
  for (const probe of [`/${name}`, `/app/${name}`, `/a/b/c/${name}`, `/${name.toUpperCase()}`]) {
    test(`REFUSE: ${probe} is a package-manager file, never a page`, () => {
      assert.equal(isNeverAPagePath(probe), true);
    });
  }
}

// Slugs that merely resemble those names still render.
for (const page of ['/package', '/packages/gift-box', '/pricing-packages', '/bun', '/bun-recipes', '/yarn', '/yarn-shop', '/gemfile', '/shrinkwrap-service', '/package-json-guide']) {
  test(`ALLOW: ${page} is not a package-manager file`, () => {
    assert.equal(isNeverAPagePath(page), false);
  });
}

// What the R1 rules must NOT catch: a dot in the middle of a segment, words
// that merely contain `map`, `lock`, `composer` or `git`, Next's own source
// maps, and every `.well-known` route.
const R1_REAL_PATHS = [
  '/sitemap.xml',
  '/sitemaps/0.xml',
  '/robots.txt',
  '/feeds/schedule.ics',
  '/.well-known/mcp.json',
  '/.well-known/llms.txt',
  '/.well-known/acme-challenge/abc123',
  '/_next/static/chunks/main-app.js.map',
  '/_next/static/css/app.css.map',
  '/roadmap',
  '/site-map',
  '/maps/downtown',
  '/locksmith-services',
  '/lock',
  '/padlock-guide',
  '/composer',
  '/composers/bach',
  '/github-tips',
  '/team/jane.doe',
  '/blog/version-1.2',
  '/shop/6721f0c2a1b2c3d4e5f60718',
  '/og/about',
];

for (const page of R1_REAL_PATHS) {
  test(`ALLOW: ${page} is not caught by the R1 probe rules`, () => {
    assert.equal(isNeverAPagePath(page), false);
  });
}

// Slugs a real owner can produce. `nameToSlug` (portal pageUtils.ts) turns
// "WP Engine review" into `wp-engine-review`, and the manual slug field and
// VR_Secure_API (`slug: Joi.string()`) accept anything, so prefixes that look
// like probes must still render.
const REAL_PAGE_PATHS = [
  '/',
  '/about',
  '/shop',
  '/menu',
  '/checkoutsuccess',
  '/wp-engine-review',
  '/wordpress',
  '/wp',
  '/wpadmin-tips',
  '/wp-configuration-guide',
  '/wp-config',
  '/cgi-bin-guide',
  '/phpmyadmin-help',
  '/php-classes',
  '/env-setup',
  '/environment',
  '/git-workshop',
  '/features/ai-sites',
  '/shop/6721f0c2a1b2c3d4e5f60718',
  '/blog/version-1.2',
  '/products/the-php-handbook',
  '/team/jane.doe',
  '/santa-monica/injectables-fillers/botox',
];

for (const page of REAL_PAGE_PATHS) {
  test(`ALLOW: real page path ${page} is not a probe`, () => {
    assert.equal(isNeverAPagePath(page), false);
    assert.equal(hasProbeExtension(page), false);
  });
}

// Every code route the app serves, derived from the route tree on disk so a
// route added later is covered without editing this list.
const APP_DIR = fileURLToPath(new URL('../app/', import.meta.url));
const PUBLIC_DIR = fileURLToPath(new URL('../../public/', import.meta.url));

function walkFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walkFiles(full) : [full];
  });
}

/** `src/app/<segments>/<file>` -> the URL a visitor requests for it. */
function appRouteUrl(file: string): string | null {
  const rel = path.relative(APP_DIR, file).split(path.sep);
  const name = rel.pop() ?? '';
  const segments = rel.map((segment) =>
    segment.startsWith('[...') ? 'a/b/c' : segment.startsWith('[') ? 'sample-value' : segment,
  );
  const base = `/${segments.join('/')}`.replace(/\/$/, '') || '/';
  const join = (leaf: string) => (base === '/' ? `/${leaf}` : `${base}/${leaf}`);
  if (/^(page|route)\.tsx?$/.test(name)) return base;
  if (name === 'icon.tsx') return join('icon');
  if (name === 'apple-icon.tsx') return join('apple-icon');
  return null;
}

const CODE_ROUTE_URLS = walkFiles(APP_DIR)
  .filter((file) => !file.includes(`${path.sep}testSupport${path.sep}`) && !file.endsWith('.test.ts'))
  .map(appRouteUrl)
  .filter((url): url is string => url !== null);

const PUBLIC_URLS = walkFiles(PUBLIC_DIR).map(
  (file) => `/${path.relative(PUBLIC_DIR, file).split(path.sep).join('/')}`,
);

const FRAMEWORK_URLS = [
  '/_next/static/chunks/main-app.js',
  '/_next/static/css/app.css',
  '/_next/image',
  '/_next/data/build/page.json',
  '/sitemaps/2.xml',
  '/.well-known/llms.txt',
  '/.well-known/mcp.json',
  '/.well-known/security.txt',
  '/.well-known/apple-app-site-association',
  '/feeds/schedule.ics',
];

test('control: the route walk found the real code routes', () => {
  // A walk that parses nothing would make the ALLOW loop below vacuous.
  for (const known of ['/robots.txt', '/sitemap.xml', '/llms.txt', '/favicon.ico', '/.well-known/llms.txt', '/api/contact', '/mcp', '/og/sample-value']) {
    assert.ok(CODE_ROUTE_URLS.includes(known), `route walk missed ${known}: ${CODE_ROUTE_URLS.join(', ')}`);
  }
  assert.ok(CODE_ROUTE_URLS.length >= 30, `only ${CODE_ROUTE_URLS.length} routes found`);
  assert.ok(PUBLIC_URLS.length >= 10, `only ${PUBLIC_URLS.length} public files found`);
});

test('ALLOW: no code route, public file or framework path is a probe', () => {
  const caught = [...CODE_ROUTE_URLS, ...PUBLIC_URLS, ...FRAMEWORK_URLS].filter(
    (url) => isNeverAPagePath(url) || hasProbeExtension(url),
  );
  assert.deepEqual(caught, []);
});

test('the probe 404 is uncacheable exactly like the healthy not-found page', () => {
  assert.equal(
    NEVER_A_PAGE_HEADERS['Cache-Control'],
    'private, no-cache, no-store, max-age=0, must-revalidate',
  );
});

// TPL-2 (release E walk, D-W2-16): the never-a-page rule says WHY, so an address that cannot be
// decoded gets MK-WF-2's page while a probe keeps the text. A namespace read, so at a base without
// the reason each row fails on its own assertion.
const reasonOf = async (pathname: string): Promise<unknown> => {
  const mod = (await import('./neverAPagePath.ts')) as Record<string, unknown>;
  const read = mod.neverAPageReason as ((p: string) => unknown) | undefined; // the export this row adds
  return read ? read(pathname) : 'no neverAPageReason export';
};

test('TPL-2 ALLOW: an address that cannot be decoded is undecodable', async () => {
  for (const garbled of ['/%E0%A4%A', '/%c0', '/about%']) assert.equal(await reasonOf(garbled), 'undecodable', garbled);
});

test('TPL-2 REFUSE: a probe is a probe, and a page is no never-a-page answer', async () => {
  for (const probe of ['/.env', '/wp-admin', '/assets/main.js.map', '/yarn.lock']) assert.equal(await reasonOf(probe), 'probe', probe);
  for (const page of ['/', '/about', '/caf%C3%A9', '/ebkid.php']) assert.equal(await reasonOf(page), null, page);
});

test('TPL-2: the page is WF-W15 word for word, its home link escaped, with no script, font or site read', async () => {
  const mod = (await import('./neverAPagePath.ts')) as Record<string, unknown>;
  const page = mod.unreadableAddressPage as ((home: string) => string) | undefined; // the export this row adds
  assert.equal(typeof page, 'function');
  const html = page!('/help/');
  assert.match(html, /<h1[^>]*>This page isn't here\.<\/h1>/);
  assert.match(html, /The link may be broken\. <a href="\/help\/"[^>]*>Go to the home page<\/a>/);
  assert.doesNotMatch(html, /<script|<link|@import|https?:\/\//i);
  assert.match(page!('/"><script>'), /href="\/&quot;&gt;&lt;script&gt;"/, 'an attribute cannot be closed by the href');
  for (const dash of [8210, 8211, 8212, 8213]) assert.ok(!html.includes(String.fromCharCode(dash)), 'no em or en dash');
  const headers = mod.UNREADABLE_ADDRESS_HEADERS as Record<string, string>;
  assert.equal(headers['Content-Type'], 'text/html; charset=utf-8');
  assert.equal(headers['Cache-Control'], NEVER_A_PAGE_HEADERS['Cache-Control'], 'the same no-store answer as the probe 404');
});

// ENCODED-DOTS-OTHER-SITE: a dot written as its code is a dot.
test('ENCODED-DOTS REFUSE: a part that starts with an encoded dot is a probe, in every spelling', async () => {
  for (const path of ['/%2e%2e/b.example.test/', '/%2E%2e', '/.%2e/b', '/x/%2e%2e/y', '/%252e%252e/b', '/%25252E/b', '/%2egit/HEAD', '/html/%2Eenv', '/yarn%2elock']) {
    assert.equal(await reasonOf(path), 'probe', path);
  }
});

test('ENCODED-DOTS ALLOW: a dot inside a name, the real .well-known route and a page in another script may be a page', async () => {
  for (const path of ['/a%2eb', '/a..b', '/a%2e%2e', '/menu.html', '/menu%2ehtml', '/.well-known/mcp.json', '/%2ewell-known/mcp.json', '/%E8%8F%9C%E5%8D%95', '/a%2520b']) {
    assert.equal(await reasonOf(path), null, path);
  }
});

// Site-server capacity T6 (shared value S6): the edge's probe fixture, byte equal to
// Vivreal_EventHandler's test/fixtures/edge-probe-paths.json at 65155bb, and one row more that its
// copy gains with its own half (ENCODED-DOTS-OTHER-SITE, `/%2e%2e/...`). The edge answers the
// probe and undecodable rows itself and 308s the slash rows; the origin must classify every row
// the same way, so a scan that reaches it directly (or a fixture row the edge stops answering)
// gets the same answer here.
const S6_FIXTURE = fileURLToPath(new URL('./edge-probe-paths.json', import.meta.url));
const S6_SHA256 = '7a02bbecab01333026dc2248a528a24dfc2ac6b47028a19b19f21acf3a5bc4b7';
type S6Row = { path: string; class: string };
const sha256 = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');
/** The committed (LF) bytes, so a CRLF checkout cannot fake a mismatch. */
const committed = (bytes: Buffer) => Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
const S6_ROWS = JSON.parse(fs.readFileSync(S6_FIXTURE, 'utf8')) as S6Row[];

/** Every way the origin's answer to one S6 row differs from the row's class, or [] when it matches. */
async function s6Problems(row: S6Row): Promise<string[]> {
  const [pathname] = row.path.split('?');
  const reason = await reasonOf(pathname);
  const problems: string[] = [];
  if (row.class === 'probe' || row.class === 'undecodable') {
    if (reason !== row.class) problems.push(`${row.path}: ${String(reason)}, not ${row.class}`);
  } else if (row.class === 'slash') {
    // The edge's repeated-slash 308 answers it; collapsed or not, it is a page address, never refused here.
    const collapsed = pathname.replace(/\/{2,}/g, '/');
    for (const p of [pathname, collapsed]) if ((await reasonOf(p)) !== null) problems.push(`${row.path}: ${p} refused`);
  } else if (row.class === 'pass') {
    if (reason !== null) problems.push(`${row.path}: refused as ${String(reason)}`);
  } else {
    problems.push(`${row.path}: unknown class ${row.class}`);
  }
  return problems;
}

test('S6 ALLOW: the fixture sha256 equals the pin, on LF bytes and on a CRLF checkout alike', () => {
  const bytes = committed(fs.readFileSync(S6_FIXTURE));
  assert.equal(sha256(bytes), S6_SHA256);
  assert.equal(sha256(committed(Buffer.from(bytes.toString('utf8').replace(/\n/g, '\r\n')))), S6_SHA256);
});

test('S6 REFUSE: one byte changed in the fixture fails the pin', () => {
  const bytes = committed(fs.readFileSync(S6_FIXTURE));
  const mutated = Buffer.from(bytes);
  mutated[bytes.indexOf('probe')] = 'q'.charCodeAt(0);
  assert.notEqual(sha256(mutated), S6_SHA256);
});

test('S6: the fixture holds every class (39 rows: 15 probe, 2 slash, 1 undecodable, 21 pass)', () => {
  const count = (c: string) => S6_ROWS.filter((r) => r.class === c).length;
  assert.equal(S6_ROWS.length, 39);
  assert.deepEqual([count('probe'), count('slash'), count('undecodable'), count('pass')], [15, 2, 1, 21]);
});

for (const row of [...S6_ROWS]) {
  test(`T6 ${row.class === 'pass' ? 'ALLOW' : 'REFUSE'} ${row.path} -> ${row.class}`, async () => {
    assert.deepEqual(await s6Problems(row), []);
  });
}

test('T6 REFUSE: a fixture row with its class flipped fails the classifier (probe as pass, pass as probe, undecodable as probe)', async () => {
  assert.notDeepEqual(await s6Problems({ path: '/.env', class: 'pass' }), []);
  assert.notDeepEqual(await s6Problems({ path: '/about', class: 'probe' }), []);
  assert.notDeepEqual(await s6Problems({ path: '/%c0', class: 'probe' }), []);
  assert.notDeepEqual(await s6Problems({ path: '/.env', class: 'slash' }), []);
});

test('T6: the .php pass rows are data-dependent at the origin (an authored redirect is read first; middleware.test.ts plants one)', () => {
  const php = S6_ROWS.filter((r) => r.class === 'pass' && r.path.endsWith('.php'));
  assert.deepEqual(php.map((r) => r.path), ['/about.php', '/config.php']);
  for (const row of php) assert.equal(hasProbeExtension(row.path), true, row.path);
});
