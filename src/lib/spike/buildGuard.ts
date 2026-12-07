/**
 * THE SPIKE SERVER BRANCH GUARD (release E phase 0, R-SPIKE-SERVER design 2.2 and 2.5, row T10).
 *
 * This branch, `spike/e-phase0-server`, is a throwaway test server: it is never merged, never
 * promoted and deleted at teardown. If it ever reached `stable`, every customer site's Amplify
 * build would build it. So every build of it refuses unless `VIVREAL_SPIKE_SERVER=1`, a value set
 * only on the spike's own two builds and held by no site app: a stray merge and promote fails every
 * site's build, and Amplify keeps serving each site's last good build.
 *
 * Called first in `next.config.ts` (so `next build`, `next start` and `next dev` all refuse before
 * any page compiles) and from `checks/assert-spike-server-build.mjs` on `prebuild` (so `npm run
 * build`, the way a site builds, refuses before its snapshot wrapper reads anything).
 *
 * `VIVREAL_SPIKE_TARGET` picks the build target: `lambda` (standalone output, no ISR write to the
 * file system, because a function's file system is read-only outside /tmp) or `amplify` (the
 * default Next output). Any other value refuses, so a typo cannot build the wrong shape.
 */

export const SPIKE_SERVER_ENV = 'VIVREAL_SPIKE_SERVER';
export const SPIKE_TARGET_ENV = 'VIVREAL_SPIKE_TARGET';
export const SPIKE_TARGETS = ['lambda', 'amplify'] as const;
export type SpikeTarget = (typeof SPIKE_TARGETS)[number];

type Env = Record<string, string | undefined>;

/** The refusal words for this environment, or null when the build may run. */
export function spikeBuildRefusal(env: Env): string | null {
  if (env[SPIKE_SERVER_ENV] !== '1') {
    return (
      `spike/e-phase0-server refuses to build: ${SPIKE_SERVER_ENV} is not 1. ` +
      'This branch is the release E phase 0 spike server and must never build for a site.'
    );
  }
  const target = env[SPIKE_TARGET_ENV];
  if (!isSpikeTarget(target)) {
    return (
      `spike/e-phase0-server refuses to build: ${SPIKE_TARGET_ENV} must be ` +
      `${SPIKE_TARGETS.join(' or ')}, got ${target === undefined ? 'nothing' : JSON.stringify(target)}.`
    );
  }
  return null;
}

/** Throws the refusal, naming it, unless this is one of the spike's own builds. */
export function assertSpikeServerBuild(env: Env): SpikeTarget {
  const refusal = spikeBuildRefusal(env);
  if (refusal) throw new Error(refusal);
  // spikeBuildRefusal returned null, so the target is one of SPIKE_TARGETS.
  return env[SPIKE_TARGET_ENV] as SpikeTarget;
}

function isSpikeTarget(value: string | undefined): value is SpikeTarget {
  return (SPIKE_TARGETS as readonly string[]).includes(value ?? '');
}

/**
 * The config keys each target adds. `isrFlushToDisk: false` keeps page cache writes in memory
 * (the key exists in the installed Next 16.4, `next/dist/server/config-shared.js`).
 */
export function spikeTargetConfig(target: SpikeTarget): {
  output?: 'standalone';
  isrFlushToDisk?: false;
} {
  return target === 'lambda' ? { output: 'standalone', isrFlushToDisk: false } : {};
}
