import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readStartSecrets, type ServerStartDeps } from './serverStart.ts';

/** Site-server capacity T4b (plan 4.4 Step 4): the start's two secret reads run together. */

const HERE = path.dirname(fileURLToPath(import.meta.url));

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function harness(over: Partial<ServerStartDeps> = {}) {
  const started: string[] = [];
  const errors: string[] = [];
  const exits: number[] = [];
  const fleet = deferred<string>();
  const edge = deferred<string>();
  const deps: ServerStartDeps = {
    loadFleetCredential: () => {
      started.push('fleet');
      return fleet.promise;
    },
    loadEdgeSecret: () => {
      started.push('edge');
      return edge.promise;
    },
    now: () => 0,
    error: (l) => errors.push(l),
    exit: (c) => exits.push(c),
    ...over,
  };
  return { deps, started, errors, exits, fleet, edge };
}

test('T4b ALLOW: both secret reads start before either resolves, and the start waits for both', async () => {
  const h = harness();
  let done = false;
  const run = readStartSecrets(h.deps).then(() => {
    done = true;
  });
  assert.deepEqual(h.started, ['fleet', 'edge'], 'both reads in flight at once');
  h.edge.resolve('edge-value-made-up');
  await new Promise((r) => setImmediate(r));
  assert.equal(done, false, 'still waiting on the fleet credential');
  h.fleet.resolve('fleet-value-made-up');
  await run;
  assert.equal(done, true);
  assert.deepEqual(h.exits, []);
  assert.deepEqual(h.errors, []);
});

test('T4b REFUSE: a failing fleet credential still exits the start, naming the reason, never a value', async () => {
  const h = harness();
  const run = readStartSecrets(h.deps);
  h.edge.resolve('edge-value-made-up');
  h.fleet.reject(Object.assign(new Error('the credential is too short'), { name: 'FleetCredentialError' }));
  await run;
  assert.deepEqual(h.exits, [1]);
  assert.deepEqual(h.errors, ['[siteServer] start refused: FleetCredentialError: the credential is too short']);
  // An SDK error is named by class only: its message can quote the request.
  const sdk = harness();
  const run2 = readStartSecrets(sdk.deps);
  sdk.fleet.reject(Object.assign(new Error('arn:aws:secretsmanager:made-up'), { name: 'AccessDeniedException' }));
  sdk.edge.resolve('x');
  await run2;
  assert.deepEqual(sdk.exits, [1]);
  assert.deepEqual(sdk.errors, ['[siteServer] start refused: AccessDeniedException']);
});

test('T4b ALLOW: a failing edge secret does not stop the start; it is logged by class and read again on request', async () => {
  const h = harness();
  const run = readStartSecrets(h.deps);
  h.edge.reject(Object.assign(new Error('arn:made-up'), { name: 'ResourceNotFoundException' }));
  h.fleet.resolve('fleet-value-made-up');
  await run;
  assert.deepEqual(h.exits, []);
  assert.deepEqual(h.errors, ['[siteGate] edge secret unreadable at start (ResourceNotFoundException); the first checked request reads it again']);
});

test('T4b: register() wires both reads through readStartSecrets, and the edge secret shares checkEdgeSecret\'s slot', () => {
  const register = readFileSync(path.join(HERE, '..', '..', 'instrumentation.ts'), 'utf8');
  assert.match(register, /import\("@\/lib\/hosting\/edgeSecret"\)/);
  assert.match(register, /secretsMs = await readStartSecrets\(\{\s*loadFleetCredential,\s*loadEdgeSecret,/);
  assert.doesNotMatch(register, /await loadFleetCredential\(\)/, 'no second, serial read of the credential');
  const edge = readFileSync(path.join(HERE, 'edgeSecret.ts'), 'utf8');
  assert.match(edge, /export function loadEdgeSecret\(\): Promise<string> \{/);
  assert.match(edge, /export async function checkEdgeSecret\(presented: string \| null\): Promise<EdgeCheck> \{\s*const held = loadEdgeSecret\(\);/);
  // A failed read is not kept: the slot is cleared, so the next request reads again (fail closed until then).
  assert.match(edge, /pending\.catch\(\(\) => \{\s*if \(slots\[SLOT\] === pending\) slots\[SLOT\] = undefined;\s*\}\);/);
});

test('T4b: loadEdgeSecret reads once per process, forgets a failed read, and checkEdgeSecret uses what the start read', async (t) => {
  const { SecretsManagerClient } = await import('@aws-sdk/client-secrets-manager');
  const { checkEdgeSecret, loadEdgeSecret, EDGE_SECRET_ENV } = await import('./edgeSecret.ts');
  const slot = Symbol.for('vivreal.hosting.edgeSecret');
  const global = globalThis as unknown as Record<symbol, unknown>;
  const before = process.env[EDGE_SECRET_ENV];
  process.env[EDGE_SECRET_ENV] = 'made-up/edge';
  global[slot] = undefined;
  let reads = 0;
  let fail = true;
  t.mock.method(SecretsManagerClient.prototype, 'send', async () => {
    reads += 1;
    if (fail) throw Object.assign(new Error('made-up'), { name: 'ThrottlingException' });
    return { SecretString: 'edge-value-made-up' };
  });
  try {
    await assert.rejects(loadEdgeSecret(), { name: 'ThrottlingException' });
    await new Promise((r) => setImmediate(r));
    assert.equal(global[slot], undefined, 'a failed read is not kept');
    fail = false;
    const first = loadEdgeSecret();
    assert.equal(loadEdgeSecret(), first, 'one read in flight is shared');
    assert.equal(await first, 'edge-value-made-up');
    assert.equal(await checkEdgeSecret('edge-value-made-up'), 'ok');
    assert.equal(await checkEdgeSecret('other'), 'mismatch');
    assert.equal(reads, 2, 'the request used the start\'s read, no third read');
  } finally {
    global[slot] = undefined;
    if (before === undefined) delete process.env[EDGE_SECRET_ENV];
    else process.env[EDGE_SECRET_ENV] = before;
  }
});
