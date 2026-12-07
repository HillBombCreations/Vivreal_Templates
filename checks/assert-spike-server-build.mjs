#!/usr/bin/env node
/**
 * `prebuild` half of the spike server branch guard (R-SPIKE-SERVER T10). `npm run build` is how a
 * site builds (scripts/build-with-snapshot.mjs reads the site's data before `next build`), so the
 * refusal runs here first and names itself before any read. `next.config.ts` holds the same check
 * for `npx next build`, the spike's own build command. One rule: src/lib/spike/buildGuard.ts.
 */
import { spikeBuildRefusal } from '../src/lib/spike/buildGuard.ts';

const refusal = spikeBuildRefusal(process.env);
if (refusal) {
  console.error(refusal);
  process.exit(1);
}
