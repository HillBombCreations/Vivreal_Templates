import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertSpikeServerBuild,
  spikeBuildRefusal,
  spikeTargetConfig,
} from './buildGuard.ts';

// R-SPIKE-SERVER T10: the branch guard. Each ALLOW sits beside its REFUSE on the same function.

test('ALLOW: VIVREAL_SPIKE_SERVER=1 with target lambda builds the standalone, no-disk shape', () => {
  const env = { VIVREAL_SPIKE_SERVER: '1', VIVREAL_SPIKE_TARGET: 'lambda' };
  assert.equal(spikeBuildRefusal(env), null);
  assert.equal(assertSpikeServerBuild(env), 'lambda');
  assert.deepEqual(spikeTargetConfig('lambda'), { output: 'standalone', isrFlushToDisk: false });
});

test('ALLOW: target amplify builds the default Next output', () => {
  const env = { VIVREAL_SPIKE_SERVER: '1', VIVREAL_SPIKE_TARGET: 'amplify' };
  assert.equal(assertSpikeServerBuild(env), 'amplify');
  assert.deepEqual(spikeTargetConfig('amplify'), {});
});

test('REFUSE: a site build (no VIVREAL_SPIKE_SERVER) throws and names the refusal', () => {
  assert.throws(
    () => assertSpikeServerBuild({ SITE_ID: 'any', API_KEY: 'any' }),
    /spike\/e-phase0-server refuses to build: VIVREAL_SPIKE_SERVER is not 1/,
  );
});

test('REFUSE: any value but exactly 1 refuses (true, yes, 1 with a space, 0)', () => {
  for (const value of ['true', 'yes', ' 1', '1 ', '0', '']) {
    assert.match(
      spikeBuildRefusal({ VIVREAL_SPIKE_SERVER: value, VIVREAL_SPIKE_TARGET: 'lambda' }) ?? '',
      /VIVREAL_SPIKE_SERVER is not 1/,
      `value ${JSON.stringify(value)}`,
    );
  }
});

test('REFUSE: a missing or unknown target refuses even with the switch on', () => {
  assert.match(spikeBuildRefusal({ VIVREAL_SPIKE_SERVER: '1' }) ?? '', /VIVREAL_SPIKE_TARGET must be lambda or amplify, got nothing/);
  assert.match(
    spikeBuildRefusal({ VIVREAL_SPIKE_SERVER: '1', VIVREAL_SPIKE_TARGET: 'Lambda' }) ?? '',
    /got "Lambda"/,
  );
});
