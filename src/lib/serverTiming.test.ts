import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FIRST_REQUEST_FILTER_PATTERN,
  installRequestTiming,
  requestLine,
  shouldLogRequest,
  startLine,
  timingLineProblems,
  TIMING_AGE_MAX_MS,
  TIMING_ORDINAL_MAX,
  TIMING_SINK,
  type RequestRecord,
} from './serverTiming.ts';

/** Site-server capacity T5 (plan 4.4 Step 5; S24, S25). */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const require = createRequire(import.meta.url);
const serve = require(path.join(ROOT, 'scripts', 'origin-serve.cjs')) as {
  stampRequests: (proto: object, clock: { now: () => number; wall: () => number }, target: Record<symbol, unknown>) => void;
  STAMP_LIMIT: number;
  TIMING_SINK: symbol;
};

const START = Date.UTC(2026, 11, 21, 12, 0, 0);
const record = (ordinal: number, ageMs: number, over: Partial<RequestRecord> = {}): RequestRecord => ({
  ordinal,
  arrivedWallMs: START + ageMs,
  arrivedMs: 1_000,
  headMs: 1_400,
  endedMs: 1_450,
  ...over,
});

test('T5 ALLOW: ordinals 1 to 10 log inside the first 30 s; REFUSE: ordinal 11, and a request at 31,000 ms, do not', () => {
  assert.equal(TIMING_ORDINAL_MAX, 10);
  assert.equal(TIMING_AGE_MAX_MS, 30_000);
  for (let ordinal = 1; ordinal <= 10; ordinal += 1) assert.ok(requestLine(record(ordinal, 500), START), String(ordinal));
  assert.equal(requestLine(record(11, 500), START), null);
  assert.equal(requestLine(record(2, 31_000), START), null);
  assert.ok(requestLine(record(2, 30_000), START), 'the edge of the window logs');
  assert.equal(shouldLogRequest(0, 0), false);
  assert.equal(shouldLogRequest(1, -1), false);
  assert.equal(shouldLogRequest(1.5, 0), false);
});

test('T5 ALLOW: the two lines carry S25\'s fields only, as numbers', () => {
  const req = requestLine(record(1, 250), START) ?? '';
  assert.deepEqual(JSON.parse(req), { event: 'server.request', ordinal: 1, ageMs: 250, wallMs: 450, phases: { headMs: 400, bodyMs: 50 } });
  assert.deepEqual(timingLineProblems(req), []);
  const start = startLine({ initMs: 1234.6, phases: { beforeRegisterMs: 800.2, secretsMs: 300, sentryMs: 120 } });
  assert.deepEqual(JSON.parse(start), { event: 'server.start', initMs: 1235, phases: { beforeRegisterMs: 800, secretsMs: 300, sentryMs: 120 } });
  assert.deepEqual(timingLineProblems(start), []);
  // A request that closed before any head was written logs its wall time with no phases.
  assert.deepEqual(JSON.parse(requestLine(record(3, 10, { headMs: null }), START) ?? ''), { event: 'server.request', ordinal: 3, ageMs: 10, wallMs: 450, phases: {} });
});

test('T5 REFUSE: a line holding host, path, url, ip, siteId or apiKey fails, and the builders never carry one', () => {
  const good = JSON.parse(requestLine(record(1, 250), START) ?? '{}');
  for (const key of ['host', 'path', 'url', 'ip', 'siteId', 'apiKey']) {
    assert.match(timingLineProblems(JSON.stringify({ ...good, [key]: 'made-up' })).join(';'), new RegExp(`field ${key} is not in S25`), key);
    assert.match(timingLineProblems(JSON.stringify({ ...good, phases: { ...good.phases, [key]: 1 } })).join(';'), new RegExp(`phase ${key} is not in S25`), key);
  }
  assert.match(timingLineProblems(JSON.stringify({ ...good, wallMs: 'slow' })).join(';'), /wallMs is not a number/);
  assert.match(timingLineProblems(JSON.stringify({ event: 'server.request', ordinal: 1 })).join(';'), /field wallMs is missing/);
  assert.match(timingLineProblems('{"event":"other"}').join(';'), /unknown event/);
  // Extra input never reaches a line: the builders take named numbers only.
  const smuggled = startLine({ initMs: 1, phases: { secretsMs: 2, host: 3 } as never });
  assert.deepEqual(timingLineProblems(smuggled), []);
  assert.doesNotMatch(smuggled, /host/);
  const smuggledReq = requestLine({ ...record(1, 1), host: 'a.example', siteId: 'x' } as never, START) ?? '';
  assert.deepEqual(timingLineProblems(smuggledReq), []);
  assert.doesNotMatch(smuggledReq, /a\.example|siteId/);
});

