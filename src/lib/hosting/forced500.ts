/**
 * TPL-FORCED-500 (release E; hq #177 review pass 1 B4, walk rows H-PARKED-FLIP and SP-SERVER-500): the
 * walk harness forces ONE 500 from the shared server and reads its headers, because a 500 made by the
 * walk's own router would fake the very layer the row reads.
 *
 * PRODUCTION NEVER SETS `VIVREAL_TEST_FORCE_500_FILE`. Only the walk's launcher starts the shared server
 * with it, naming a file under its own folder (`node e2e.js server-500 arm` writes the file, `clear`
 * removes it). Unset or empty, this reads no file at all and answers false, so a production request
 * pays one property read and nothing else.
 *
 * Armed, the first request to remove the file takes the 500: `unlinkSync` is the one-shot, so of any
 * number of requests exactly one succeeds and every other sees ENOENT. Shared mode only: a front-door
 * build (fixed mode) ignores an armed file. ESLint lets no other file under `src/` read the variable
 * (eslint-rules/hosting-boundaries.mjs).
 */
import fs from 'node:fs';
import { currentSiteMode } from './siteMode.ts';

export const FORCE_500_FILE_ENV = 'VIVREAL_TEST_FORCE_500_FILE';

/** The one call this makes on the file system. */
export type Forced500Fs = Pick<typeof fs, 'unlinkSync'>;

let failureLogged = false;

/**
 * Whether this request takes the armed 500. False in fixed mode, with the variable unset or empty (no
 * file read), or when no file is armed (ENOENT: none armed, or another request took it). Any other
 * error is logged once per process, naming only its code, and answers false.
 */
export function takeForced500(
  env: Readonly<Record<string, string | undefined>> = process.env,
  fsImpl: Forced500Fs = fs,
  log: (line: string) => void = (line) => console.log(line),
): boolean {
  if (currentSiteMode() !== 'shared') return false;
  const file = env.VIVREAL_TEST_FORCE_500_FILE;
  if (!file) return false;
  try {
    fsImpl.unlinkSync(file);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code; // a file system error carries its code; anything else reads undefined
    if (code === 'ENOENT') return false;
    if (!failureLogged) {
      failureLogged = true;
      log(JSON.stringify({ event: 'site.forced500.unreadable', code: code ?? 'unknown' }));
    }
    return false;
  }
}

/** Test only: forget that a failure was logged, so each test sees the first-failure line. */
export function __resetForced500ForTests(): void {
  failureLogged = false;
}
