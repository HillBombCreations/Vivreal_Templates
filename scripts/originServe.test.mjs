// The origin handler wrapper (scripts/origin-serve.cjs), release E 9.2.9 B2: TPL-ERR-NOSTORE and F453-TPL-2.
// The rules are checked as a pure function, then through a real node:http server with the wrapper installed on the
// real ServerResponse prototype, so the implicit head (a first write) and the explicit one are both covered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { cacheControlFor, install, STALE_IF_ERROR } = require('./origin-serve.cjs');

const ISR = 's-maxage=300, stale-while-revalidate=31535700';
const DYNAMIC = 'private, no-cache, no-store, max-age=0, must-revalidate';
const HTML = 'text/html; charset=utf-8';

test('F453-TPL-2 ALLOW: an ISR HTML page gains stale-if-error=86400', () => {
  assert.equal(STALE_IF_ERROR, 'stale-if-error=86400');
  assert.equal(cacheControlFor({ status: 200, cacheControl: ISR, contentType: HTML }), `${ISR}, stale-if-error=86400`);
});

test('F453-TPL-2 REFUSE: a 404, a redirect, a noindex page, a per-request answer, a non-HTML answer and one that has it gain nothing', () => {
  assert.equal(cacheControlFor({ status: 404, cacheControl: ISR, contentType: HTML }), undefined);
  assert.equal(cacheControlFor({ status: 301, cacheControl: ISR, contentType: HTML }), undefined);
  assert.equal(cacheControlFor({ status: 308, cacheControl: ISR, contentType: HTML }), undefined);
  assert.equal(cacheControlFor({ status: 200, cacheControl: ISR, contentType: HTML, robots: 'noindex, nofollow' }), undefined);
  assert.equal(cacheControlFor({ status: 200, cacheControl: DYNAMIC, contentType: HTML }), undefined);
  assert.equal(cacheControlFor({ status: 200, cacheControl: 'no-store', contentType: HTML }), undefined);
  assert.equal(cacheControlFor({ status: 200, cacheControl: 'private, s-maxage=60', contentType: HTML }), undefined);
  assert.equal(cacheControlFor({ status: 200, cacheControl: 'public, max-age=60', contentType: HTML }), undefined);
  assert.equal(cacheControlFor({ status: 200, cacheControl: ISR, contentType: 'text/x-component' }), undefined);
  assert.equal(cacheControlFor({ status: 200, cacheControl: ISR, contentType: 'image/webp' }), undefined);
  assert.equal(cacheControlFor({ status: 200, cacheControl: `${ISR}, stale-if-error=60`, contentType: HTML }), undefined);
  assert.equal(cacheControlFor({ status: 200, cacheControl: undefined, contentType: HTML }), undefined);
});

test('TPL-ERR-NOSTORE ALLOW: every 5xx leaves with no-store, whatever it carried (none included)', () => {
  for (const status of [500, 502, 503, 504]) {
    assert.equal(cacheControlFor({ status, cacheControl: undefined, contentType: HTML }), 'no-store', String(status));
    assert.equal(cacheControlFor({ status, cacheControl: ISR, contentType: HTML }), 'no-store', String(status));
  }
});

test('TPL-ERR-NOSTORE REFUSE: a 200 page keeps its ISR headers (never no-store)', () => {
  const out = cacheControlFor({ status: 200, cacheControl: ISR, contentType: HTML });
  assert.ok(out?.startsWith(ISR));
  assert.ok(!/no-store/.test(out));
});

async function serve(handler) {
  install();
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    get: (p) => fetch(`http://127.0.0.1:${port}${p}`),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('through node:http: a forced 500 with no Cache-Control, an ISR page (implicit head) and a 404 (writeHead with headers)', async () => {
  const s = await serve((req, res) => {
    if (req.url === '/boom') {
      res.statusCode = 500;
      res.end('error');
      return;
    }
    if (req.url === '/page') {
      res.setHeader('content-type', HTML);
      res.setHeader('cache-control', ISR);
      res.write('<p>');
      res.end('page</p>');
      return;
    }
    res.writeHead(404, { 'content-type': HTML, 'cache-control': ISR });
    res.end('missing');
  });
  try {
    const boom = await s.get('/boom');
    assert.equal(boom.status, 500);
    assert.equal(boom.headers.get('cache-control'), 'no-store');
    const page = await s.get('/page');
    assert.equal(page.headers.get('cache-control'), `${ISR}, stale-if-error=86400`);
    assert.equal(await page.text(), '<p>page</p>');
    const missing = await s.get('/missing');
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('cache-control'), ISR);
  } finally {
    await s.close();
  }
});

test('through node:http: writeHead(status, reason, flat header list) keeps every header and the reason', async () => {
  const s = await serve((req, res) => {
    res.writeHead(503, 'Busy', ['set-cookie', 'a=1', 'set-cookie', 'b=2', 'cache-control', ISR]);
    res.end();
  });
  try {
    const r = await s.get('/');
    assert.equal(r.status, 503);
    assert.equal(r.statusText, 'Busy');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(r.headers.getSetCookie(), ['a=1', 'b=2']);
  } finally {
    await s.close();
  }
});
