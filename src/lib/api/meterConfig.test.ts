// Release E (hosting design 6.2 review B4; TPL-F416-4): the internal-meter token is minted per site with
// that site's own derived key, on every Client API call; never with a process value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { meterConfigFor, serverCallToken, INTERNAL_TOKEN_TTL_MS } from './internalTokenCore.ts';

const GROUP_A = 'a0a'.padStart(24, '0');
const KEY_A = 'a'.repeat(64);
const KEY_PROCESS = 'f'.repeat(64);

function decode(token: string): { payload: string; sig: string } {
  const [, b64, sig] = token.split('.');
  return { payload: Buffer.from(b64, 'base64url').toString('utf8'), sig };
}

test('ALLOW: site A read mints a token naming A group, signed with A derived key, on any call', async () => {
  const meter = meterConfigFor({ internalMeterKey: KEY_A, groupID: GROUP_A });
  assert.deepEqual(meter, { key: KEY_A, groupID: GROUP_A });
  const now = 1_796_000_000_000;
  const token = await serverCallToken(meter, now);
  assert.ok(token);
  const { payload, sig } = decode(token);
  assert.equal(payload, `${GROUP_A}:${now + INTERNAL_TOKEN_TTL_MS}:render`);
  assert.equal(sig, createHmac('sha256', KEY_A).update(payload).digest('hex'));
});

test('REFUSE: with a process key set, a site with no key, a malformed key or no site mints nothing', async () => {
  process.env.INTERNAL_METER_KEY = KEY_PROCESS;
  process.env.INTERNAL_METER_GROUP_ID = GROUP_A;
  try {
    assert.equal(meterConfigFor(null), null);
    assert.equal(meterConfigFor({ internalMeterKey: null, groupID: GROUP_A }), null);
    assert.equal(meterConfigFor({ internalMeterKey: 'not-hex', groupID: GROUP_A }), null);
    assert.equal(await serverCallToken(null, Date.now()), null);
  } finally {
    delete process.env.INTERNAL_METER_KEY;
    delete process.env.INTERNAL_METER_GROUP_ID;
  }
});
