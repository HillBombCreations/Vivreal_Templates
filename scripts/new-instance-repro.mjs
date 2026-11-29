#!/usr/bin/env node
/**
 * new-instance-repro: the F698 red proof (release D, vivreal-hq
 * design-f698-stale-first-answer.md 8.1; walk row W-698-1). NOT in `npm test`:
 * a full standalone build and a wait past one 300 s window. One heavy run
 * (P-heavy-runs). No production call, no real key, no Studio edit.
 *
 *   node scripts/new-instance-repro.mjs [--out <absolute dir>]
 *
 * WHAT IT SHOWS. A new site server (a fresh copy of the standalone output with
 * every file time set to now, the stand-in for Amplify's per-instance copy)
 * answering a stored page whose data changed after the build:
 *  - on the release C head (no seed dating) its first answer is the BUILD's old
 *    words with `x-nextjs-cache: HIT` (RED, exit 1);
 *  - on the release D head the build dated its seeds, so the first answer is the
 *    new words with `REVALIDATED`, then `HIT` (GREEN, exit 0).
 * VOID (exit 2, neither PASS nor FAIL) when E cannot be read, C2 reads 240 s or
 * more after S, or the copied seed's file time is not within 5 s of now.
 *
 * The fixture is the ISR build check's (`isr-build-check.mjs`): the stored home
 * page `/` reads "Welcome", then the stub renames it to the new season line;
 * `/about` never changes (C2's control). Controls: C1 a server from the
 * ORIGINAL build directory (old file times) answers the new words on both
 * heads (the copied file time, not the data, decides); C2 a fresh copy straight
 * after the build answers `/about` with `HIT` (nothing renders inside the
 * window); C6 `/_not-found`'s meta is byte for byte the build's.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME_AFTER_TEXT, HOME_BEFORE_TEXT, SITE_ID, startFixtureUpstream } from './isr-build-check.mjs';

const UPSTREAM_PORT = 4711;
const APP_PORT = 4713;
const WINDOW_S = 300;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outArg = process.argv.indexOf('--out');
const outDir = outArg > -1 ? process.argv[outArg + 1] : fs.mkdtempSync(path.join(os.tmpdir(), 'f698-repro-'));
fs.mkdirSync(outDir, { recursive: true });
const summary = { head: null, S: null, E: null, stamp: null, reads: [], controls: {}, verdict: null };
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

/** A fresh instance copy: the standalone output with its static and public files, every file time now. */
function freshCopy(label) {
  const dest = path.join(outDir, `instance-${label}`);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(path.join(root, '.next', 'standalone'), dest, { recursive: true });
  fs.cpSync(path.join(root, '.next', 'static'), path.join(dest, '.next', 'static'), { recursive: true });
  if (fs.existsSync(path.join(root, 'public'))) fs.cpSync(path.join(root, 'public'), path.join(dest, 'public'), { recursive: true });
  const now = new Date();
  const touch = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) touch(p);
      else fs.utimesSync(p, now, now);
    }
  };
  touch(dest);
  const seed = path.join(dest, '.next', 'server', 'app', 'index.html');
  const skewMs = Math.abs(fs.statSync(seed).mtimeMs - Date.now());
  return { dest, skewMs };
}

function startServer(dir, env) {
  return spawn(process.execPath, ['server.js'], { cwd: dir, env: { ...env, PORT: String(APP_PORT), HOSTNAME: '127.0.0.1' }, stdio: 'ignore' });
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
  const state = { homeTitle: HOME_BEFORE_TEXT, updatedAt: '2026-11-01T00:00:00.000Z' };
  const upstream = await startFixtureUpstream({ log: () => {}, state });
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

  fs.rmSync(path.join(root, '.next'), { recursive: true, force: true });
  summary.S = Date.now();
  const build = await run('npm', ['run', 'build'], { cwd: root, env });
  fs.writeFileSync(path.join(outDir, 'build.log'), build.out);
  if (build.code !== 0) finish(`VOID (the build exited ${build.code})`, 2);
  const appDir = path.join(root, '.next', 'standalone', '.next', 'server', 'app');
  if (!fs.existsSync(appDir)) finish('VOID (no standalone output, so E cannot be read)', 2);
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
  let server = startServer(c2.dest, env);
  if (!(await waitUp())) finish('VOID (the C2 server did not come up)', 2);
  const c2Read = await get('/about');
  await stop(server);
  summary.controls.C2 = { sinceS: Math.round((c2Read.at - summary.S) / 1000), cache: c2Read.cache, status: c2Read.status };
  if (c2Read.at - summary.S >= 240_000) finish('VOID (C2 read 240 s or more after S)', 2);

  // The data changes; no webhook (a new instance never receives one).
  state.homeTitle = HOME_AFTER_TEXT;
  state.updatedAt = new Date().toISOString();
  const waitMs = summary.E + (WINDOW_S + 5) * 1000 - Date.now();
  if (waitMs > 0) await sleep(waitMs);

  const fresh = freshCopy('fresh');
  if (fresh.skewMs > 5000) finish('VOID (the copied seed\'s file time is not within 5 s of now)', 2);
  server = startServer(fresh.dest, env);
  if (!(await waitUp())) finish('VOID (the fresh server did not come up)', 2);
  for (let i = 0; i < 4; i += 1) {
    summary.reads.push(await get('/'));
    await sleep(2000);
  }
  await stop(server);

  // C1: the ORIGINAL build directory, file times kept (older than the window now).
  server = startServer(path.join(root, '.next', 'standalone'), env);
  if (await waitUp()) {
    const r = await get('/');
    summary.controls.C1 = { cache: r.cache, newWords: (r.body ?? '').includes(HOME_AFTER_TEXT) };
  }
  await stop(server);
  summary.controls.C6 = { notFoundUnchanged: notFoundBefore === null || fs.readFileSync(notFoundMeta, 'utf8') === notFoundBefore };
  upstream.close();

  const first = summary.reads[0] ?? {};
  for (const r of summary.reads) r.words = (r.body ?? '').includes(HOME_AFTER_TEXT) ? 'new' : (r.body ?? '').includes(HOME_BEFORE_TEXT) ? 'old' : 'neither';
  if (first.words === 'old' && first.cache === 'HIT') finish('RED (a new instance answered the build\'s old copy as fresh)', 1);
  if (first.words === 'new' && first.cache === 'REVALIDATED') finish('GREEN (the first answer rendered the new words)', 0);
  finish(`UNEXPECTED (first answer ${first.words} ${first.cache} ${first.status})`, 1);
}

await main();
