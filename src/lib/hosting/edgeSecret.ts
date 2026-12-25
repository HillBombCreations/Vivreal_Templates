/**
 * The edge secret check's source (release E plan 7.2 "Edge secret header"; TPL-ORIGIN-AUTH): the
 * server receives the secret's NAME in `VIVREAL_EDGE_SECRET_ID` (this repository is public) and reads
 * its value from Secrets Manager through the function's own role, once per process. A failed read is
 * not kept, so the next request tries again, and until a read succeeds every checked path answers 503
 * (fail closed). The value is the secret's whole plain string, never logged.
 */
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { secretsEqual, type EdgeCheck } from './gate.ts';

export const EDGE_SECRET_ENV = 'VIVREAL_EDGE_SECRET_ID';

const SLOT = Symbol.for('vivreal.hosting.edgeSecret');
const slots = globalThis as unknown as Record<symbol, Promise<string> | undefined>; // a symbol-keyed slot on the process global

async function readEdgeSecret(): Promise<string> {
  const name = process.env[EDGE_SECRET_ENV];
  if (!name) throw new Error(`${EDGE_SECRET_ENV} is not set`);
  const out = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: name }));
  const value = out.SecretString ?? '';
  if (!value) throw new Error('the edge secret is empty');
  return value;
}

/**
 * The edge secret, read once per process; a failed read is not kept, so the next call reads again.
 * `src/instrumentation.ts` starts it at the server's start beside the fleet credential (site-server
 * capacity T4b), so the first request finds it read or in flight. A failure there is not fatal: the
 * first checked request reads again and answers 503 until a read succeeds, as before.
 */
export function loadEdgeSecret(): Promise<string> {
  const held = slots[SLOT];
  if (held) return held;
  const pending = readEdgeSecret();
  slots[SLOT] = pending;
  pending.catch(() => {
    if (slots[SLOT] === pending) slots[SLOT] = undefined;
  });
  return pending;
}

/** Whether `presented` is the edge secret; `unavailable` when the secret cannot be read. */
export async function checkEdgeSecret(presented: string | null): Promise<EdgeCheck> {
  const held = loadEdgeSecret();
  let expected: string;
  try {
    expected = await held;
  } catch (err) {
    // The class name only: an SDK message can quote the request.
    console.error(`[siteGate] edge secret unreadable (${err instanceof Error ? err.name : typeof err}); answering 503`);
    return 'unavailable';
  }
  if (!presented) return 'mismatch';
  return secretsEqual(presented, expected) ? 'ok' : 'mismatch';
}
