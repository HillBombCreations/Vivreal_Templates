// Release E hosting core (design 6.2): the site resolver. NEW-SITE-DEPLOY-TOKEN's Templates half,
// TPL-PEEK-PARKED, and the cache rules the design sets (60 s per serving host, 5 s per forward, unknown
// host and version, 15 min last known, a never-seen host 503).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createSiteResolver,
  FLEET_READ_COLD_MS,
  FLEET_READ_HELD_MS,
  HOST_TTL_MS,
  LAST_KNOWN_MS,
  SITE_VERSION_READ_MS,
  VERSION_TTL_MS,
  type FleetRead,
} from './resolverCore.ts';

const SITE_A = 'a01'.padStart(24, '0');
const SITE_B = 'b01'.padStart(24, '0');
const GROUP_A = 'a0a'.padStart(24, '0');
const GROUP_B = 'b0b'.padStart(24, '0');
const KEY_A = 'key-a-made-up-0001';
const KEY_B = 'key-b-made-up-0002';
const V1 = '2026-12-01T10:00:00.000Z';
const V2 = '2026-12-02T11:00:00.000Z';

const siteAnswer = (over: Record<string, unknown> = {}) => ({
  siteId: SITE_A,
  groupID: GROUP_A,
  apiKey: KEY_A,
  internalMeterKey: 'f'.repeat(64),
  lifecycle: 'live',
  canonicalHost: 'bakery-a.example.test',
  wwwPreferred: false,
  state: 'active',
  redirectTo: null,
  scriptPolicy: 'enforce',
  version: V1,
  paused: false,
  ...over,
});

const parkedAnswer = (over: Record<string, unknown> = {}) => ({
  state: 'parked',
  groupID: GROUP_B,
  canonicalHost: 'parked-b.example.test',
  redirectTo: null,
  parked: { businessName: 'Example Parked Shop', accent: '#336699' },
  siteId: null,
  apiKey: null,
  internalMeterKey: null,
  lifecycle: null,
  wwwPreferred: false,
  scriptPolicy: null,
  version: null,
  paused: null,
  ...over,
});

function harness(table: Record<string, FleetRead | Error>) {
  let clock = Date.parse('2026-12-08T12:00:00.000Z');
  const reads: string[] = [];
  const versionReads: string[] = [];
  const logs: string[] = [];
  let versionAnswer: string | null | Error = V1;
  const resolver = createSiteResolver({
    readFleetSite: async (host) => {
      reads.push(host);
      const entry = table[host];
      if (!entry) return { status: 'unknown' };
      if (entry instanceof Error) throw entry;
      return entry;
    },
    readSiteVersion: async (siteId, credentials) => {
      versionReads.push(`${siteId}:${credentials.apiKey}`);
      if (versionAnswer instanceof Error) throw versionAnswer;
      return versionAnswer;
    },
    now: () => clock,
    log: (line) => logs.push(line),
  });
  return {
    resolver,
    reads,
    versionReads,
    logs,
    advance: (ms: number) => {
      clock += ms;
    },
    setVersion: (v: string | null | Error) => {
      versionAnswer = v;
    },
  };
}

test('ALLOW: a registered host resolves to its own site, version token and keys through credentialsFor only', async () => {
  const h = harness({ 'bakery-a.example.test': { status: 'found', data: siteAnswer() } });
  const r = await h.resolver.resolve('Bakery-A.Example.Test');
  assert.equal(r.kind, 'site');
  assert.ok(r.kind === 'site');
  assert.equal(r.siteId, SITE_A);
  assert.equal(r.version, String(Date.parse(V1)));
  assert.equal(r.scriptPolicy, 'enforce');
  assert.equal(JSON.stringify(r).includes(KEY_A), false, 'no key in a resolution');
  assert.deepEqual(await h.resolver.credentialsFor(SITE_A), { groupID: GROUP_A, apiKey: KEY_A, internalMeterKey: 'f'.repeat(64) });
  // The answer's own version seeded the version cache: no version read on the first resolve.
  assert.equal(h.versionReads.length, 0);
});

