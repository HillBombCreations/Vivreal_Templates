#!/usr/bin/env node
/**
 * new-instance-repro: the F698 red proof (release D, vivreal-hq
 * design-f698-stale-first-answer.md 8.1; walk row W-698-1). NOT in `npm test`:
 * a full standalone build and a wait past one 300 s window. One heavy run
 * (P-heavy-runs). No production call, no real key, no Studio edit.
 *
 *   node scripts/new-instance-repro.mjs [--out <absolute dir>] [--seed-dating-off]
 *
 * WHAT IT SHOWS. A new site server (a fresh copy of the standalone output with
 * every file time set to now, the stand-in for Amplify's per-instance copy)
 * answering stored pages whose data changed after the build, on three routes
 * (D-698T: design 8.1's `/menu` and a listed item page, beside `/`):
 *  - `/`, the home page, "Welcome" renamed to the new season line;
 *  - `/menu`, a stored page listing the menu item "Lemon Tart", renamed "Lemon Pie";
 *  - `/blog/first-loaf`, a listed item page, its item renamed "Rye loaf".
 * On the release C head (no seed dating), and with `--seed-dating-off` (the
 * switch: the kept mutation), the first answers are the BUILD's old words with
 * `x-nextjs-cache: HIT` (RED, exit 1); on the release D head the build dated
 * its seeds, so each first answer is the new words with `REVALIDATED`, then
 * `HIT` (GREEN, exit 0, only when every control below holds too).
 * VOID (exit 2, neither PASS nor FAIL) when E cannot be read, C2 reads 240 s or
 * more after S, or the copied seed's file time is not within 5 s of now.
 *
 * The fixture is the ISR build check's (`isr-build-check.mjs`), with its stored
 * `/menu` (`state.storedMenu`). Controls:
 *  - C1: a server from the ORIGINAL build directory (old file times) answers
 *    `/` and `/menu` with the new words, `REVALIDATED`, on both heads (the
 *    copied file time, not the data, decides);
 *  - C2: a fresh copy straight after the build answers `/about` with `HIT`
 *    (nothing renders inside the window);
 *  - C3 (D-698T): the stub refuses everything after the build; a fresh copy's
 *    first `/menu` answers 200 with "Lemon Tart" (the build's content: the
 *    floor, or the previous entry), never a 5xx, and the server logs
 *    `site.snapshot.floor`;
 *  - C5 (D-698T): a page saved after the build (`/whats-new`) is served by the
 *    fresh copy (200 with its words, within one probe interval) and LISTED by
 *    it (the first `/` answer links to it, which needs the stored home to render);
 *  - C6: `/_not-found`'s meta is byte for byte the build's.
 *
 * The standalone copy is found where Next wrote it (D-78,
 * `standaloneAppDir`): nested under a parent tracing root, `server.js`,
 * `.next/static` and `public` sit under `<relativeAppDir>`.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FIXTURE_ITEMS,
  HOME_AFTER_TEXT,
  HOME_BEFORE_TEXT,
  MENU_ITEM_AFTER,
  MENU_ITEM_BEFORE,
  NEW_PAGE_SLUG,
  NEW_PAGE_TEXT,
  SITE_ID,
  startFixtureUpstream,
} from './isr-build-check.mjs';
import { standaloneAppDir } from './build-seed-dates.mjs';

const UPSTREAM_PORT = 4711;
const APP_PORT = 4713;
const WINDOW_S = 300;

/** The listed item page and its item's title before and after the save. */
const ITEM_PATH = '/blog/first-loaf';
const ITEM_BEFORE = 'First loaf';
const ITEM_AFTER = 'Rye loaf';

/** The three stored routes read on the fresh copy, each with its words before and after the save. */
const ROUTES = [
  { path: '/', before: HOME_BEFORE_TEXT, after: HOME_AFTER_TEXT },
  { path: '/menu', before: MENU_ITEM_BEFORE, after: MENU_ITEM_AFTER },
  { path: ITEM_PATH, before: ITEM_BEFORE, after: ITEM_AFTER },
];

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outArg = process.argv.indexOf('--out');
const outDir = outArg > -1 ? process.argv[outArg + 1] : fs.mkdtempSync(path.join(os.tmpdir(), 'f698-repro-'));
const seedDatingOff = process.argv.includes('--seed-dating-off');
fs.mkdirSync(outDir, { recursive: true });
const summary = { head: null, seedDatingOff, S: null, E: null, stamp: null, appRel: null, reads: [], controls: {}, verdict: null };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(cmd, args, opts) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32', ...opts });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
  });
}

