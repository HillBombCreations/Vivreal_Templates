/**
 * The shared site server's timing lines (site-server capacity T5; plan S25, S24): one `server.start`
 * line per process and one `server.request` line for each of a process's first requests, as single
 * JSON lines on stdout, so CloudWatch Logs can read them as JSON (the first-request metric filter,
 * `infra/vivreal-sites-origin.yaml` FirstRequestMetricFilter, reads `$.wallMs` of ordinal 1).
 *
 * WHICH REQUESTS. Ordinals 1 to 10, while the process is at most 30 s old, whichever ends first. A
 * young process is what the lines are for (M2: the first requests after a cold start); a warm one
 * logs nothing more.
 *
 * WHAT A LINE HOLDS. Numbers only: `server.start` is `event`, `initMs`, `phases`; `server.request` is
 * `event`, `ordinal`, `ageMs`, `wallMs`, `phases`. Never a host, path, address, key or site id: the
 * builders below take named numbers and nothing else, and `timingLineProblems` is the check the tests
 * hold every line to.
 *
 * WHERE THE TIMES COME FROM. A request's clock starts in the handler wrapper (`scripts/origin-serve.cjs`),
 * because Next's standalone server listens before it runs `register()` (`src/instrumentation.ts`), so the
 * first request can arrive before any app code: the wrapper stamps each of the first requests (arrival,
 * head written, `end()` called) and hands the record to the sink this module installs, holding any record that
 * ends before the sink exists. `ageMs` is wall-clock age (`Date.now()` against the process's start),
 * which keeps counting through a Lambda freeze; `wallMs` is the monotonic time inside one request.
 *
 * Plain module, no import: `node --test` drives it.
 */

export const TIMING_ORDINAL_MAX = 10;
export const TIMING_AGE_MAX_MS = 30_000;

/**
 * S16's init term: the most a new instance's start (Lambda init, the bundle's load and `register()`,
 * the `server.start` line's `initMs`) may take of the first request's 30 s. It is a planning bound the
 * deadline chain holds (`deadlineChain.test.ts`), watched in production by the start line, not a
 * timer: nothing cuts a start at it.
 */
export const SERVER_INIT_BOUND_MS = 5_000;

/** S24: the metric filter that reads the first request's wall time. */
export const FIRST_REQUEST_FILTER_PATTERN = '{ $.event = "server.request" && $.ordinal = 1 }';

/** The phase names a line may carry; anything else is dropped by the builders. */
export const START_PHASES = ['beforeRegisterMs', 'secretsMs', 'sentryMs'] as const;
export const REQUEST_PHASES = ['headMs', 'bodyMs'] as const;

export type StartPhase = (typeof START_PHASES)[number];
export type RequestPhase = (typeof REQUEST_PHASES)[number];

/** The global the wrapper hands request records to (`scripts/origin-serve.cjs` TIMING_SINK). */
export const TIMING_SINK = Symbol.for('vivreal.origin.requestTiming');

/** One request as the wrapper measured it (monotonic ms for the three marks, wall ms for the arrival). */
export interface RequestRecord {
  readonly ordinal: number;
  /** `Date.now()` at arrival. */
  readonly arrivedWallMs: number;
  /** `performance.now()` at arrival, head written (null when none was) and the `end()` call (never `close`: see origin-serve.cjs). */
  readonly arrivedMs: number;
  readonly headMs: number | null;
  readonly endedMs: number;
}

export interface TimingSink {
  pending: RequestRecord[];
  deliver: ((record: RequestRecord) => void) | null;
}

const ms = (n: number): number => Math.max(0, Math.round(n));

/** Whether the request with this ordinal, at this process age, gets a line. */
export function shouldLogRequest(ordinal: number, ageMs: number): boolean {
  return Number.isInteger(ordinal) && ordinal >= 1 && ordinal <= TIMING_ORDINAL_MAX && ageMs >= 0 && ageMs <= TIMING_AGE_MAX_MS;
}

function pickPhases<K extends string>(names: readonly K[], phases: Partial<Record<K, number>>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const name of names) {
    const value = phases[name];
    if (typeof value === 'number' && Number.isFinite(value)) out[name] = ms(value);
  }
  return out;
}

/** The `server.start` line. */
export function startLine(input: { initMs: number; phases: Partial<Record<StartPhase, number>> }): string {
  return JSON.stringify({ event: 'server.start', initMs: ms(input.initMs), phases: pickPhases(START_PHASES, input.phases) });
}

/** The `server.request` line for `record`, or null when the request is outside the window. */
export function requestLine(record: RequestRecord, processStartWallMs: number): string | null {
  const ageMs = record.arrivedWallMs - processStartWallMs;
  if (!shouldLogRequest(record.ordinal, ageMs)) return null;
  const phases: Partial<Record<RequestPhase, number>> =
    record.headMs === null ? {} : { headMs: record.headMs - record.arrivedMs, bodyMs: record.endedMs - record.headMs };
  return JSON.stringify({
    event: 'server.request',
    ordinal: record.ordinal,
    ageMs: ms(ageMs),
    wallMs: ms(record.endedMs - record.arrivedMs),
    phases: pickPhases(REQUEST_PHASES, phases),
  });
}

const START_KEYS = ['event', 'initMs', 'phases'];
const REQUEST_KEYS = ['event', 'ordinal', 'ageMs', 'wallMs', 'phases'];

/** What is wrong with a timing line against S25; empty when it is right. */
export function timingLineProblems(line: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return ['not one JSON line'];
  }
  if (line.includes('\n')) return ['more than one line'];
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return ['not an object'];
  const obj = parsed as Record<string, unknown>;
  const [keys, phaseNames]: [string[], readonly string[]] =
    obj.event === 'server.start' ? [START_KEYS, START_PHASES] : obj.event === 'server.request' ? [REQUEST_KEYS, REQUEST_PHASES] : [[], []];
  if (!keys.length) return [`unknown event ${String(obj.event)}`];
  const problems: string[] = [];
  for (const key of Object.keys(obj)) if (!keys.includes(key)) problems.push(`field ${key} is not in S25`);
  for (const key of keys) if (!(key in obj)) problems.push(`field ${key} is missing`);
  for (const key of keys) {
    if (key === 'event' || key === 'phases') continue;
    if (typeof obj[key] !== 'number' || !Number.isFinite(obj[key])) problems.push(`field ${key} is not a number`);
  }
  const phases = obj.phases;
  if (typeof phases !== 'object' || phases === null || Array.isArray(phases)) problems.push('phases is not an object');
  else {
    for (const [name, value] of Object.entries(phases)) {
      if (!phaseNames.includes(name)) problems.push(`phase ${name} is not in S25`);
      if (typeof value !== 'number' || !Number.isFinite(value)) problems.push(`phase ${name} is not a number`);
    }
  }
  return problems;
}

/**
 * Installs the sink the wrapper hands request records to, and logs any record that ended before it
 * existed. Once per process; a second call keeps the first sink.
 */
export function installRequestTiming(deps: {
  log: (line: string) => void;
  processStartWallMs: number;
  target?: Record<symbol, unknown>;
}): void {
  const target = deps.target ?? (globalThis as unknown as Record<symbol, unknown>);
  const sink = (target[TIMING_SINK] as TimingSink | undefined) ?? { pending: [], deliver: null };
  target[TIMING_SINK] = sink;
  if (sink.deliver) return;
  const deliver = (record: RequestRecord) => {
    const line = requestLine(record, deps.processStartWallMs);
    if (line) deps.log(line);
  };
  sink.deliver = deliver;
  const held = sink.pending.splice(0);
  for (const record of held) deliver(record);
}