test('REFUSE: an unregistered host answers unknown (404) and never another site; a malformed host reads nothing', async () => {
  const h = harness({ 'bakery-a.example.test': { status: 'found', data: siteAnswer() } });
  assert.deepEqual(await h.resolver.resolve('other.example.test'), { kind: 'unknown', host: 'other.example.test' });
  assert.deepEqual(await h.resolver.resolve('not a host'), { kind: 'unknown', host: '' });
  assert.deepEqual(h.reads, ['other.example.test']);
  assert.equal(await h.resolver.credentialsFor(SITE_A), null, 'no site resolved, no keys');
});

test('REFUSE: a retained or non-canonical host answers its redirect, never the site', async () => {
  const h = harness({
    'old-name.example.test': { status: 'found', data: siteAnswer({ state: 'retained', redirectTo: 'https://bakery-a.example.test' }) },
  });
  assert.deepEqual(await h.resolver.resolve('old-name.example.test'), {
    kind: 'redirect',
    host: 'old-name.example.test',
    location: 'https://bakery-a.example.test',
  });
});

test('ALLOW: a host answer is held 60 s and the version 5 s; concurrent reads share one in flight', async () => {
  const h = harness({ 'bakery-a.example.test': { status: 'found', data: siteAnswer() } });
  await Promise.all([h.resolver.resolve('bakery-a.example.test'), h.resolver.resolve('bakery-a.example.test')]);
  assert.equal(h.reads.length, 1);
  h.advance(VERSION_TTL_MS);
  h.setVersion(V2);
  const r = await h.resolver.resolve('bakery-a.example.test');
  assert.ok(r.kind === 'site');
  assert.equal(r.version, String(Date.parse(V2)), 'the version moved after 5 s');
  assert.equal(h.reads.length, 1, 'the host answer was still held');
  assert.deepEqual(h.versionReads, [`${SITE_A}:${KEY_A}`], 'read with the site own key');
  h.advance(HOST_TTL_MS);
  await h.resolver.resolve('bakery-a.example.test');
  assert.equal(h.reads.length, 2, 'read again after 60 s');
});

const FORWARD: FleetRead = { status: 'found', data: siteAnswer({ canonicalHost: 'old.example.test', redirectTo: 'https://old.example.test' }) };
const SERVES: FleetRead = { status: 'found', data: siteAnswer({ canonicalHost: 'own.example.test' }) };

test('OWN-ADDRESS-GO-LIVE-MINUTE and NEW-SITE-404-FIRST-SECONDS ALLOW: an address that forwards or is unknown serves its site within 5 s of the change', async () => {
  for (const [before, kind] of [[FORWARD, 'redirect'], [undefined, 'unknown']] as const) {
    const table: Record<string, FleetRead | Error> = before ? { 'own.example.test': before } : {};
    const h = harness(table);
    assert.equal((await h.resolver.resolve('own.example.test')).kind, kind);
    table['own.example.test'] = SERVES;
    h.advance(4_999);
    assert.equal((await h.resolver.resolve('own.example.test')).kind, kind, 'held inside the 5 s');
    assert.equal(h.reads.length, 1);
    h.advance(1);
    assert.equal((await h.resolver.resolve('own.example.test')).kind, 'site', `${kind}: read again at 5 s`);
    assert.equal(h.reads.length, 2);
  }
});

test('OWN-ADDRESS-GO-LIVE-MINUTE REFUSE: an address that serves, a site or a parked page, is still held 60 s', async () => {
  for (const [data, kind] of [[siteAnswer({ canonicalHost: 'own.example.test' }), 'site'], [parkedAnswer({ canonicalHost: 'own.example.test' }), 'parked']] as const) {
    const h = harness({ 'own.example.test': { status: 'found', data } });
    await h.resolver.resolve('own.example.test');
    h.advance(HOST_TTL_MS - 1);
    assert.equal((await h.resolver.resolve('own.example.test')).kind, kind);
    assert.equal(h.reads.length, 1, `${kind}: one read in its minute`);
  }
});

test('OWN-ADDRESS-GO-LIVE-MINUTE REFUSE: a flood of one forwarding or unknown name costs one read each 5 s, never one a request', async () => {
  for (const table of [{ 'own.example.test': FORWARD }, {}] as Record<string, FleetRead>[]) {
    const h = harness(table);
    // 60 s of 20 requests a second, in pairs that arrive together.
    for (let i = 0; i < 600; i++) {
      await Promise.all([h.resolver.resolve('own.example.test'), h.resolver.resolve('own.example.test')]);
      h.advance(100);
    }
    assert.equal(h.reads.length, 12);
  }
});