async function get(p) {
  const at = Date.now();
  try {
    const res = await fetch(`http://127.0.0.1:${APP_PORT}${p}`, { signal: AbortSignal.timeout(30_000) });
    const body = await res.text();
    const h = (n) => res.headers.get(n);
    return { path: p, at, status: res.status, cache: h('x-nextjs-cache'), cacheControl: h('cache-control'), etag: h('etag'), age: h('age'), body };
  } catch (err) {
    return { path: p, at, status: 0, error: String(err?.cause?.code ?? err?.name) };
  }
}

/** 'new', 'old' or 'neither' for a read of `route` (the new words are checked first: "Welcome" is in the new home line). */
function wordsOf(route, body) {
  const text = body ?? '';
  return text.includes(route.after) ? 'new' : text.includes(route.before) ? 'old' : 'neither';
}

/** The newest file time among the seed files of a server/app tree. */
function newestSeedTime(dir) {
  let newest = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(?:html|rsc|meta|body)$/.test(e.name)) newest = Math.max(newest, fs.statSync(p).mtimeMs);
    }
  };
  walk(dir);
  return newest;
}

/**
 * A fresh instance copy: the standalone output with its static and public
 * files, every file time now. Returns the folder `server.js` runs in
 * (`<dest>/<relativeAppDir>`) and the copied seed's skew from now.
 */
function freshCopy(label) {
  const dest = path.join(outDir, `instance-${label}`);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(path.join(root, '.next', 'standalone'), dest, { recursive: true });
  const serverDir = path.join(dest, summary.appRel);
  fs.cpSync(path.join(root, '.next', 'static'), path.join(serverDir, '.next', 'static'), { recursive: true });
  if (fs.existsSync(path.join(root, 'public'))) fs.cpSync(path.join(root, 'public'), path.join(serverDir, 'public'), { recursive: true });
  const now = new Date();
  const touch = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) touch(p);
      else fs.utimesSync(p, now, now);
    }
  };
  touch(dest);
  const seed = path.join(serverDir, '.next', 'server', 'app', 'index.html');
  const skewMs = Math.abs(fs.statSync(seed).mtimeMs - Date.now());
  return { dir: serverDir, skewMs };
}

/** `server.js` in `dir`; with `logFile`, its output is kept there. */
function startServer(dir, env, logFile) {
  const out = logFile ? fs.openSync(logFile, 'w') : 'ignore';
  return spawn(process.execPath, ['server.js'], { cwd: dir, env: { ...env, PORT: String(APP_PORT), HOSTNAME: '127.0.0.1' }, stdio: ['ignore', out, out] });
}
async function waitUp() {
  for (let i = 0; i < 120; i += 1) {
    if ((await get('/robots.txt')).status > 0) return true;
    await sleep(500);
  }
  return false;
}
async function stop(server) {
  server.kill('SIGTERM');
  for (let i = 0; i < 40 && (await get('/robots.txt')).status > 0; i += 1) await sleep(250);
}

function finish(verdict, code) {
  summary.verdict = verdict;
  const file = path.join(outDir, `summary-${new Date().toISOString().replace(/[:.]/g, '')}.json`);
  fs.writeFileSync(file, JSON.stringify(summary, (k, v) => (k === 'body' ? undefined : v), 2));
  console.log(`${verdict}: summary ${file}`);
  process.exit(code);
}

