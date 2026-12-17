// Release E, INDEXNOW-FLEET-SIGN: the fleet signature's verifier against EventHandler's contract,
// with the contract's worked vector (credential "k" x 40, host shop.example.com, timestamp
// 1765225800000), the same vector EventHandler's test/unit/indexnow-fleet-credential.test.js pins on
// the signing side. The hex below was computed once from the contract with node:crypto and is pinned
// as a literal, so both repositories can hold the same bytes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FLEET_SIGNATURE_HEADER,
  FLEET_TIMESTAMP_HEADER,
  SNAPSHOT_PUBLIC_PATH,
  fleetSigningString,
  verifyFleetSnapshotRequest,
} from './fleetSignature.ts';

const VECTOR = Object.freeze({
  credential: 'k'.repeat(40),
  host: 'shop.example.com',
  timestamp: '1765225800000',
  signingString: 'shop.example.com\n/api/indexnow/urls\n1765225800000',
  signature: 'sha256=26cd30d67d64843c91209db68586bb3f0ce427c4a3b161c0bdf853934ab14399',
});
const NOW = Number(VECTOR.timestamp);

const verify = (over: Partial<Parameters<typeof verifyFleetSnapshotRequest>[0]> = {}) =>
  verifyFleetSnapshotRequest({
    host: VECTOR.host,
    timestamp: VECTOR.timestamp,
    signature: VECTOR.signature,
    credential: VECTOR.credential,
    now: NOW,
    ...over,
  });

test('the contract: header names, the public path and the signing string, byte for byte', () => {
  assert.equal(FLEET_TIMESTAMP_HEADER, 'x-vivreal-fleet-timestamp');
  assert.equal(FLEET_SIGNATURE_HEADER, 'x-vivreal-fleet-signature');
  assert.equal(SNAPSHOT_PUBLIC_PATH, '/api/indexnow/urls');
  assert.equal(fleetSigningString({ host: VECTOR.host, path: SNAPSHOT_PUBLIC_PATH, timestamp: VECTOR.timestamp }), VECTOR.signingString);
});

test('ALLOW (worked vector): the contract vector verifies, at its own time and five minutes either side', () => {
  assert.deepEqual(verify(), { ok: true });
  assert.deepEqual(verify({ now: NOW + 300_000 }), { ok: true }, 'exactly five minutes later');
  assert.deepEqual(verify({ now: NOW - 300_000 }), { ok: true }, 'exactly five minutes earlier');
});

test('REFUSE (worked vector): one millisecond past five minutes is stale', () => {
  assert.deepEqual(verify({ now: NOW + 300_001 }), { ok: false, reason: 'stale' });
  assert.deepEqual(verify({ now: NOW - 300_001 }), { ok: false, reason: 'stale' });
});

test('REFUSE (worked vector): any other credential, host, timestamp or signature is a bad signature', () => {
  assert.deepEqual(verify({ credential: 'j'.repeat(40) }), { ok: false, reason: 'bad_signature' });
  assert.deepEqual(verify({ host: 'shop.example.org' }), { ok: false, reason: 'bad_signature' });
  assert.deepEqual(verify({ timestamp: '1765225800001' }), { ok: false, reason: 'bad_signature' });
  const flipped = `${VECTOR.signature.slice(0, -1)}8`;
  assert.deepEqual(verify({ signature: flipped }), { ok: false, reason: 'bad_signature' });
  assert.deepEqual(verify({ signature: VECTOR.signature.slice('sha256='.length) }), { ok: false, reason: 'bad_signature' }, 'no prefix');
  assert.deepEqual(verify({ signature: VECTOR.signature.slice(0, -2) }), { ok: false, reason: 'bad_signature' }, 'a shorter digest');
  assert.deepEqual(verify({ signature: 'sha256=' }), { ok: false, reason: 'bad_signature' });
  assert.deepEqual(verify({ signature: null }), { ok: false, reason: 'bad_signature' });
});

test('REFUSE: a credential missing or under 16 characters refuses everything, before any other check', () => {
  assert.deepEqual(verify({ credential: null }), { ok: false, reason: 'not_configured' });
  assert.deepEqual(verify({ credential: '' }), { ok: false, reason: 'not_configured' });
  assert.deepEqual(verify({ credential: 'k'.repeat(15) }), { ok: false, reason: 'not_configured' });
  assert.equal(verify({ credential: 'k'.repeat(16) }).ok, false, 'control: 16 characters reaches the signature check');
  assert.deepEqual(verify({ credential: 'k'.repeat(16) }), { ok: false, reason: 'bad_signature' });
});

test('REFUSE: a timestamp that is not all digits, or no host, is refused', () => {
  for (const timestamp of [null, '', '1765225800000.0', '-1765225800000', '1.765e12', '0x1']) {
    assert.deepEqual(verify({ timestamp }), { ok: false, reason: 'bad_timestamp' }, String(timestamp));
  }
  assert.deepEqual(verify({ host: null }), { ok: false, reason: 'no_host' });
  assert.deepEqual(verify({ host: '' }), { ok: false, reason: 'no_host' });
});