test('OWN-ADDRESS-GO-LIVE-MINUTE REFUSE: a forward whose refresh fails still forwards for 15 minutes, then 503', async () => {
  const table: Record<string, FleetRead | Error> = { 'own.example.test': FORWARD };
  const h = harness(table);
  await h.resolver.resolve('own.example.test');
  table['own.example.test'] = new Error('down');
  h.advance(5_000);
  assert.equal((await h.resolver.resolve('own.example.test')).kind, 'redirect');
  h.advance(LAST_KNOWN_MS);
  assert.equal((await h.resolver.resolve('own.example.test')).kind, 'unavailable');
});

test('ALLOW: a failed read serves the last held answer for at most 15 minutes, then 503', async () => {
  const table: Record<string, FleetRead | Error> = { 'bakery-a.example.test': { status: 'found', data: siteAnswer() } };
  const h = harness(table);
  await h.resolver.resolve('bakery-a.example.test');
  table['bakery-a.example.test'] = new Error('boom');
  h.setVersion(new Error('boom'));
  h.advance(HOST_TTL_MS);
  assert.equal((await h.resolver.resolve('bakery-a.example.test')).kind, 'site');
  h.advance(LAST_KNOWN_MS);
  assert.deepEqual(await h.resolver.resolve('bakery-a.example.test'), {
    kind: 'unavailable',
    host: 'bakery-a.example.test',
    reason: 'resolver-unreadable',
  });
});

test('REFUSE: a never-seen host on a failed read answers 503, never 404; a held unknown answer too', async () => {
  const table: Record<string, FleetRead | Error> = { 'new.example.test': new Error('down') };
  const h = harness(table);
  assert.equal((await h.resolver.resolve('new.example.test')).kind, 'unavailable');
  const table2: Record<string, FleetRead | Error> = {};
  const h2 = harness(table2);
  assert.equal((await h2.resolver.resolve('gone.example.test')).kind, 'unknown');
  table2['gone.example.test'] = new Error('down');
  h2.advance(HOST_TTL_MS);
  assert.equal((await h2.resolver.resolve('gone.example.test')).kind, 'unavailable', 'a held 404 is not a promise the host is still unknown');
});

test('REFUSE: an answer refused whole is never half-used, and no log line carries a key', async () => {
  const h = harness({
    'bakery-a.example.test': { status: 'found', data: siteAnswer({ siteId: 'not-an-id' }) },
    'leaky.example.test': { status: 'found', data: siteAnswer({ scriptPolicy: KEY_A }) },
  });
  assert.equal((await h.resolver.resolve('bakery-a.example.test')).kind, 'unavailable');
  assert.equal((await h.resolver.resolve('leaky.example.test')).kind, 'unavailable');
  assert.equal(await h.resolver.credentialsFor(SITE_A), null);
  assert.equal(h.logs.some((line) => line.includes(KEY_A)), false);
  assert.ok(h.logs.every((line) => line.includes('FleetAnswerError')));
});

test('REFUSE: credentials follow the host: after a rename to another site, the old site gets no keys past the window', async () => {
  const table: Record<string, FleetRead | Error> = { 'bakery-a.example.test': { status: 'found', data: siteAnswer() } };
  const h = harness(table);
  await h.resolver.resolve('bakery-a.example.test');
  table['bakery-a.example.test'] = { status: 'found', data: siteAnswer({ siteId: SITE_B, groupID: GROUP_B, apiKey: KEY_B }) };
  h.advance(LAST_KNOWN_MS);
  assert.equal(await h.resolver.credentialsFor(SITE_A), null);
  assert.equal((await h.resolver.credentialsFor(SITE_B))?.apiKey, KEY_B);
});

test('TPL-PEEK-PARKED ALLOW: an expired held parked entry answers with 0 reads', async () => {
  const h = harness({ 'parked-b.example.test': { status: 'found', data: parkedAnswer() } });
  const first = await h.resolver.resolve('parked-b.example.test');
  assert.equal(first.kind, 'parked');
  h.advance(HOST_TTL_MS * 3);
  const reads = h.reads.length;
  const peeked = await h.resolver.peekParked('parked-b.example.test');
  assert.equal(peeked?.businessName, 'Example Parked Shop');
  assert.equal(h.reads.length, reads, 'no read for a held entry, whatever its age');
});

