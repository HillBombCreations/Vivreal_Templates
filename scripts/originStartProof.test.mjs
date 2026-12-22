// Site-server capacity T5 (plan S25; walk row B-1): the start proof's timing check. The proof is plain JavaScript (it
// runs as `node` on the release runner), so its field lists and init bound are copies of src/lib/serverTiming.ts; the
// parity is held here, and the verdict's ALLOW and REFUSE cases run on any platform (the zip tests are Linux only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INIT_BOUND_MS, TIMING_FIELDS, timingVerdict } from './origin-start-proof.mjs';
import {
  REQUEST_PHASES,
  SERVER_INIT_BOUND_MS,
  START_PHASES,
  requestLine,
  startLine,
  timingLineProblems,
} from '../src/lib/serverTiming.ts';

const START = startLine({ initMs: 1234.4, phases: { beforeRegisterMs: 900, secretsMs: 210, sentryMs: 120 } });
const REQUEST = (ordinal, wallMs) =>
  requestLine({ ordinal, arrivedWallMs: 1_000 + ordinal, arrivedMs: 10, headMs: 10 + wallMs / 2, closedMs: 10 + wallMs }, 1_000);
const notS25 = (line) => timingVerdict(line).problems.some((p) => p.startsWith('a timing line is not S25'));

test('parity: the proof holds serverTiming.ts bound, phases and line keys', () => {
  assert.equal(INIT_BOUND_MS, SERVER_INIT_BOUND_MS);
  assert.deepEqual(TIMING_FIELDS['server.start'].phases, [...START_PHASES]);
  assert.deepEqual(TIMING_FIELDS['server.request'].phases, [...REQUEST_PHASES]);
  assert.deepEqual(Object.keys(JSON.parse(START)), TIMING_FIELDS['server.start'].keys);
  assert.deepEqual(Object.keys(JSON.parse(REQUEST(1, 40))), TIMING_FIELDS['server.request'].keys);
  assert.deepEqual(Object.keys(TIMING_FIELDS), ['server.start', 'server.request']);
});

test('parity: the proof and serverTiming.ts agree, line by line, on what meets S25', () => {
  const corpus = [
    START,
    REQUEST(1, 40),
    REQUEST(10, 3),
    '{"event":"server.start","initMs":10,"phases":{}}',
    '{"event":"server.start","initMs":10,"phases":{},"host":"a.example"}',
    '{"event":"server.request","ordinal":1,"ageMs":5,"wallMs":5,"phases":{},"path":"/about"}',
    '{"event":"server.request","ordinal":1,"ageMs":5,"phases":{}}',
    '{"event":"server.start","initMs":"10","phases":{}}',
    '{"event":"server.start","initMs":10,"phases":{"siteId":1}}',
    '{"event":"server.start","initMs":10,"phases":{"secretsMs":"2"}}',
    '{"event":"server.start","initMs":10,"phases":[]}',
    '{"event":"server.start","initMs":10',
  ];
  for (const line of corpus) {
    assert.equal(notS25(line), timingLineProblems(line).length > 0, line);
  }
  // The control: the corpus holds both answers, so agreement is not two empty sets.
  assert.ok(corpus.some(notS25) && corpus.some((l) => !notS25(l)));
});

test('ALLOW: one start line and request lines among other output pass, and the numbers are read', () => {
  const log = ['Listening on port 3000', START, '[edgeSiteMap] something else', REQUEST(1, 40), REQUEST(2, 8), ''].join('\n');
  const v = timingVerdict(log);
  assert.deepEqual(v.problems, []);
  assert.equal(v.initMs, 1234);
  assert.equal(v.firstRequestWallMs, 40);
});

test('ALLOW: a start exactly at the bound passes; REFUSE: one millisecond over it fails, naming the init', () => {
  const at = timingVerdict(['{"event":"server.start","initMs":5000,"phases":{}}', REQUEST(1, 1)].join('\n'));
  assert.deepEqual(at.problems, []);
  const over = timingVerdict(['{"event":"server.start","initMs":5001,"phases":{}}', REQUEST(1, 1)].join('\n'));
  assert.deepEqual(over.problems, ['init 5001 ms is over the 5000 ms bound']);
  assert.equal(over.initMs, 5001);
});

test('REFUSE: no start line, two start lines, or no request line fail', () => {
  assert.deepEqual(timingVerdict(REQUEST(1, 4)).problems, ['0 server.start lines, not 1']);
  assert.deepEqual(timingVerdict([START, START, REQUEST(1, 4)].join('\n')).problems, ['2 server.start lines, not 1']);
  assert.deepEqual(timingVerdict(START).problems, ['no server.request line']);
  assert.equal(timingVerdict(START).firstRequestWallMs, null);
});

test('REFUSE: a line carrying a field outside S25 (a host, a path) fails the proof', () => {
  const host = timingVerdict(['{"event":"server.start","initMs":10,"phases":{},"host":"a.example"}', START, REQUEST(1, 4)].join('\n'));
  assert.deepEqual(host.problems, ['a timing line is not S25: field host is not in S25']);
  const path = timingVerdict([START, '{"event":"server.request","ordinal":1,"ageMs":5,"wallMs":5,"phases":{},"path":"/x"}'].join('\n'));
  assert.ok(path.problems.includes('a timing line is not S25: field path is not in S25'), path.problems.join(' | '));
});

test('REFUSE: a CRLF log reads the same as LF, and a broken timing line is not skipped', () => {
  assert.deepEqual(timingVerdict([START, REQUEST(1, 4)].join('\r\n')).problems, []);
  const broken = timingVerdict([START, REQUEST(1, 4), '{"event":"server.request","ordinal":2'].join('\n'));
  assert.deepEqual(broken.problems, ['a timing line is not S25: not one JSON line']);
});
