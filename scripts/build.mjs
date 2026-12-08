#!/usr/bin/env node
/**
 * build: `npm run build` for the shared site server and the two front-door builds (release E,
 * hosting design 6.3). It replaces `build-with-snapshot.mjs`: the build-time snapshot went with
 * the move (one server serves many sites, and each site's floor is kept as the server reads it,
 * `src/lib/api/floor/siteFloor.ts`), so there is no preflight read, no recording and no snapshot
 * file. The wrapper's other jobs stay, in this order, each only after the one before succeeded:
 *
 *  1. `next build`. A failed build exits with its own code, and nothing below runs.
 *  2. SOURCE MAPS (W-TPL-SIZE, `./build-source-maps.mjs`): every `.map` under `.next` outside the
 *     cache is removed. A failed removal stops the build and names the error and its path (F255
 *     item 1: the code alone did not say which file).
 *  3. SEED DATING (F698, release D, `./build-seed-dates.mjs`), unchanged.
 *  4. THE OUTPUT SIZE (TPL-FRONTDOOR-SIZE): `.next/trace` is removed, then everything under `.next`
 *     except `.next/cache` (what Amplify counts) is measured and printed. On a front-door build
 *     (`VIVREAL_SITE_MODE=fixed`), over Amplify's 230,686,720-byte cap the build STOPS before the
 *     upload, naming the largest parts; the shared server's package is held to Lambda's limit by
 *     `pack-origin.sh` instead. This is a
 *     measurement of the whole output, so it needs no fitted base (F255 item 2: the old guard
 *     estimated a fixed base plus the prerendered pages, and that base went stale with the move).
 *
 * Returns the process exit code from `main`; every dependency is injectable so `build.test.mjs`
 * runs the real control flow. Plain JavaScript, no dependency: it runs inside `npm run build` on
 * the build image, which cannot import TypeScript.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { removeSourceMaps } from './build-source-maps.mjs';
import { dateBuildSeeds, SEED_DATING_ENV, SEED_OFF_LINE, SeedDatingRefusal, seedDatedLine, seedDatingMode } from './build-seed-dates.mjs';

/** The site mode setting and its front-door value (src/lib/hosting/siteMode.ts, which this plain JS cannot import). */
export const SITE_MODE_ENV = 'VIVREAL_SITE_MODE';
export const FIXED_SITE_MODE = 'fixed';

/** Amplify's limit on the build output, from its own error message. */
export const AMPLIFY_OUTPUT_CAP_BYTES = 230_686_720;

/**
 * Bytes under `<root>/.next` except `.next/cache`, the share Amplify counts against its cap, with
 * the five largest top-level entries. Symbolic links count as themselves, never followed. A
 * missing `.next` measures 0.
 */
export function measureBuildOutput(root) {
  const nextDir = path.join(root, '.next');
  const cacheDir = path.join(nextDir, 'cache');
  const byTop = new Map();
  let bytes = 0;
  const walk = (dir, top) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      if (err?.code === 'ENOENT') return;
      throw err;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const name = top ?? entry.name;
      if (entry.isDirectory()) {
        if (full !== cacheDir) walk(full, name);
        continue;
      }
      const size = fs.lstatSync(full).size;
      bytes += size;
      byTop.set(name, (byTop.get(name) ?? 0) + size);
    }
  };
  walk(nextDir, null);
  const largest = [...byTop.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  return { bytes, largest };
}

/** The verdict and the job-log line for one measurement; the line always prints. */
export function judgeBuildOutput({ bytes, largest }, cap = AMPLIFY_OUTPUT_CAP_BYTES) {
  const top = largest.map(([name, b]) => `${name} ${b}`).join(', ');
  const line = `build size: ${bytes} bytes of Amplify's ${cap} (.next without its cache); largest: ${top || 'none'}`;
  if (bytes > cap) return { ok: false, line: `${line}. STOP: over the output cap, nothing is uploaded; the previous deployment stays live` };
  return { ok: true, line };
}