test('TPL-PEEK-PARKED REFUSE: with nothing held it reads once; a promotion at the 60 s boundary never turns the routed page into a 404', async () => {
  const table: Record<string, FleetRead | Error> = { 'parked-b.example.test': { status: 'found', data: parkedAnswer() } };
  const h = harness(table);
  assert.equal((await h.resolver.peekParked('parked-b.example.test'))?.kind, 'parked');
  assert.equal(h.reads.length, 1);
  // The middleware routed the host as parked; the host is promoted to a site just as its entry expires.
  table['parked-b.example.test'] = { status: 'found', data: siteAnswer({ canonicalHost: 'parked-b.example.test' }) };
  h.advance(HOST_TTL_MS);
  assert.equal((await h.resolver.peekParked('parked-b.example.test'))?.kind, 'parked', 'the page reads what the middleware routed on');
  // A site host, a www alias and an unknown host are never parked.
  assert.equal(await h.resolver.peekParked('bakery-a.example.test'), null);
  const aliased = harness({ 'www.parked-b.example.test': { status: 'found', data: parkedAnswer({ redirectTo: 'https://parked-b.example.test' }) } });
  assert.equal(await aliased.resolver.peekParked('www.parked-b.example.test'), null);
});

// ---------------------------------------------------------------------------------------------
// Site-server capacity T7 (plan 4.4 Step 3; S15, S16): the host read's two deadlines and the
// version read's deadline, on an injected clock. Every timer, and every slow answer, runs on one
// virtual queue, so "at 6.0 s" means 6,000 ms of that clock and nothing waits in real time.
// ---------------------------------------------------------------------------------------------

const HOST = 'bakery-a.example.test';

function timedHarness() {
  let now = Date.parse('2026-12-21T12:00:00.000Z');
  const start = now;
  const queue: { at: number; fn: () => void; live: boolean }[] = [];
  const schedule = (ms: number, fn: () => void) => {
    const entry = { at: now + ms, fn, live: true };
    queue.push(entry);
    return {
      cancel() {
        entry.live = false;
      },
    };
  };
  const flush = () => new Promise((r) => setImmediate(r));
  let fleet: (signal?: AbortSignal, host?: string) => Promise<FleetRead> = async () => ({ status: 'found', data: siteAnswer() });
  let version: (signal?: AbortSignal) => Promise<string | null> = async () => V1;
  const reads: number[] = [];
  const versionReads: { at: number; signal?: AbortSignal }[] = [];
  const versions = new Map<string, { value: string; at: number }>();
  const resolver = createSiteResolver(
    {
      readFleetSite: (host, signal) => {
        reads.push(now - start);
        return fleet(signal, host);
      },
      readSiteVersion: (_siteId, _credentials, signal) => {
        versionReads.push({ at: now - start, signal });
        return version(signal);
      },
      now: () => now,
      log: () => {},
      startTimeout: schedule,
    },
    { versions },
  );
  /** A read that answers `value` after `ms` of the virtual clock (or never, for `Infinity`). */
  const after = <T,>(ms: number, value: T) => () =>
    new Promise<T>((resolve) => {
      if (Number.isFinite(ms)) schedule(ms, () => resolve(value));
    });
  return {
    resolver,
    reads,
    versionReads,
    versions,
    after,
    setFleet: (f: typeof fleet) => {
      fleet = f;
    },
    setVersion: (f: typeof version) => {
      version = f;
    },
    jump: (ms: number) => {
      now += ms;
    },
    /** Runs `work`, advancing the virtual clock through every due timer, and answers with the elapsed ms. */
    async run<T>(work: Promise<T>): Promise<{ value: T; ms: number }> {
      const t0 = now;
      let settled: { value: T } | null = null;
      void work.then((value) => {
        settled = { value };
      });
      await flush();
      while (!settled) {
        const next = queue.filter((e) => e.live).sort((a, b) => a.at - b.at)[0];
        if (!next) throw new Error('nothing left to run and the work has not settled');
        next.live = false;
        now = Math.max(now, next.at);
        next.fn();
        await flush();
        await flush();
      }
      return { value: (settled as { value: T }).value, ms: now - t0 };
    },
  };
}

