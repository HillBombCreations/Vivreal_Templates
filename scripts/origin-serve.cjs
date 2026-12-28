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
 * TPL-ISR-LIST-500: a stored page whose list could not load must not be stored, and Next has one answer for that, a
 * bare "Internal Server Error". So when a list failed while this server was making such an answer (`LIST_FAILED`,
 * counted by ListLoadFailedNotice.tsx), the page is asked for once more from this same server under `RENDER_AGAIN_KEY`,
 * which the gate sends to the page's per-request twin, and that page is sent in place of the bare words. When its list
 * failed again it shows its notice and leaves as a 503, never a 200: on a 5xx the edge shows its own last good copy when
 * it holds one, which is better than a page with a part missing, and only a visitor it has no copy for sees this one.
 * When its list loaded this time it is the whole page, and leaves as the uncached 200 it is.
 *
 * ENCODED-DOTS-OTHER-SITE: a part of an address that is only dots is refused here. The edge puts the business's own host
 * in front (`/_h/<host>/...`), and whoever reads the whole as a web address takes `%2e%2e` for `..`, so
 * `/%2e%2e/<another host>/` showed that business's page under this one's address. The adapter reads it so before this
 * server is asked: `req.url` holds no dots any more (nor a `\`), and only its `x-amzn-request-context` header still says
 * what was sent. So both are judged: the header for what the adapter worked out, `req.url` for what it leaves alone
 * (dots encoded twice, an encoded slash) and for Next, which reads it after this.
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
/** How many renders showed a failed list: ListLoadFailedNotice.tsx adds one each time (the parity is tested). */
const LIST_FAILED = Symbol.for('vivreal.origin.listFailed');
const SHOWS_FAILED_LISTS = Symbol.for('vivreal.origin.showsFailedLists');
const REFUSES_DOTS = Symbol.for('vivreal.origin.refusesDots');
/** The query key that asks for a page's per-request twin: RENDER_AGAIN_KEY in `src/lib/hosting/gate.ts` (the parity is tested). */
const RENDER_AGAIN_KEY = 'vr-again';
/** On the notice's own element: a second page that shows it still has a part missing. */
const NOTICE_MARK = 'data-list-load-failed=';
/** The second render's time: with the first it stays inside the site server's 30 s. */
const RENDER_AGAIN_MS = 10_000;
/** Never copied from the second answer: they belong to its own connection. */
const CONNECTION_HEADERS = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-length', 'date']);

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

/**
 * A visitor's page load through the edge: not a client-side navigation (Next answers its 500 with a full load), not a
 * second render, not a request with a body, which the second ask would announce and never send.
 */
function mayRenderAgain(req) {
  if (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding']) return false;
  return req.method === 'GET' && !req.headers.rsc && req.url.startsWith('/_h/') && !req.url.includes(`${RENDER_AGAIN_KEY}=`);
}

/**
 * Ask this server for the page's per-request twin; `done` gets the answer, or null when it is not a whole page.
 * `arrived` is the request's address and headers before Next saw it: the middleware takes the edge's header off the
 * request and adds its own, so a copy made later is refused by the gate.
 */
function renderAgain(req, arrived, done) {
  let settled = false;
  const settle = (answer) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    done(answer);
  };
  const again = http.get(
    {
      host: req.socket.localAddress,
      port: req.socket.localPort,
      path: `${arrived.url}${arrived.url.includes('?') ? '&' : '?'}${RENDER_AGAIN_KEY}=1`,
      headers: { ...arrived.headers, 'accept-encoding': 'identity', connection: 'close' },
      agent: false,
    },
    (answer) => {
      const chunks = [];
      answer.on('data', (chunk) => chunks.push(chunk));
      answer.on('error', () => settle(null));
      answer.on('end', () => {
        const isPage = answer.statusCode === 200 && text(answer.headers['content-type']).toLowerCase().startsWith('text/html');
        const body = Buffer.concat(chunks);
        settle(isPage ? { status: body.includes(NOTICE_MARK) ? 503 : 200, headers: answer.headers, body } : null);
      });
    },
  );
  const timer = setTimeout(() => {
    settle(null);
    again.destroy();
  }, RENDER_AGAIN_MS);
  again.on('error', () => settle(null));
}

/** Hold back one response's bare 500 when a list failed while it was made, and send the second page instead. */
function showFailedList(req, res, target) {
  const sent = { writeHead: res.writeHead, write: res.write, end: res.end, flushHeaders: res.flushHeaders };
  const arrived = { url: req.url, headers: { ...req.headers } };
  const before = target[LIST_FAILED];
  let head = null;
  let held = false;
  let asked = false;
  const holds = (status) => {
    if (!held && !res.headersSent && status === 500 && target[LIST_FAILED] !== before) held = true;
    return held;
  };
  const release = () => Object.assign(res, sent);
  res.writeHead = function heldWriteHead(status) {
    if (!holds(status)) return sent.writeHead.apply(this, arguments);
    head = arguments;
    return this;
  };
  res.flushHeaders = function heldFlush() {
    return holds(this.statusCode) ? undefined : sent.flushHeaders.apply(this, arguments);
  };
  res.write = function heldWrite() {
    return holds(this.statusCode) ? true : sent.write.apply(this, arguments);
  };
  res.end = function heldEnd() {
    if (!holds(this.statusCode)) return sent.end.apply(this, arguments);
    if (asked) return this; // ended twice while it is held: the first call's answer is on its way
    asked = true;
    const bare = arguments;
    renderAgain(req, arrived, (page) => {
      release();
      if (!page) {
        if (head) res.writeHead(...head);
        res.end(...bare);
        return;
      }
      for (const name of res.getHeaderNames()) res.removeHeader(name);
      for (const [name, value] of Object.entries(page.headers)) if (!CONNECTION_HEADERS.has(name)) res.setHeader(name, value);
      res.statusMessage = undefined; // the failed answer's words, if it had its own
      res.writeHead(page.status);
      res.end(page.body);
    });
    return this;
  };
}

/** Patch a Server prototype, once, so every page load that may need `showFailedList` has it. `target` is for tests. */
function showFailedLists(proto = http.Server.prototype, target = globalThis) {
  if (proto[SHOWS_FAILED_LISTS]) return;
  const emit = proto.emit;
  proto.emit = function emitShowing(event, req, res) {
    if (event === 'request' && mayRenderAgain(req)) showFailedList(req, res, target);
    return emit.apply(this, arguments);
  };
  proto[SHOWS_FAILED_LISTS] = true;
}

/** The answer for an address that is never a page: NEVER_A_PAGE_* in `src/lib/neverAPagePath.ts` (the parity is tested). */
const NEVER_A_PAGE = {
  status: 404,
  headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'private, no-cache, no-store, max-age=0, must-revalidate' },
  body: 'Not found',
};

/** `path` with every `%XX` read, also one that another one spells (`%252e`). One walk: a code is read as soon as it is whole. */
function fullyDecoded(path) {
  const out = [];
  for (const char of path) {
    out.push(char);
    while (out.length > 2 && out[out.length - 3] === '%') {
      const code = out[out.length - 2] + out[out.length - 1];
      if (!/^[0-9a-f]{2}$/i.test(code)) break;
      out.length -= 3;
      out.push(String.fromCharCode(parseInt(code, 16)));
    }
  }
  return out.join('');
}

/**
 * Whether a part of the path is only dots, plain or encoded. A backslash ends a part as a slash does, and a tab or a
 * line break is no character at all: what reads an address drops them.
 */
function hasDotPart(path) {
  return fullyDecoded(path).replace(/[\t\r\n]/g, '').split(/[/\\]/).some((part) => /^\.+$/.test(part));
}

/** The same for an address, up to its query. */
function hasDotSegment(url) {
  return hasDotPart(url.split(/[?#]/, 1)[0]);
}

/**
 * The path as the visitor sent it, from the header the Lambda Web Adapter writes itself on every request (a visitor's own
 * copy is replaced). It is a path alone, decoded once already, so a `?` or `#` in it is part of a name and ends nothing.
 * Empty when no adapter stands in front (a front door, a local run) or the header does not say.
 */
function sentPath(req) {
  try {
    const path = JSON.parse(req.headers['x-amzn-request-context'])?.http?.path;
    return typeof path === 'string' ? path : '';
  } catch {
    return ''; // no header, or not JSON: `req.url` is judged on its own
  }
}

/** Patch a Server prototype, once, so such an address is answered before anything else reads the request. */
function refuseDotSegments(proto = http.Server.prototype) {
  if (proto[REFUSES_DOTS]) return;
  const emit = proto.emit;
  proto.emit = function emitRefusing(event, req, res) {
    if (event !== 'request' || !(hasDotSegment(req.url) || hasDotPart(sentPath(req)))) return emit.apply(this, arguments);
    res.writeHead(NEVER_A_PAGE.status, NEVER_A_PAGE.headers);
    res.end(NEVER_A_PAGE.body);
    return true;
  };
  proto[REFUSES_DOTS] = true;
}

module.exports = { cacheControlFor, hasDotSegment, install, refuseDotSegments, stampRequests, showFailedLists, LIST_FAILED, RENDER_AGAIN_KEY, STALE_IF_ERROR, STAMP_LIMIT, TIMING_SINK };

if (require.main === module) {
  install();
  showFailedLists();
  stampRequests();
  refuseDotSegments();
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- Next's standalone server, started after the patch
  require('./server.js');
}
