// TPL-FLEET-CRED (release E plan 7.2 delta 5): the whole SecretString is the key, at least 16 characters,
// never printed; a shorter or empty secret stops the server's start with a named error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { FleetCredentialError, fleetAuthorization, fleetCredentialFrom } from './fleetCredential.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SIXTEEN = 'abcdefghij012345';

test('ALLOW: a 16-character key is read whole and sent as Fleet <key>', () => {
  assert.equal(fleetCredentialFrom(SIXTEEN), SIXTEEN);
  // Whole: nothing trimmed, since the Client API compares the same whole string.
  assert.equal(fleetCredentialFrom(` ${SIXTEEN} `), ` ${SIXTEEN} `);
  assert.equal(fleetAuthorization(SIXTEEN), `Fleet ${SIXTEEN}`);
});

test('REFUSE: a shorter, empty or non-string secret throws the named error, never quoting it', () => {
  for (const bad of [SIXTEEN.slice(0, 15), '', undefined, null, 42]) {
    assert.throws(
      () => fleetCredentialFrom(bad),
      (err: unknown) => err instanceof FleetCredentialError && err.name === 'FleetCredentialError' && !err.message.includes('abcdefghij'),
    );
  }
});

test('REFUSE: the server start stops on a refused credential, before any request (instrumentation loads it first)', () => {
  const source = readFileSync(path.join(HERE, '..', '..', 'instrumentation.ts'), 'utf8');
  const register = source.slice(source.indexOf('export async function register'));
  // Site-server capacity T4b: the read runs through readStartSecrets beside the edge secret
  // (./serverStart.ts, whose own test proves a refused credential exits); register awaits it.
  const load = register.indexOf('await readStartSecrets({');
  assert.ok(load > 0, 'register loads the fleet credential');
  const call = register.slice(load, register.indexOf('});', load));
  assert.match(call, /\n\s+loadFleetCredential,\n/, 'the fleet credential read is passed in');
  assert.match(call, /exit: \(code\) => process\.exit\(code\),/, 'a refused credential exits the start');
  assert.ok(load < register.indexOf('Sentry.init'), 'before the server takes anything else on');
});
