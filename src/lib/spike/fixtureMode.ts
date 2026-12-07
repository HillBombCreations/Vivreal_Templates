/**
 * Fixture mode for the spike server's local proof (R-SPIKE-SERVER T14, review B10 (a)).
 *
 * `VIVREAL_SPIKE_FIXTURES=1` makes the server answer made-up sites from ./fixtures.ts: no Secrets
 * Manager, SSM or Client call. It is for the local proof only, so the server refuses to start in
 * fixture mode wherever `AWS_LAMBDA_FUNCTION_NAME` is set (a Lambda function, and Amplify compute,
 * which runs on Lambda), and every fixture answer refuses there too. Exactly `1` turns it on;
 * anything else is the real mode, the safe direction.
 */

export const SPIKE_FIXTURES_ENV = 'VIVREAL_SPIKE_FIXTURES';

type Env = Record<string, string | undefined>;

export function isSpikeFixtureMode(env: Env): boolean {
  return env[SPIKE_FIXTURES_ENV] === '1';
}

/** The refusal words when fixture mode is on inside a function, else null. */
export function spikeFixtureRefusal(env: Env): string | null {
  if (!isSpikeFixtureMode(env)) return null;
  if (!env.AWS_LAMBDA_FUNCTION_NAME) return null;
  return (
    `spike server refuses to start: ${SPIKE_FIXTURES_ENV}=1 with AWS_LAMBDA_FUNCTION_NAME set. ` +
    'Fixture mode is for the local proof only and never runs on a function.'
  );
}

export function assertSpikeFixtureModeAllowed(env: Env): void {
  const refusal = spikeFixtureRefusal(env);
  if (refusal) throw new Error(refusal);
}