test('T7 ALLOW: a fleet answer at 6.0 s on a new instance serves the page (cold deadline 6,100)', async () => {
  assert.equal(FLEET_READ_COLD_MS, 6_100);
  const h = timedHarness();
  h.setFleet(h.after(6_000, { status: 'found', data: siteAnswer() } as FleetRead));
  const { value, ms } = await h.run(h.resolver.resolve(HOST));
  assert.equal(value.kind, 'site');
  assert.equal(ms, 6_000);
});

test('T7 REFUSE: the same 6.0 s answer on an instance holding the host falls back to it at 3,000 ms; at 6.2 s with nothing held, 503', async () => {
  assert.equal(FLEET_READ_HELD_MS, 3_000);
  const h = timedHarness();
  await h.run(h.resolver.resolve(HOST));
  h.jump(HOST_TTL_MS);
  let aborted = false;
  h.setFleet((signal) => {
    signal?.addEventListener('abort', () => {
      aborted = true;
    });
    return h.after(6_000, { status: 'found', data: siteAnswer({ version: V2 }) } as FleetRead)();
  });
  const held = await h.run(h.resolver.resolve(HOST));
  assert.equal(held.ms, 3_000, 'cut at the held deadline');
  assert.equal(held.value.kind, 'site', 'the held answer serves');
  assert.equal(aborted, true, 'the cut read was aborted');

  const fresh = timedHarness();
  fresh.setFleet(fresh.after(6_200, { status: 'found', data: siteAnswer() } as FleetRead));
  const cold = await fresh.run(fresh.resolver.resolve(HOST));
  assert.equal(cold.ms, 6_100);
  assert.deepEqual(cold.value, { kind: 'unavailable', host: HOST, reason: 'resolver-unreadable' });
});

test('T7 version read ALLOW: a version answer at 1.4 s on a held host is used', async () => {
  assert.equal(SITE_VERSION_READ_MS, 1_500);
  const h = timedHarness();
  await h.run(h.resolver.resolve(HOST));
  assert.equal(h.versionReads.length, 0, 'REFUSE: a fresh fleet read makes no version read (the answer seeds it)');
  h.jump(VERSION_TTL_MS);
  h.setVersion(h.after(1_400, V2));
  const { value, ms } = await h.run(h.resolver.resolve(HOST));
  assert.equal(ms, 1_400);
  assert.ok(value.kind === 'site');
  assert.equal(value.version, String(Date.parse(V2)));
});

test('T7 version read REFUSE: a hang returns the last good version at 1,500 ms with its signal aborted; with no entry, version-unreadable at 1,500, never 30 s', async () => {
  const h = timedHarness();
  await h.run(h.resolver.resolve(HOST));
  h.jump(VERSION_TTL_MS);
  h.setVersion(h.after(Number.POSITIVE_INFINITY, V2));
  const last = await h.run(h.resolver.resolve(HOST));
  assert.equal(last.ms, 1_500);
  assert.ok(last.value.kind === 'site');
  assert.equal(last.value.version, String(Date.parse(V1)), 'the last good version');
  assert.equal(h.versionReads.at(-1)?.signal?.aborted, true, 'the hung read was aborted');

  h.versions.clear();
  const none = await h.run(h.resolver.resolve(HOST));
  assert.equal(none.ms, 1_500);
  assert.deepEqual(none.value, { kind: 'unavailable', host: HOST, reason: 'version-unreadable' });
});

test('T7: the default deadline timer is the awake-time one (a frozen instance never times out on thaw)', () => {
  const source = readFileSync(new URL('./resolverCore.ts', import.meta.url), 'utf8');
  assert.match(source, /deps\.startTimeout \?\? \(\(ms: number, onExpire: \(\) => void\) => startAwakeTimeout\(ms, onExpire\)\)/);
  assert.match(source, /return await Promise\.race\(\[read\(controller\.signal\), cut\]\);/, 'raced, not trusted to the abort alone');
});

// ---------------------------------------------------------------------------------------------
// Walk defect SC-1: a page's worth of SERIAL callers through the real resolver, on the same virtual
// clock. One request is the gate's one `resolve`, then the render's `credentialsFor` calls one after
// another (the layout, the metadata, each Client read), so a wait the resolver repeats is counted
// here as often as a visitor waits for it. S16's sum (../deadlineChain.test.ts) counts it once.
// ---------------------------------------------------------------------------------------------

/** More than the five credential waits the walk counted on one home page. */
const PAGE_CREDENTIAL_CALLS = 8;
const KEY_A2 = 'key-a-made-up-0003';
type Timed = ReturnType<typeof timedHarness>;

