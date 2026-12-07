/**
 * The edge secret check's source (R-SPIKE-SERVER T4, design 2.5): the server receives the secret's
 * NAME in `VIVREAL_SPIKE_EDGE_SECRET_ID` and reads its value from Secrets Manager through its own
 * role, once per process; a failed read is not kept, so the next request tries again, and until a
 * read succeeds every checked path answers 503 (fail closed). The value is the secret's plain
 * string (CloudFormation's generated letters and digits), never logged. In fixture mode (T14) the
 * value is the made-up fixture one and no AWS call is made.
 */
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { isSpikeFixtureMode } from './fixtureMode.ts';
import { FIXTURE_EDGE_SECRET } from './fixtures.ts';
import { secretsEqual, type EdgeCheck } from './gate.ts';

export const EDGE_SECRET_ENV = 'VIVREAL_SPIKE_EDGE_SECRET_ID';

let secretsClient: SecretsManagerClient | null = null;
let held: Promise<string> | null = null;

async function readEdgeSecret(): Promise<string> {
  if (isSpikeFixtureMode(process.env)) return FIXTURE_EDGE_SECRET;
  const name = process.env[EDGE_SECRET_ENV];
  if (!name) throw new Error(`${EDGE_SECRET_ENV} is not set`);
  secretsClient ??= new SecretsManagerClient({});
  const out = await secretsClient.send(new GetSecretValueCommand({ SecretId: name }));
  const value = out.SecretString?.trim() ?? '';
  if (!value) throw new Error('the edge secret is empty');
  return value;
}

/** Whether `presented` is the edge secret; `unavailable` when the secret cannot be read. */
export async function checkEdgeSecret(presented: string | null): Promise<EdgeCheck> {
  held ??= readEdgeSecret().catch((err: unknown) => {
    held = null;
    throw err;
  });
  let expected: string;
  try {
    expected = await held;
  } catch (err) {
    // The class name only: an SDK message can quote the request.
    console.error(`[spikeGate] edge secret unreadable (${err instanceof Error ? err.name : typeof err}); answering 503`);
    return 'unavailable';
  }
  if (!presented) return 'mismatch';
  return secretsEqual(presented, expected) ? 'ok' : 'mismatch';
}
