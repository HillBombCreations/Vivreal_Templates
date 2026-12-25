'use strict';
/**
 * The origin function's handler wrapper (release E 9.2.9 B2), started by the bundle's `run.sh` under the AWS Lambda
 * Web Adapter. It sets two cache rules on every answer at the moment its head is written, where the final status and
 * headers are known, then starts Next's standalone server unchanged:
 *
 *  - TPL-ERR-NOSTORE: every 5xx carries `Cache-Control: no-store`. The sites distribution holds no 5xx (its error
 *    caching minimum is 0, EH-EDGE-ERRORS), and a failed ISR render's 500 from Next carries no Cache-Control line at
 *    all (measured, ListLoadFailedNotice.tsx), so nothing downstream may keep one.
 *  - F453-TPL-2: an ISR HTML page (200, text/html, a shared `s-maxage`, not noindex) gains `stale-if-error=86400`,
 *    so the edge may serve its last good copy for a day while the server fails (OQ-E20; the sites cache policy's
 *    MaxTTL 86,460 is EventHandler's EH-3). Nothing else gains it: a 404, a redirect, a noindex answer, and every
 *    per-request answer (force-dynamic, the `~q` twin, `/book`, a degraded render), which Next already sends
 *    `private, no-store`.
 *
 * It also starts the clock on a process's first requests (site-server capacity T5, plan S25): Next's standalone server
 * listens before it runs `register()`, so the first request can arrive before any app code. Each of the first
 * STAMP_LIMIT requests is stamped here (arrival, head written, `end()` called) and handed to the sink that
 * `src/lib/serverTiming.ts` installs from `register()`, which decides which get a `server.request` line and writes it;
 * a record that ends before the sink exists is held for it. Numbers only: no request field is read or kept.
 *
 * Plain CommonJS with no dependency: it is copied into the bundle beside `server.js` (scripts/pack-origin.sh).
 */
// CommonJS on purpose: it runs as `node serve.cjs` beside Next's CommonJS `server.js`, with no build step.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const http = require('node:http');

const STALE_IF_ERROR = 'stale-if-error=86400';
const NO_STORE = 'no-store';
const WRAPPED = Symbol.for('vivreal.origin.cacheRules');
const STAMPED = Symbol.for('vivreal.origin.requestStamps');
const STAMP = Symbol.for('vivreal.origin.requestStamp');
/** The sink `src/lib/serverTiming.ts` installs (TIMING_SINK there; the parity is tested). */
const TIMING_SINK = Symbol.for('vivreal.origin.requestTiming');
/** How many requests are stamped: TIMING_ORDINAL_MAX in `src/lib/serverTiming.ts` (the parity is tested). */
const STAMP_LIMIT = 10;
let clockNow = () => performance.now();

const text = (value) => (Array.isArray(value) ? value.join(', ') : value === undefined || value === null ? '' : String(value));

/**
 * The Cache-Control an answer leaves with, or undefined to leave it as it is. Pure.
 * @param {{ status: number, cacheControl?: unknown, contentType?: unknown, robots?: unknown }} answer
 */
function cacheControlFor(answer) {
  if (answer.status >= 500) return NO_STORE;
  if (answer.status !== 200) return undefined;
  const cacheControl = text(answer.cacheControl).toLowerCase();
  if (!/(^|[\s,])s-maxage=\d+/.test(cacheControl)) return undefined;
  if (/(^|[\s,])(private|no-store|no-cache)([\s,=]|$)/.test(cacheControl)) return undefined;
  if (/(^|[\s,])stale-if-error=/.test(cacheControl)) return undefined;
  if (!text(answer.contentType).toLowerCase().startsWith('text/html')) return undefined;
  if (/noindex/i.test(text(answer.robots))) return undefined;
  return `${text(answer.cacheControl)}, ${STALE_IF_ERROR}`;
}

/** Fold a `writeHead` headers argument (an object, or Node's flat [name, value, ...] list) into the response. */
function foldHeaders(res, headers) {
  if (Array.isArray(headers)) {
    for (let i = 0; i + 1 < headers.length; i += 2) res.appendHeader(headers[i], headers[i + 1]);
    return;
  }
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
}

/** Patch `writeHead` (explicit, and the implicit one before a first write) on a ServerResponse prototype, once. */
function install(proto = http.ServerResponse.prototype) {
  if (proto[WRAPPED]) return;
  const original = proto.writeHead;
  proto.writeHead = function writeHead(statusCode, reason, headers) {
    let message = reason;
    let extra = headers;
    if (typeof message !== 'string') {
      extra = message;
      message = undefined;
    }
    if (extra && typeof extra === 'object') foldHeaders(this, extra);
    const next = cacheControlFor({
      status: statusCode,
      cacheControl: this.getHeader('cache-control'),
      contentType: this.getHeader('content-type'),
      robots: this.getHeader('x-robots-tag'),
    });
    if (next !== undefined) this.setHeader('cache-control', next);
    const stamp = this[STAMP];
    if (stamp && stamp.headMs === null) stamp.headMs = clockNow();
    return message === undefined ? original.call(this, statusCode) : original.call(this, statusCode, message);
  };
  proto[WRAPPED] = true;
}

/**
 * Stamp a process's first STAMP_LIMIT requests on a Server prototype, once. `clock` and `target` are for tests: the
 * monotonic and wall clocks, and the object the sink lives on (the process global in the bundle).
 */
function stampRequests(proto = http.Server.prototype, clock = { now: () => performance.now(), wall: () => Date.now() }, target = globalThis) {
  if (proto[STAMPED]) return;
  clockNow = clock.now;
  let ordinal = 0;
  const emit = proto.emit;
  proto.emit = function emitStamped(event, req, res) {
    if (event === 'request' && ordinal < STAMP_LIMIT && res && typeof res.end === 'function') {
      ordinal += 1;
      const stamp = { ordinal, arrivedWallMs: clock.wall(), arrivedMs: clock.now(), headMs: null };
      res[STAMP] = stamp;
      // The request's time ends at its `end()` call, never at `finish` or `close`: under Lambda those can wait for the
      // next wake of a frozen environment (M1b measured about six minutes on 8 of 80 first requests), which would put
      // the freeze into `wallMs` and page the first-request alarm on false data. The Web Adapter cannot finish the
      // invocation before `end()` is called, so the time to it is time the visitor waited. The record is handed off at
      // that moment; a response that never ends (the client went away) gets no line.
      const end = res.end;
      let ended = false;
      res.end = function endStamped() {
        const out = end.apply(this, arguments);
        if (!ended) {
          ended = true;
          try {
            const record = { ...stamp, endedMs: clock.now() };
            const sink = target[TIMING_SINK] || (target[TIMING_SINK] = { pending: [], deliver: null });
            if (sink.deliver) sink.deliver(record);
            else if (sink.pending.length < STAMP_LIMIT) sink.pending.push(record);
          } catch {
            // A timing line is never worth a request: a failed hand-off costs the line only.
          }
        }
        return out;
      };
    }
    return emit.apply(this, arguments);
  };
  proto[STAMPED] = true;
}

module.exports = { cacheControlFor, install, stampRequests, STALE_IF_ERROR, STAMP_LIMIT, TIMING_SINK };

if (require.main === module) {
  install();
  stampRequests();
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- Next's standalone server, started after the patch
  require('./server.js');
}