/** One page view: the gate's resolve, then every credential read in series, with what each half waited. */
async function pageView(t: Timed, host = HOST) {
  const readsBefore = t.reads.length;
  const versionReadsBefore = t.versionReads.length;
  const gate = await t.run(t.resolver.resolve(host));
  const waits: number[] = [];
  const keys: (string | undefined)[] = [];
  for (let i = 0; i < PAGE_CREDENTIAL_CALLS; i++) {
    const caller = await t.run(t.resolver.credentialsFor(SITE_A));
    waits.push(caller.ms);
    keys.push(caller.value?.apiKey);
  }
  return {
    kind: gate.value.kind,
    gateMs: gate.ms,
    laterMs: waits.reduce((a, b) => a + b, 0),
    keys: [...new Set(keys)],
    reads: t.reads.length - readsBefore,
    versionReads: t.versionReads.length - versionReadsBefore,
  };
}

/** A harness holding HOST's answer, just past its 60 s. */
async function heldPastTtl(): Promise<Timed> {
  const t = timedHarness();
  await t.run(t.resolver.resolve(HOST));
  t.jump(HOST_TTL_MS);
  return t;
}

const hang = () => new Promise<never>(() => {});
const rekeyed = async (): Promise<FleetRead> => ({ status: 'found', data: siteAnswer({ apiKey: KEY_A2 }) });

test('SC-1 ALLOW: a hung or slow fleet read is waited for once in a page, 3,000 ms; every later caller has the held keys at once', async () => {
  const t = await heldPastTtl();
  const once = { kind: 'site', gateMs: 3_000, laterMs: 0, keys: [KEY_A], reads: 1, versionReads: 1 };
  t.setFleet(hang);
  assert.deepEqual(await pageView(t), once);
  t.setFleet(t.after<FleetRead>(20_000, { status: 'found', data: siteAnswer() }));
  assert.deepEqual(await pageView(t), { ...once, versionReads: 0 }, 'the next page view waits once too, never more');
});

test('SC-1 ALLOW: a failing fleet read is waited for once in a page, a slow failure and a fast one alike', async () => {
  for (const failMs of [0, 2_900]) {
    const t = await heldPastTtl();
    t.setFleet(async () => {
      await t.after(failMs, null)();
      throw new Error('VR_Client_API 503');
    });
    const page = await pageView(t);
    assert.deepEqual([page.kind, page.gateMs, page.laterMs, page.reads], ['site', failMs, 0, 1], `a failure after ${failMs} ms`);
  }
});

test('SC-1 ALLOW: with the fleet and version reads both hung, the page waits 3,000 then 1,500, once each', async () => {
  const t = await heldPastTtl();
  t.setFleet(hang);
  t.setVersion(hang);
  assert.deepEqual(await pageView(t), { kind: 'site', gateMs: 4_500, laterMs: 0, keys: [KEY_A], reads: 1, versionReads: 1 });
});

test('SC-1 ALLOW: a site last read through its www host is still waited for once, on whichever host the visitor used', async () => {
  const t = timedHarness();
  const www = `www.${HOST}`;
  t.setFleet(async (_signal, host) => ({ status: 'found', data: siteAnswer(host === www ? { redirectTo: `https://${HOST}` } : {}) }));
  await t.run(t.resolver.resolve(HOST));
  assert.equal((await t.run(t.resolver.resolve(www))).value.kind, 'redirect');
  t.jump(HOST_TTL_MS);
  t.setFleet(hang);
  const page = await pageView(t);
  assert.deepEqual([page.gateMs, page.laterMs, page.reads], [3_000, 0, 1]);
});

test('SC-1 ALLOW: an answer that turns 60 s old inside a page is waited for once by the render', async () => {
  const t = timedHarness();
  await t.run(t.resolver.resolve(HOST));
  t.jump(HOST_TTL_MS - 1);
  assert.equal((await t.run(t.resolver.resolve(HOST))).ms, 0);
  t.jump(1);
  t.setFleet(hang);
  const waits: number[] = [];
  for (let i = 0; i < PAGE_CREDENTIAL_CALLS; i++) waits.push((await t.run(t.resolver.credentialsFor(SITE_A))).ms);
  assert.deepEqual(waits, [3_000, 0, 0, 0, 0, 0, 0, 0]);
});

