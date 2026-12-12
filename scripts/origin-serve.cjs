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
 * Plain CommonJS with no dependency: it is copied into the bundle beside `server.js` (scripts/pack-origin.sh).
 */
// CommonJS on purpose: it runs as `node serve.cjs` beside Next's CommonJS `server.js`, with no build step.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const http = require('node:http');

const STALE_IF_ERROR = 'stale-if-error=86400';
const NO_STORE = 'no-store';
const WRAPPED = Symbol.for('vivreal.origin.cacheRules');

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
    return message === undefined ? original.call(this, statusCode) : original.call(this, statusCode, message);
  };
  proto[WRAPPED] = true;
}

module.exports = { cacheControlFor, install, STALE_IF_ERROR };

if (require.main === module) {
  install();
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- Next's standalone server, started after the patch
  require('./server.js');
}