/** CloudWatch Logs' JSON filter, for the `{ $.a = "x" && $.b = 1 }` form S24 uses: each term must hold. */
function jsonFilterMatches(pattern: string, line: string): boolean {
  const body = /^\{ (.+) \}$/.exec(pattern)?.[1];
  if (!body) throw new Error(`not a JSON filter: ${pattern}`);
  let event: Record<string, unknown>;
  try {
    event = JSON.parse(line);
  } catch {
    return false;
  }
  return body.split(' && ').every((term) => {
    const m = /^\$\.(\w+) = (?:"([^"]*)"|(-?\d+(?:\.\d+)?))$/.exec(term);
    if (!m) throw new Error(`unsupported term: ${term}`);
    return m[2] !== undefined ? event[m[1]] === m[2] : event[m[1]] === Number(m[3]);
  });
}

test('S24: the filter pattern is the template\'s; ALLOW an ordinal-1 request line; REFUSE ordinal 2 and the start line', () => {
  assert.equal(FIRST_REQUEST_FILTER_PATTERN, '{ $.event = "server.request" && $.ordinal = 1 }');
  const template = readFileSync(path.join(ROOT, 'infra', 'vivreal-sites-origin.yaml'), 'utf8');
  assert.ok(template.includes(`FilterPattern: '${FIRST_REQUEST_FILTER_PATTERN}'`), 'the origin template carries the same pattern');
  assert.ok(template.includes('MetricValue: $.wallMs'));
  assert.equal(jsonFilterMatches(FIRST_REQUEST_FILTER_PATTERN, requestLine(record(1, 5), START) ?? ''), true);
  assert.equal(jsonFilterMatches(FIRST_REQUEST_FILTER_PATTERN, requestLine(record(2, 5), START) ?? ''), false);
  assert.equal(jsonFilterMatches(FIRST_REQUEST_FILTER_PATTERN, startLine({ initMs: 1, phases: {} })), false);
});

test('T5: the wrapper\'s stamp limit and sink are this module\'s (parity)', () => {
  assert.equal(serve.STAMP_LIMIT, TIMING_ORDINAL_MAX);
  assert.equal(serve.TIMING_SINK, TIMING_SINK);
});