async function main() {
  summary.head = (await run('git', ['rev-parse', 'HEAD'], { cwd: root })).out.trim();
  const items = FIXTURE_ITEMS.map((item) => structuredClone(item));
  const state = {
    homeTitle: HOME_BEFORE_TEXT,
    updatedAt: '2026-11-01T00:00:00.000Z',
    storedMenu: true,
    menuItems: [{ _id: '6a0000000000000000000e01', objectValue: { title: MENU_ITEM_BEFORE, description: 'Sharp and sweet' }, publishDate: '2026-10-01T00:00:00.000Z' }],
  };
  const upstream = await startFixtureUpstream({ log: () => {}, state, items });
  const env = {
    ...process.env,
    NEXT_PUBLIC_CLIENT_API: `http://127.0.0.1:${UPSTREAM_PORT}`,
    SITE_ID,
    API_KEY: 'fixture-key',
    NEXT_PUBLIC_SENTRY_DSN: '',
    NEXT_TELEMETRY_DISABLED: '1',
    SITE_RENDER_MODE: 'isr',
    NEXT_PRIVATE_STANDALONE: 'true',
    SITE_CACHE_TTL_SECONDS: '300',
  };
  delete env.VIVREAL_SEED_DATING;
  // The kept mutation by its own switch: the build dates no seed.
  if (seedDatingOff) env.VIVREAL_SEED_DATING = 'off';

  fs.rmSync(path.join(root, '.next'), { recursive: true, force: true });
  summary.S = Date.now();
  const build = await run('npm', ['run', 'build'], { cwd: root, env });
  fs.writeFileSync(path.join(outDir, 'build.log'), build.out);
  if (build.code !== 0) finish(`VOID (the build exited ${build.code})`, 2);
  if (!fs.existsSync(path.join(root, '.next', 'standalone'))) finish('VOID (no standalone output, so E cannot be read)', 2);
  const standaloneApp = standaloneAppDir(root);
  const appDir = standaloneApp === null ? null : path.join(standaloneApp, '.next', 'server', 'app');
  if (appDir === null || !fs.existsSync(appDir)) finish('VOID (the standalone copy is not where Next says, so E cannot be read)', 2);
  summary.appRel = path.relative(path.join(root, '.next', 'standalone'), standaloneApp);
  summary.E = newestSeedTime(appDir);
  if (!summary.E) finish('VOID (E cannot be read)', 2);
  try {
    summary.stamp = JSON.parse(fs.readFileSync(path.join(appDir, 'index.meta'), 'utf8')).routeCacheLastModified ?? null;
  } catch {
    summary.stamp = null;
  }
  const notFoundMeta = path.join(appDir, '_not-found.meta');
  const notFoundBefore = fs.existsSync(notFoundMeta) ? fs.readFileSync(notFoundMeta, 'utf8') : null;

  // C2: straight after the build, a fresh copy, data unchanged.
  const c2 = freshCopy('c2');
  let server = startServer(c2.dir, env);
  if (!(await waitUp())) finish('VOID (the C2 server did not come up)', 2);
  const c2Read = await get('/about');
  await stop(server);
  summary.controls.C2 = { sinceS: Math.round((c2Read.at - summary.S) / 1000), cache: c2Read.cache, status: c2Read.status, pass: c2Read.status === 200 && c2Read.cache === 'HIT' };
  if (c2Read.at - summary.S >= 240_000) finish('VOID (C2 read 240 s or more after S)', 2);

  // The data changes; no webhook (a new instance never receives one): the home
  // line, the menu item, the listed item, and a page saved after the build (C5).
  state.homeTitle = HOME_AFTER_TEXT;
  state.menuItems = [{ ...state.menuItems[0], objectValue: { ...state.menuItems[0].objectValue, title: MENU_ITEM_AFTER } }];
  items[0].objectValue.title = ITEM_AFTER;
  state.newPage = true;
  state.updatedAt = new Date().toISOString();
  const waitMs = summary.E + (WINDOW_S + 5) * 1000 - Date.now();
  if (waitMs > 0) await sleep(waitMs);

  const fresh = freshCopy('fresh');
  if (fresh.skewMs > 5000) finish('VOID (the copied seed\'s file time is not within 5 s of now)', 2);
  server = startServer(fresh.dir, env, path.join(outDir, 'server-fresh.log'));
  if (!(await waitUp())) finish('VOID (the fresh server did not come up)', 2);
  for (let i = 0; i < 4; i += 1) {
    for (const route of ROUTES) summary.reads.push(await get(route.path));
    await sleep(2000);
  }
  // C5: the page saved after the build, served within one probe interval, and
  // listed by the first `/` answer above.
  let c5Read = null;
  for (let i = 0; i < 4; i += 1) {
    c5Read = await get(`/${NEW_PAGE_SLUG}`);
    if (c5Read.status === 200 && (c5Read.body ?? '').includes(NEW_PAGE_TEXT)) break;
    await sleep(2000);
  }
  await stop(server);
  const firstHome = summary.reads.find((r) => r.path === '/');
  const listed = (firstHome?.body ?? '').includes(`href="/${NEW_PAGE_SLUG}"`);
  const served = c5Read?.status === 200 && (c5Read.body ?? '').includes(NEW_PAGE_TEXT);
  summary.controls.C5 = { served, listed, status: c5Read?.status, pass: served && listed };

  // C3 before C1: C1 regenerates pages into the ORIGINAL standalone folder, and a copy made after it would carry them.
  // C3: the Client refuses everything; a fresh copy's first `/menu` is the build's content, never a 5xx.
  state.allDown = true;
  const c3 = freshCopy('c3');
  const c3Log = path.join(outDir, 'server-c3.log');
  server = startServer(c3.dir, env, c3Log);
  if (await waitUp()) {
    const r = await get('/menu');
    await sleep(500);
    const floorLines = fs.readFileSync(c3Log, 'utf8').split('\n').filter((l) => l.includes('"event":"site.snapshot.floor"'));
    const words = wordsOf(ROUTES[1], r.body);
    summary.controls.C3 = { status: r.status, cache: r.cache, words, floorLines: floorLines.length, pass: r.status === 200 && words === 'old' && floorLines.length > 0 };
  } else {
    summary.controls.C3 = { pass: false, error: 'the C3 server did not come up' };
  }
  await stop(server);
  state.allDown = false;
  // C1: the ORIGINAL build directory, file times kept (older than the window now).
  server = startServer(standaloneApp, env);
  if (await waitUp()) {
    const c1 = {};
    for (const route of ROUTES.slice(0, 2)) {
      const r = await get(route.path);
      c1[route.path] = { cache: r.cache, words: wordsOf(route, r.body) };
    }
    summary.controls.C1 = { ...c1, pass: Object.values(c1).every((r) => r.words === 'new' && r.cache === 'REVALIDATED') };
  }
  await stop(server);
  summary.controls.C6 = { notFoundUnchanged: notFoundBefore === null || fs.readFileSync(notFoundMeta, 'utf8') === notFoundBefore };
  summary.controls.C6.pass = summary.controls.C6.notFoundUnchanged;

  upstream.close();

  for (const r of summary.reads) r.words = wordsOf(ROUTES.find((route) => route.path === r.path), r.body);
  const firsts = ROUTES.map((route) => summary.reads.find((r) => r.path === route.path) ?? {});
  const laters = summary.reads.filter((r) => !firsts.includes(r));
  const controlsPass = ['C1', 'C2', 'C3', 'C5', 'C6'].every((c) => summary.controls[c]?.pass === true);
  for (const r of firsts) console.log(`first ${r.path}: ${r.status} ${r.cache} ${r.words}`);
  for (const [name, c] of Object.entries(summary.controls)) console.log(`${name}: ${c.pass ? 'PASS' : 'FAIL'} ${JSON.stringify({ ...c, pass: undefined })}`);
  if (firsts.every((r) => r.words === 'old' && r.cache === 'HIT')) finish('RED (a new instance answered the build\'s old copy as fresh, on every route)', 1);
  if (firsts.every((r) => r.words === 'new' && r.cache === 'REVALIDATED') && laters.every((r) => r.words === 'new' && r.cache === 'HIT') && controlsPass) {
    finish('GREEN (every first answer rendered the new words, then HIT; C1, C2, C3, C5, C6 hold)', 0);
  }
  finish(`UNEXPECTED (first answers ${firsts.map((r) => `${r.path} ${r.words} ${r.cache} ${r.status}`).join('; ')}; controls ${controlsPass ? 'hold' : 'do not all hold'})`, 1);
}

await main();
