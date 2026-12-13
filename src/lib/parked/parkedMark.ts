/**
 * TPL-3 (release E walk, W1-D-B5): the mark a parked host answers at `/icon` and `/apple-icon`.
 *
 * The root icon files (`src/app/icon.tsx`, `src/app/apple-icon.tsx`) add their links to every route
 * under the app, the parked root layout included, and a file-based icon outranks a page's
 * `metadata.icons`, so the holding page cannot drop them. The gate answered a parked host only at
 * `/` and the subscribe post, so both links were a 404 (Firefox counts it in the console). The gate
 * now decides `parked-icon` for a read of either path, and the middleware answers the static Vivreal
 * mark from `public/`: the same bytes for every parked host, never the site's icon, and no site read.
 *
 * Read once per process from `public/` under the server's working folder, as `publicFiles.ts` reads
 * that folder (the standalone bundle carries a copy there). A file that cannot be read answers null,
 * and the middleware answers the parked 404 it answered before; a failed read is not kept, so the
 * next request tries again.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

/** The Vivreal mark in `public/`, a PNG. */
export const PARKED_MARK_FILE = 'vrlogo.png';

/** R-PARK 3.3's `s-maxage=30`, the holding page's own. */
export const PARKED_MARK_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'content-type': 'image/png',
  'cache-control': 's-maxage=30',
});

let held: Uint8Array<ArrayBuffer> | null = null;

export async function readParkedMark(root: string = process.cwd()): Promise<Uint8Array<ArrayBuffer> | null> {
  if (held) return held;
  try {
    held = new Uint8Array(await fs.readFile(path.join(root, 'public', PARKED_MARK_FILE)));
    return held;
  } catch (err) {
    console.error(`[parkedMark] ${PARKED_MARK_FILE} unreadable (${err instanceof Error ? err.name : typeof err}); the parked icon answers 404`);
    return null;
  }
}