test('SC-1 REFUSE: a failure is never held against the next request: it reads again, and a recovered, moved or deleted host shows on it at once', async () => {
  const recovered = await heldPastTtl();
  recovered.setFleet(hang);
  await recovered.run(recovered.resolver.resolve(HOST));
  await recovered.run(recovered.resolver.credentialsFor(SITE_A));
  recovered.setFleet(rekeyed);
  const page = await pageView(recovered);
  assert.deepEqual([page.kind, page.gateMs, page.laterMs, page.keys, page.reads], ['site', 0, 0, [KEY_A2], 1]);

  const changes: [FleetRead, string][] = [
    [{ status: 'unknown' }, 'unknown'],
    [{ status: 'found', data: parkedAnswer({ canonicalHost: HOST }) }, 'parked'],
    [{ status: 'found', data: siteAnswer({ redirectTo: 'https://moved.example.test' }) }, 'redirect'],
  ];
  for (const [answer, kind] of changes) {
    const t = await heldPastTtl();
    t.setFleet(hang);
    await t.run(t.resolver.resolve(HOST));
    await t.run(t.resolver.credentialsFor(SITE_A));
    t.setFleet(async () => answer);
    assert.equal((await t.run(t.resolver.resolve(HOST))).value.kind, kind);
  }
});

test('SC-1 REFUSE: with nothing held, or only an unknown answer, every request still waits the full cold deadline and answers 503', async () => {
  const t = timedHarness();
  t.setFleet(hang);
  for (const reads of [1, 2]) {
    const cold = await t.run(t.resolver.resolve(HOST));
    assert.deepEqual(cold, { value: { kind: 'unavailable', host: HOST, reason: 'resolver-unreadable' }, ms: 6_100 });
    assert.equal(t.reads.length, reads, 'a new request tries again');
  }
  const unknown = timedHarness();
  unknown.setFleet(async () => ({ status: 'unknown' }));
  await unknown.run(unknown.resolver.resolve(HOST));
  unknown.jump(HOST_TTL_MS);
  unknown.setFleet(hang);
  for (let i = 0; i < 2; i++) {
    const cold = await unknown.run(unknown.resolver.resolve(HOST));
    assert.deepEqual([cold.value.kind, cold.ms], ['unavailable', 6_100]);
  }
});

test('SC-1 REFUSE: a remembered failure never lengthens the held answer: 15 minutes after its real read there are no keys, and 503', async () => {
  const t = await heldPastTtl();
  t.setFleet(hang);
  t.jump(LAST_KNOWN_MS - HOST_TTL_MS - 10_000);
  const last = await t.run(t.resolver.resolve(HOST)); // read again at 14 min 50 s, cut at 14 min 53 s
  assert.deepEqual([last.value.kind, last.ms], ['site', 3_000]);
  t.jump(7_000); // 15 min exactly, 7 s after that failure
  for (let caller = 1; caller <= 5; caller += 1) {
    assert.deepEqual(await t.run(t.resolver.credentialsFor(SITE_A)), { value: null, ms: 0 }, `caller ${caller}: no keys, and no second wait`);
  }
  assert.equal((await t.run(t.resolver.resolve(HOST))).value.kind, 'unavailable');
});

test('TPL-HELD-AGES-OUT ALLOW: with no failure remembered, keys 15 minutes old are read again, and a recovered answer is used', async () => {
  const t = await heldPastTtl();
  t.setFleet(rekeyed);
  t.jump(LAST_KNOWN_MS);
  assert.equal((await t.run(t.resolver.credentialsFor(SITE_A))).value?.apiKey, KEY_A2);
});

test('SC-1 REFUSE: 30 s after a failed read a later caller reads again, and a recovered answer is used', async () => {
  const t = await heldPastTtl();
  t.setFleet(hang);
  await t.run(t.resolver.credentialsFor(SITE_A));
  t.setFleet(rekeyed);
  const reads = t.reads.length;
  t.jump(29_999);
  assert.equal((await t.run(t.resolver.credentialsFor(SITE_A))).value?.apiKey, KEY_A);
  assert.equal(t.reads.length, reads, 'inside the 30 s nothing reads');
  t.jump(1);
  assert.equal((await t.run(t.resolver.credentialsFor(SITE_A))).value?.apiKey, KEY_A2);
  assert.equal(t.reads.length, reads + 1);
});
