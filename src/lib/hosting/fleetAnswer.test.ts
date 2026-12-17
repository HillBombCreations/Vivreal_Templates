// Release E plan 7.2 "Resolver answer" and 7.4.1 "Resolver parked shape": the answer is checked whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FleetAnswerError, normalizeHost, parseFleetAnswer, versionToken } from './fleetAnswer.ts';

const SITE = 'a01'.padStart(24, '0');
const GROUP = 'a0a'.padStart(24, '0');
const site = (over: Record<string, unknown> = {}) => ({
  siteId: SITE,
  groupID: GROUP,
  apiKey: 'key-made-up-0001',
  internalMeterKey: null,
  lifecycle: null,
  canonicalHost: 'bakery-a.example.test',
  wwwPreferred: false,
  state: 'active',
  redirectTo: null,
  scriptPolicy: 'report-only',
  version: null,
  paused: true,
  ...over,
});

test('ALLOW: a site answer and a parked answer parse to their shapes', () => {
  const s = parseFleetAnswer(site({ redirectTo: 'https://www.bakery-a.example.test/' }));
  assert.equal(s.kind, 'site');
  assert.equal(s.redirectTo, 'https://www.bakery-a.example.test');
  const withPath = parseFleetAnswer(site({ redirectTo: 'https://bakery-a.example.test/shop/' }));
  assert.equal(withPath.redirectTo, 'https://bakery-a.example.test/shop');
  const p = parseFleetAnswer({
    state: 'parked',
    groupID: GROUP,
    canonicalHost: 'parked.example.test',
    redirectTo: null,
    parked: { businessName: '  Example Shop  ', accent: 'not-a-colour' },
    siteId: null,
    apiKey: null,
    internalMeterKey: null,
  });
  assert.deepEqual(p, { kind: 'parked', groupID: GROUP, canonicalHost: 'parked.example.test', redirectTo: null, businessName: 'Example Shop', accent: null });
});

test('REFUSE: each malformed field refuses the whole answer, naming the field and never a value', () => {
  const cases: Array<[Record<string, unknown>, string]> = [
    [site({ siteId: 'x' }), 'siteId'],
    [site({ apiKey: '' }), 'apiKey'],
    [site({ state: 'deleted' }), 'state'],
    [site({ scriptPolicy: 'off' }), 'scriptPolicy'],
    [site({ version: 'yesterday' }), 'version'],
    [site({ paused: 'no' }), 'paused'],
    [site({ redirectTo: 'http://bakery-a.example.test' }), 'redirectTo'],
    [site({ redirectTo: 'https://user:pw@bakery-a.example.test' }), 'redirectTo'],
    [site({ canonicalHost: 'bad host' }), 'canonicalHost'],
    [{ state: 'parked', groupID: GROUP, canonicalHost: 'p.example.test', parked: {}, apiKey: 'leak-made-up-key' }, 'parked keys'],
  ];
  for (const [raw, field] of cases) {
    assert.throws(() => parseFleetAnswer(raw), (err: unknown) => err instanceof FleetAnswerError && err.message === `resolver answer refused: ${field}`);
  }
  assert.throws(() => parseFleetAnswer(null), FleetAnswerError);
});

test('normalizeHost and versionToken', () => {
  assert.equal(normalizeHost(' Bakery.Example.Test:443 '), 'bakery.example.test');
  assert.equal(normalizeHost('bakery.example.test.'), 'bakery.example.test');
  assert.equal(normalizeHost('../etc'), null);
  assert.equal(versionToken(null), '0');
  assert.equal(versionToken('2026-12-01T10:00:00.000Z'), String(Date.parse('2026-12-01T10:00:00.000Z')));
});