/** Removes `.next/trace` (a build log, never read by the server). Returns the bytes removed. */
export function removeTrace(root) {
  const trace = path.join(root, '.next', 'trace');
  let size;
  try {
    size = fs.lstatSync(trace).size;
  } catch (err) {
    if (err?.code === 'ENOENT') return 0;
    throw err;
  }
  fs.rmSync(trace, { force: true });
  return size;
}

function loadNextEnv(root) {
  try {
    const nextRequire = createRequire(createRequire(path.join(root, 'package.json')).resolve('next/package.json'));
    nextRequire('@next/env').loadEnvConfig(root, false, { info() {}, error: (...a) => console.error(...a) });
  } catch (err) {
    // Without @next/env the wrapper still has the process env, which is all an Amplify build has
    // anyway (`.env.production` is written FROM it).
    console.error(`build: could not load .env files (${err?.message ?? err})`);
  }
}

function defaultSpawnBuild({ root, env }) {
  const nextBin = createRequire(path.join(root, 'package.json')).resolve('next/dist/bin/next');
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [nextBin, 'build', '--turbopack'], { cwd: root, env, stdio: 'inherit' });
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
    child.on('error', () => resolve(1));
  });
}

/** Names a failure without a value: its class, its message and the path it carries, if any. */
function describeError(err) {
  const where = typeof err?.path === 'string' ? ` at ${err.path}` : '';
  return `${err?.code ?? err?.name ?? 'Error'}: ${err?.message ?? String(err)}${where}`;
}

export async function main(deps = {}) {
  const root = deps.root ?? process.cwd();
  const env = deps.env ?? process.env;
  const log = deps.log ?? ((line) => console.log(line));
  const logError = deps.logError ?? ((line) => console.error(line));
  if (!deps.env) loadNextEnv(root);

  // F698: the switch is read before the build, so a bad value costs seconds, not a build.
  const seedMode = seedDatingMode(env[SEED_DATING_ENV]);
  if (seedMode === null) {
    logError(`build seeds: REFUSED switch ${SEED_DATING_ENV} (use on or off); the previous deployment stays live`);
    return 1;
  }

  // F698: the build's instant, taken immediately before `next build` starts.
  const stampMs = (deps.now ?? Date.now)();
  const code = await (deps.spawnBuild ?? defaultSpawnBuild)({ root, env });
  if (code !== 0) {
    logError(`build: next build exited ${code}`);
    return code;
  }

  // After `next build` has exited, never during it (./build-source-maps.mjs).
  let maps;
  try {
    maps = (deps.removeSourceMaps ?? removeSourceMaps)(root);
  } catch (err) {
    logError(`source maps: FAILED to remove them (${describeError(err)}); the previous deployment stays live`);
    return 1;
  }
  log(`source maps: removed ${maps.files} files, ${maps.bytes} bytes from the build output`);

  if (seedMode === 'off') {
    log(SEED_OFF_LINE);
  } else {
    try {
      log(seedDatedLine((deps.dateBuildSeeds ?? dateBuildSeeds)({ root, stampMs }), stampMs));
    } catch (err) {
      logError(err instanceof SeedDatingRefusal ? `${err.message}; the previous deployment stays live` : `build seeds: REFUSED error ${err?.name ?? 'Error'}; the previous deployment stays live`);
      return 1;
    }
  }

  try {
    log(`build trace: removed ${(deps.removeTrace ?? removeTrace)(root)} bytes`);
    const measured = (deps.measureBuildOutput ?? measureBuildOutput)(root);
    // Amplify's cap binds the two front-door builds only (the fixed mode). The shared server is not an Amplify
    // build: its standalone package is held to Lambda's limit by scripts/pack-origin.sh (TPL-ZIP-LINKS).
    if (env[SITE_MODE_ENV] !== FIXED_SITE_MODE) {
      log(`build size: ${measured.bytes} bytes (.next without its cache), the shared server; its package is checked against Lambda's limit by scripts/pack-origin.sh`);
      return 0;
    }
    const size = judgeBuildOutput(measured, deps.capBytes);
    if (!size.ok) {
      logError(size.line);
      return 1;
    }
    log(size.line);
  } catch (err) {
    logError(`build size: FAILED to measure the output (${describeError(err)}); the previous deployment stays live`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then((code) => process.exit(code));
}
