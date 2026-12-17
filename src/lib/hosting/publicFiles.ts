/**
 * The files of `public/`, the one set the shared server's gate serves with no edge secret besides
 * `/_next/static/*` (release E, hosting design 6.3): the same build bytes for every site. Read once
 * per process from `public/` under the server's working folder (the standalone bundle carries a copy
 * there); a folder that cannot be read gives an empty set, so every path is checked.
 */
import fs from 'node:fs';
import path from 'node:path';

let files: ReadonlySet<string> | null = null;

function listPublicFiles(): ReadonlySet<string> {
  const root = path.join(process.cwd(), 'public');
  const out = new Set<string>();
  try {
    for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const rel = path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/');
      out.add(`/${rel}`);
    }
  } catch (err) {
    console.error(`[siteGate] public files unreadable (${err instanceof Error ? err.name : typeof err}); every path is checked`);
  }
  return out;
}

export function isPublicFile(pathname: string): boolean {
  files ??= listPublicFiles();
  if (files.has(pathname)) return true;
  try {
    return files.has(decodeURIComponent(pathname));
  } catch {
    // A malformed escape is never one of the files.
    return false;
  }
}