test('T5 end to end: the wrapper stamps a real server\'s first requests, holds any that close before the sink, and the sink logs them', async () => {
  class Stamped extends http.Server {}
  const target: Record<symbol, unknown> = {};
  let mono = 0;
  serve.stampRequests(Stamped.prototype, { now: () => (mono += 7), wall: () => START + 100 }, target);
  const server = new Stamped((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  const get = () => fetch(`http://127.0.0.1:${port}/a/path?siteId=made-up`, { headers: { host: 'shop.example' } }).then((r) => r.text());
  try {
    // Two requests close before register() installs the sink (Next listens first): held, then logged.
    await get();
    await get();
    await new Promise((r) => setTimeout(r, 20));
    const lines: string[] = [];
    installRequestTiming({ log: (l) => lines.push(l), processStartWallMs: START, target });
    assert.equal(lines.length, 2, 'the held records are logged on install');
    for (let i = 0; i < 10; i += 1) await get();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(lines.map((l) => JSON.parse(l).ordinal), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'the 11th and 12th get no line');
    for (const line of lines) {
      assert.deepEqual(timingLineProblems(line), [], line);
      assert.doesNotMatch(line, /shop\.example|a\/path|made-up/);
    }
    // A second install keeps the first sink (no doubled lines).
    installRequestTiming({ log: () => assert.fail('a second sink'), processStartWallMs: START, target });
    assert.equal(typeof (target[TIMING_SINK] as { deliver: unknown }).deliver, 'function');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('T5: register() installs the sink before the secret reads and writes one start line, only on the shared server', () => {
  const source = readFileSync(path.join(HERE, '..', 'instrumentation.ts'), 'utf8');
  const register = source.slice(source.indexOf('export async function register'));
  const install = register.indexOf('timing.installRequestTiming({');
  assert.ok(install > 0);
  assert.ok(install < register.indexOf('await readStartSecrets('), 'the sink is in before the secret reads');
  assert.match(register, /if \(sharedServer\) \{\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*timing = await import\("@\/lib\/serverTiming"\);/);
  assert.equal((register.match(/timing\.startLine\(/g) ?? []).length, 1);
  const serveSource = readFileSync(path.join(ROOT, 'scripts', 'origin-serve.cjs'), 'utf8');
  assert.match(serveSource, /if \(require\.main === module\) \{\s*install\(\);\s*showFailedLists\(\);\s*stampRequests\(\);/, 'the bundle\'s handler stamps before Next starts, and last, so a line ends when the real answer does');
});

/** A response stand-in: counts the original `end()` calls and emits `finish` and `close` when the test says. */
class FakeResponse extends EventEmitter {
  ended = 0;
  end(): this {
    this.ended += 1;
    return this;
  }
}

/**
 * Review pass 1 B1: under Lambda a response's `finish` and `close` can wait for the next wake of a frozen
 * environment (M1b: about six minutes on 8 of 80 first requests). The line's time ends at the `end()` call.
 */
function frozenCloseRun(handler: (res: FakeResponse, clock: { at: number }) => void) {
  class Stamped extends http.Server {}
  const target: Record<symbol, unknown> = {};
  const clock = { at: 1_000 };
  serve.stampRequests(Stamped.prototype, { now: () => clock.at, wall: () => START + 200 }, target);
  const lines: string[] = [];
  installRequestTiming({ log: (l) => lines.push(l), processStartWallMs: START, target });
  const server = new Stamped();
  const res = new FakeResponse();
  server.on('request', () => handler(res, clock));
  server.emit('request', {}, res);
  return { lines, res, clock };
}

test('B1 ALLOW: a response ended at 450 ms and closed 360,000 ms later logs wallMs 450, at the end() call', () => {
  const { lines, res, clock } = frozenCloseRun((r, c) => {
    c.at = 1_450;
    r.end();
  });
  assert.equal(res.ended, 1, 'the original end() ran once');
  assert.equal(lines.length, 1, 'the line is written at end(), before any close');
  clock.at = 361_450;
  res.emit('finish');
  res.emit('close');
  assert.equal(lines.length, 1, 'close adds no second line');
  assert.deepEqual(JSON.parse(lines[0]), { event: 'server.request', ordinal: 1, ageMs: 200, wallMs: 450, phases: {} });
});

test('B1 REFUSE: the close-time value (360,450 ms) is never what the line carries, and a second end() adds nothing', () => {
  const { lines, res } = frozenCloseRun((r, c) => {
    c.at = 1_450;
    r.end();
    c.at = 361_450;
    r.end();
  });
  res.emit('close');
  assert.equal(res.ended, 2, 'every end() call still reaches the response');
  assert.equal(lines.length, 1);
  assert.notEqual(JSON.parse(lines[0]).wallMs, 360_450);
  assert.equal(JSON.parse(lines[0]).wallMs, 450);
});

test('B1 REFUSE: a response that never ends (the client went away) gets no line, however late it closes', () => {
  const { lines, res, clock } = frozenCloseRun(() => {});
  clock.at = 361_450;
  res.emit('finish');
  res.emit('close');
  assert.deepEqual(lines, []);
});
