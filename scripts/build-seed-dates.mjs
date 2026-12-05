/**
 * build-seed-dates: date every stored page the build wrote at the build (F698,
 * release D, vivreal-hq design-f698-stale-first-answer.md 6, 7; SV-31).
 *
 * WHY. Next 16.4.5 dates a build copy by `meta.routeCacheLastModified ??` its
 * file time (`next/dist/server/lib/incremental-cache/file-system-cache.js`), and
 * a build copy carries no `routeCacheLastModified`. Amplify gives every new
 * instance its own copy of the output, so each copy's file time is that
 * instance's start: a new instance answered the build's old copy of a changed
 * page for up to 300 s as fresh, however old the build was. Writing the build's
 * own instant into each stored page's `.meta` makes Next judge it by its real
 * age: older than its window, it renders on its first request, younger, it is
 * served as before.
 *
 * WHICH. Every `prerender-manifest.json` `routes` key whose
 * `initialRevalidateSeconds` is a number (never a route with `false`, such as
 * `/_not-found` and `/favicon.ico`), in `.next/server/app` and, when present,
 * the standalone copy, `.next/standalone/<relativeAppDir>/.next/server/app`
 * (`seedAppDirs`; D-78: nested under a parent tracing root, or refused).
 *
 * PLAN FIRST, WRITE AFTER. Every meta is read and checked before any is
 * written; a listed route with no meta, a meta that is not JSON, or one that
 * already carries `routeCacheLastModified` (Next has started dating seeds
 * itself, so F698 must be re-checked) refuses with a named error and writes
 * nothing. Each write goes through a temp file and a rename, then is read back.
 *
 * THE SWITCH. `VIVREAL_SEED_DATING` from the build environment, trimmed and case
 * blind: unset, empty or `on` dates; `off` skips (the per-app rollback); any
 * other value fails the build, naming the switch.
 *
 * Plain JavaScript, no dependency: the build image's Node cannot import TypeScript.
 */
import fs from 'node:fs';
import path from 'node:path';

export const SEED_DATING_ENV = 'VIVREAL_SEED_DATING';
export const SEED_DATE_FIELD = 'routeCacheLastModified';

/** A refusal that leaves every meta as it was. `check` names what failed. */
export class SeedDatingRefusal extends Error {
  constructor(check, route) {
    super(`build seeds: REFUSED ${check} ${route}`);
    this.name = 'SeedDatingRefusal';
    this.check = check;
    this.route = route;
  }
}

/** The switch: 'on', 'off', or null for a value the build must refuse. */
export function seedDatingMode(value) {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (v === '' || v === 'on') return 'on';
  if (v === 'off') return 'off';
  return null;
}

/** The seed `.meta` for a manifest route under one `server/app` directory (`index.meta` for `/`). */
export function seedMetaPath(appDir, route) {
  const rel = route === '/' ? 'index' : route.replace(/^\//, '');
  return path.join(appDir, ...rel.split('/')) + '.meta';
}

/**
 * D-78: where Next put this app inside its standalone copy, from the build's own
 * `.next/required-server-files.json` (`relativeAppDir`, the app's path from
 * Next's tracing root). Empty when the root is the app itself, as on Amplify;
 * a folder such as `_wt/templates` when Next inferred a parent root (a lockfile
 * above the app). With no such file the flat place is assumed, which
 * `seedAppDirs` then refuses unless the copy is there. Null when the value is
 * not a plain path inside the copy.
 */
export function standaloneAppDir(root) {
  let relativeAppDir = '';
  const file = path.join(root, '.next', 'required-server-files.json');
  if (fs.existsSync(file)) {
    try {
      relativeAppDir = JSON.parse(fs.readFileSync(file, 'utf8'))?.relativeAppDir;
    } catch {
      return null;
    }
  }
  if (typeof relativeAppDir !== 'string' || path.isAbsolute(relativeAppDir)) return null;
  const standaloneRoot = path.join(root, '.next', 'standalone');
  const appDir = path.resolve(standaloneRoot, relativeAppDir);
  const inside = path.relative(standaloneRoot, appDir);
  if (inside.startsWith('..') || path.isAbsolute(inside)) return null;
  return appDir;
}

/**
 * The `server/app` directories this build holds: the build's own, then the
 * standalone copy if any, at `.next/standalone/<relativeAppDir>/.next/server/app`
 * (D-78: a parent tracing root nests it; the copy `server.js` serves was left
 * unstamped while the log read "dated 12 of 12"). A standalone folder with no
 * such copy refuses (`standalone-copy-missing`, naming the path looked for).
 */
export function seedAppDirs(root) {
  const own = path.join(root, '.next', 'server', 'app');
  if (!fs.existsSync(path.join(root, '.next', 'standalone'))) return [own];
  const appDir = standaloneAppDir(root);
  const copy = appDir === null ? null : path.join(appDir, '.next', 'server', 'app');
  if (copy === null || !fs.existsSync(copy)) {
    const lookedFor = copy === null ? '.next/required-server-files.json relativeAppDir' : path.relative(root, copy).split(path.sep).join('/');
    throw new SeedDatingRefusal('standalone-copy-missing', lookedFor);
  }
  return [own, copy];
}

/**
 * Date every stored page at `stampMs` (epoch ms). Returns `{ dated, total, copies }`:
 * `total` the manifest routes with a numeric revalidate, `dated` how many were
 * dated in each copy, `copies` how many `server/app` directories were written.
 */
export function dateBuildSeeds({ root, stampMs }) {
  if (!Number.isFinite(stampMs)) throw new SeedDatingRefusal('stamp-not-a-number', String(stampMs));
  const manifestPath = path.join(root, '.next', 'prerender-manifest.json');
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    throw new SeedDatingRefusal('manifest-unreadable', '.next/prerender-manifest.json');
  }
  const routes = Object.entries(manifest?.routes ?? {})
    .filter(([, r]) => typeof r?.initialRevalidateSeconds === 'number')
    .map(([route]) => route);
  const dirs = seedAppDirs(root);

  // Plan: read and check everything first.
  const planned = [];
  for (const dir of dirs) {
    for (const route of routes) {
      const file = seedMetaPath(dir, route);
      let text;
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch {
        throw new SeedDatingRefusal('missing-meta', route);
      }
      let meta;
      try {
        meta = JSON.parse(text);
      } catch {
        throw new SeedDatingRefusal('meta-not-json', route);
      }
      if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) throw new SeedDatingRefusal('meta-not-json', route);
      if (Object.hasOwn(meta, SEED_DATE_FIELD)) throw new SeedDatingRefusal('already-dated', route);
      planned.push({ file, route, meta });
    }
  }

  // Write: every other key unchanged, through a temp file and a rename, read back.
  for (const { file, route, meta } of planned) {
    const next = JSON.stringify({ ...meta, [SEED_DATE_FIELD]: stampMs });
    const tmp = `${file}.seed-dating.tmp`;
    fs.writeFileSync(tmp, next);
    fs.renameSync(tmp, file);
    const back = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (back[SEED_DATE_FIELD] !== stampMs) throw new SeedDatingRefusal('read-back', route);
  }
  return { dated: routes.length, total: routes.length, copies: dirs.length };
}

/** The job log's one line for a dated build; D-78: it counts the copies stamped. */
export function seedDatedLine({ dated, total, copies }, stampMs) {
  return `build seeds: dated ${dated} of ${total} stored pages at ${new Date(stampMs).toISOString()} (${copies} ${copies === 1 ? 'copy' : 'copies'})`;
}

export const SEED_OFF_LINE = `build seeds: OFF by ${SEED_DATING_ENV}`;
