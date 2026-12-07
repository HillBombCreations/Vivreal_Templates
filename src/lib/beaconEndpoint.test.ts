import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as endpoints from './beaconEndpoint.ts';

// R-SPIKE-SERVER SS-3 review B1: a page on a `spike-*` host never sends a page view to the live
// collector (design 2.5, 3.2). Each ALLOW sits beside its REFUSE on the same mechanism.

const SPIKE_ENDPOINT = 'https://beacon.spike.invalid/e';
const OVERRIDE = 'https://collect.example.test/e';

/** Runs `body` with NEXT_PUBLIC_ANALYTICS_ENDPOINT set to `value` (unset when undefined), then restores it. */
function withOverride(value: string | undefined, body: () => void): void {
  const saved = process.env.NEXT_PUBLIC_ANALYTICS_ENDPOINT;
  if (value === undefined) delete process.env.NEXT_PUBLIC_ANALYTICS_ENDPOINT;
  else process.env.NEXT_PUBLIC_ANALYTICS_ENDPOINT = value;
  try {
    body();
  } finally {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_ANALYTICS_ENDPOINT;
    else process.env.NEXT_PUBLIC_ANALYTICS_ENDPOINT = saved;
  }
}

test('ALLOW: a site host and its www keep the live collector, as does a label that only contains spike-', () => {
  withOverride(undefined, () => {
    for (const host of ['fixture-apex.example.test', 'www.fixture-apex.example.test', 'myspike-a.example.test']) {
      assert.equal(endpoints.beaconEndpointForHost(host), endpoints.DEFAULT_BEACON_ENDPOINT, host);
    }
  });
  withOverride(OVERRIDE, () => {
    assert.equal(endpoints.beaconEndpointForHost('fixture-apex.example.test'), OVERRIDE, 'any other host follows beaconEndpoint()');
  });
});

test('REFUSE: a host with any label starting spike- gets the address that never resolves, override or not', () => {
  assert.equal(endpoints.SPIKE_BEACON_ENDPOINT, SPIKE_ENDPOINT);
  for (const value of [undefined, OVERRIDE]) {
    withOverride(value, () => {
      for (const host of ['spike-a.example.test', 'www.spike-park.example.test']) {
        assert.equal(endpoints.beaconEndpointForHost(host), SPIKE_ENDPOINT, `${host} with override ${value ?? 'unset'}`);
      }
    });
  }
});

test('REFUSE: <SiteBeacon> takes its address from the host in the browser and hands the same one to its link taps', () => {
  const source = fs.readFileSync(new URL('../components/SiteBeacon/index.tsx', import.meta.url), 'utf8');
  assert.match(source, /const endpoint = beaconEndpointForHost\(window\.location\.hostname\);/);
  assert.match(source, /configureSiteEvents\(\{ siteId: siteId \?\? '', endpoint, transport: browserBeaconTransport \}\);/);
  assert.match(source, /browserBeaconTransport\(endpoint, payload\);/);
  assert.doesNotMatch(source, /beaconEndpoint\(\)/, 'never the live collector whatever the host');
});
