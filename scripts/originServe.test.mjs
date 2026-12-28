// The origin handler wrapper (scripts/origin-serve.cjs), release E 9.2.9 B2: TPL-ERR-NOSTORE and F453-TPL-2.
// The rules are checked as a pure function, then through a real node:http server with the wrapper installed on the
// real ServerResponse prototype, so the implicit head (a first write) and the explicit one are both covered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { cacheControlFor, hasDotSegment, install, refuseDotSegments, showFailedLists, LIST_FAILED, RENDER_AGAIN_KEY, STALE_IF_ERROR } = require('./origin-serve.cjs');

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

/* ── TPL-ISR-LIST-500: a stored page whose list failed is sent with its notice, not as a bare 500 ───────────── */

const NOTICE_PAGE = '<main><div role="status" data-list-load-failed="">Part of this page could not load.</div></main>';
const BARE = 'Internal Server Error';
const EDGE = 'made-up-edge-value';

/**
 * A server that answers as Next does: a stored page whose list failed counts the failure and ends with the bare 500, and
 * the page's per-request twin (the address with the key) answers 200 with the notice. `twin` replaces the second answer.
 */
async function failingListServer(t, { marks = true, twin, end } = {}) {
  install();
  const target = {};
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    // As the middleware does: a page is served only with the edge's header, which it then takes off the request, and it adds its own.
    const fromEdge = req.headers['x-vivreal-edge'] === EDGE && !req.headers['x-made-inside'];
    delete req.headers['x-vivreal-edge'];
    req.headers['x-made-inside'] = '1';
    if (!fromEdge) {
      res.statusCode = 403;
      return res.end();
    }
    if (req.url.includes(`${RENDER_AGAIN_KEY}=`)) {
      if (twin) return twin(req, res);
      res.writeHead(200, { 'content-type': HTML, 'cache-control': DYNAMIC, 'content-security-policy': "frame-ancestors 'self'" });
      return res.end(NOTICE_PAGE);
    }
    if (marks) target[LIST_FAILED] = (target[LIST_FAILED] ?? 0) + 1;
    res.setHeader('x-half-made', '1');
    if (end) return end(res);
    res.statusCode = 500;
    return res.end(BARE);
  });
  // On this server alone: the prototype's own `emit` stays as it is for every other test here.
  const own = Object.create(http.Server.prototype);
  showFailedLists(own, target);
  server.emit = own.emit;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // Closed whatever the assertions say, or a red run would never end.
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const { port } = server.address();
  return {
    seen,
    get: async (path, init = {}) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { ...init, headers: { 'x-vivreal-edge': EDGE, ...init.headers } });
      return { status: res.status, statusText: res.statusText, headers: res.headers, body: await res.text() };
    },
    /** A GET that carries a body, which `fetch` will not send. */
    getWithBody: (path, headers) => new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', agent: false, headers: { 'x-vivreal-edge': EDGE, ...headers } }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
      });
      req.on('error', reject);
      req.end('hello');
    }),
  };
}

test('TPL-ISR-LIST-500 ALLOW: the page with its notice is sent once, as an uncached 503, with its own headers', async (t) => {
  for (const end of [undefined, (res) => { res.writeHead(500, { 'x-half-made': '2' }); res.end(BARE); }, (res) => { res.statusCode = 500; res.flushHeaders(); res.write(BARE); res.end(); }]) {
    const s = await failingListServer(t, { end });
    const page = await s.get('/_h/rig.example.com/shop?utm_source=x');
    assert.equal(page.status, 503);
    assert.equal(page.body, NOTICE_PAGE);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.equal(page.headers.get('content-type'), HTML);
    assert.equal(page.headers.get('content-security-policy'), "frame-ancestors 'self'");
    assert.equal(page.headers.get('x-half-made'), null, 'nothing of the failed answer is left on it');
    assert.deepEqual(s.seen, ['/_h/rig.example.com/shop?utm_source=x', `/_h/rig.example.com/shop?utm_source=x&${RENDER_AGAIN_KEY}=1`]);
  }
});

test('TPL-ISR-LIST-500 ALLOW: when the list loads the second time, that page is sent whole, as the uncached 200 it is', async (t) => {
  const whole = `<main>Every item of the list${'<p>item</p>'.repeat(80_000)}</main>`;
  const twin = (req, res) => { res.writeHead(200, { 'content-type': HTML, 'cache-control': DYNAMIC, 'set-cookie': ['a=1', 'b=2'] }); res.end(whole); };
  const end = (res) => { res.statusMessage = 'Half made'; res.setHeader('set-cookie', 'half=1'); res.writeHead(500, { 'cache-control': ISR }); res.end(BARE); };
  const s = await failingListServer(t, { twin, end });
  const page = await s.get('/_h/rig.example.com/shop');
  assert.deepEqual([page.status, page.statusText, page.body.length], [200, 'OK', whole.length]);
  assert.equal(page.body, whole);
  assert.equal(page.headers.get('cache-control'), DYNAMIC);
  assert.equal(page.headers.get('content-type'), HTML);
  assert.deepEqual(page.headers.getSetCookie(), ['a=1', 'b=2'], 'its own headers');
  assert.equal(page.headers.get('x-half-made'), null, 'and none of the failed answer');
  assert.equal(s.seen.length, 2);
});

test('TPL-ISR-LIST-500 REFUSE: an answer ended twice while it is held is asked for once more, never twice', async (t) => {
  const s = await failingListServer(t, { end: (res) => { res.statusCode = 500; res.end(BARE); res.end(); } });
  const page = await s.get('/_h/rig.example.com/shop');
  assert.deepEqual([page.status, page.body], [503, NOTICE_PAGE]);
  assert.equal(s.seen.length, 2);
});

test('TPL-ISR-LIST-500 REFUSE: a request that carries a body is never asked for again', async (t) => {
  for (const headers of [{ 'content-length': '5' }, { 'transfer-encoding': 'chunked' }]) {
    const s = await failingListServer(t);
    assert.deepEqual(await s.getWithBody('/_h/rig.example.com/shop', headers), { status: 500, body: BARE }, JSON.stringify(headers));
    assert.equal(s.seen.length, 1);
  }
});

test('TPL-ISR-LIST-500 REFUSE: any other 500 is the bare one, asked for once', async (t) => {
  const cases = [
    ['no list failed', { marks: false }, '/_h/rig.example.com/shop', undefined],
    ['a client-side navigation', {}, '/_h/rig.example.com/shop?_rsc=1', { headers: { rsc: '1' } }],
    ['a form post', {}, '/_h/rig.example.com/shop', { method: 'POST' }],
    ['not a site page', {}, '/robots.txt', undefined],
  ];
  for (const [name, options, path, init] of cases) {
    const s = await failingListServer(t, options);
    const page = await s.get(path, init);
    assert.deepEqual([page.status, page.body, page.headers.get('x-half-made'), page.headers.get('cache-control')], [500, BARE, '1', 'no-store'], name);
    assert.equal(s.seen.length, 1, name);
  }
});

test('TPL-ISR-LIST-500 REFUSE: a second try that is not a whole page leaves the bare 500, and is never tried again', async (t) => {
  const twins = {
    'an answer that is not a page': (req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); },
    'a page cut off half way': (req, res) => { res.writeHead(200, { 'content-type': HTML }); res.write(NOTICE_PAGE, () => req.socket.destroy()); },
    'another failure': (req, res) => { res.statusCode = 500; res.end(BARE); },
    'an error page': (req, res) => { res.writeHead(500, { 'content-type': HTML }); res.end('<main>Something went wrong</main>'); },
    'a dropped connection': (req) => req.socket.destroy(),
  };
  for (const [name, twin] of Object.entries(twins)) {
    const s = await failingListServer(t, { twin });
    const page = await s.get('/_h/rig.example.com/shop');
    assert.deepEqual([page.status, page.body, page.headers.get('x-half-made')], [500, BARE, '1'], name);
    assert.equal(s.seen.length, 2, name);
  }
});

test('TPL-ISR-LIST-500 REFUSE: an answer that is not a 500 leaves as it is, though a list failed while it was made', async (t) => {
  const s = await failingListServer(t, { end: (res) => { res.writeHead(200, { 'content-type': HTML, 'cache-control': ISR }); res.end('kept'); } });
  const page = await s.get('/_h/rig.example.com/shop');
  assert.deepEqual([page.status, page.body, page.headers.get('cache-control')], [200, 'kept', `${ISR}, stale-if-error=86400`]);
  assert.equal(s.seen.length, 1);
});

test('TPL-ISR-LIST-500: the app and the wrapper agree on the count, the key and the notice', async () => {
  const src = (rel) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');
  const { countFailedList } = await import('../src/lib/listFailed.ts');
  const target = {};
  countFailedList(target);
  countFailedList(target);
  assert.equal(target[LIST_FAILED], 2);
  assert.match(src('lib/hosting/gate.ts'), new RegExp(`RENDER_AGAIN_KEY = '${RENDER_AGAIN_KEY}'`));
  const notice = src('components/ListLoadFailedNotice.tsx');
  assert.match(notice, /countFailedList\(\);\s*await bailOutOfCachingDegradedRender\(\);/);
  assert.match(notice, /data-list-load-failed=""/);
  assert.match(readFileSync(new URL('./origin-serve.cjs', import.meta.url), 'utf8'), /install\(\);\s*showFailedLists\(\);\s*stampRequests\(\);/);
});

/* ── ENCODED-DOTS-OTHER-SITE: `/%2e%2e/<another host>/` climbs out of the host's folder when it is read as an address ─ */

/**
 * A server that reads its request's address as Next does, behind the wrapper; `send` puts a path on the socket byte for byte,
 * and `context`, when it is given, as the header the Lambda Web Adapter writes on every request it hands on.
 */
async function addressServer(t) {
  const reached = [];
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://h');
    reached.push(pathname);
    res.end(`host ${pathname.split('/')[2]}`);
  });
  const own = Object.create(http.Server.prototype);
  refuseDotSegments?.(own); // absent before this row: the red run reads the old script's answer
  server.emit = own.emit;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const send = (path, context) => new Promise((resolve, reject) => {
    const written = context === undefined ? '' : `x-amzn-request-context: ${context}\r\n`;
    const socket = net.connect(server.address().port, '127.0.0.1', () => socket.write(`GET ${path} HTTP/1.1\r\nHost: h\r\n${written}Connection: close\r\n\r\n`));
    let out = '';
    socket.on('data', (chunk) => { out += chunk; });
    socket.on('close', () => resolve(out));
    socket.on('error', reject);
  });
  return { reached, send };
}

const CLIMBS = [
  '/../', '/%2e%2e/', '/%2E%2e/', '/.%2e/', '/%2e./', '/%252e%252e/', '/%252E%25252e/', '/%25%32%65%25%32%65/', '/%%32e%%32e/',
  '/%2e%2e%2f', '/%2e%2e%2F', '/%252e%252e%252f', '/%2e%2e%5c', '/..%5C', '/..\\', '/x/%2e%2e/%2e%2e/', '/x%2f%2e%2e/%2e%2e/', '/%2e/%2e%2e/', '/.../',
  '/.%09./', '/%2e%0a%2e/', '/%0D%2e%2e/',
];

test("ENCODED-DOTS REFUSE: no spelling of a dots-only part of an address reaches another business's page", async (t) => {
  const { reached, send } = await addressServer(t);
  for (const climb of CLIMBS) {
    const answer = await send(`/_h/a.test${climb}b.example.test/about`);
    assert.match(answer, /^HTTP\/1\.1 404 Not Found\r\n/, climb);
    assert.doesNotMatch(answer, /host /, climb);
  }
  for (const end of ['/%2e%2e', '/%2e%2e?x=1', '/%2e%2e#x', '/about/%2e']) assert.match(await send(`/_h/a.test${end}`), /^HTTP\/1\.1 404 /, end);
  assert.deepEqual(reached, [], 'the app never saw one');
  assert.equal(hasDotSegment('http://h/_h/a.test/%2e%2e/b.example.test/'), true, 'the whole address on the request line');
});

test('ENCODED-DOTS ALLOW: a name that holds a dot, and anything after the question mark, reaches the app as it was sent', async (t) => {
  const { reached, send } = await addressServer(t);
  const fine = [
    '/', '/about', '/menu.html', '/a..b', '/..a', '/a..', '/a%2eb', '/%2ehidden', '/.well-known/mcp.json', '/caf%C3%A9', '/%E8%8F%9C%E5%8D%95', '/%c0', '/100%', '/a%2Fb',
    '/?next=%2F..%2Fx', '/about?next=/../b&x=%2e%2e', '/~q/shop?p=%2e%2e/', '', '#/../b.example.test/',
  ];
  for (const path of fine) assert.match(await send(`/_h/a.test${path}`), /^HTTP\/1\.1 200 OK\r\n[\s\S]*host a\.test/, path);
  assert.equal(reached.length, fine.length);
});

/** The adapter's header for an address as the visitor sent it. */
const asSent = (path) => JSON.stringify({ http: { method: 'GET', path } });

// The adapter works the dots out before it asks this server, so behind it only its header still holds them.
test('ENCODED-DOTS REFUSE: an address the adapter has worked out already is judged by what the visitor sent', async (t) => {
  const { reached, send } = await addressServer(t);
  const sent = [
    ...CLIMBS.map((climb) => `/_h/a.test${climb}b.example.test/about`),
    '/_h/a.test/x\\..\\..\\b.example.test/about', '/_next/image\\..\\..\\_h\\b.example.test\\about',
    '/_h/a.test/x?/../../b.example.test/about', '/_h/a.test/x#/../../b.example.test/about', // sent as %3F and %23: the header is decoded once
    ...['.\t.', '.\r.', '.\n.', '\t..', '..\t'].map((dots) => `/_h/a.test/${dots}/b.example.test/about`), // the adapter drops all three
  ];
  for (const path of sent) assert.match(await send('/_h/b.example.test/about', asSent(path)), /^HTTP\/1\.1 404 /, path);
  assert.deepEqual(reached, [], 'the app never saw one');
});

test('ENCODED-DOTS ALLOW: an ordinary address, and a server with no adapter in front, are served', async (t) => {
  const { reached, send } = await addressServer(t);
  const fine = ['/', '/about', '/menu.v2', '/a..b', '/..a', '/a..', '/.well-known/mcp.json', '/caf\u00e9', '/100%', '/what?', '/no#1', '/a.\t.b', '/a\tb', '/.\t.a'].map((path) => asSent(`/_h/a.test${path}`));
  const unread = [undefined, '', 'not json', '{"http":', 'null', '5', '[]', '{}', '{"http":null}', '{"http":{}}', '{"http":{"path":null}}', '{"http":{"path":["/../"]}}'];
  for (const context of [...fine, ...unread]) assert.match(await send('/_h/a.test/about', context), /^HTTP\/1\.1 200 OK\r\n[\s\S]*host a\.test/, String(context));
  assert.equal(reached.length, fine.length + unread.length);
});

test("ENCODED-DOTS: the refusal is the app's own answer for an address that is never a page, header for header", async (t) => {
  const { NEVER_A_PAGE_BODY, NEVER_A_PAGE_HEADERS, NEVER_A_PAGE_STATUS } = await import('../src/lib/neverAPagePath.ts');
  const [head, body] = (await (await addressServer(t)).send('/_h/a.test/%2e%2e/b.example.test/about')).split('\r\n\r\n');
  assert.match(head, new RegExp(`^HTTP/1\\.1 ${NEVER_A_PAGE_STATUS} `));
  for (const [name, value] of Object.entries(NEVER_A_PAGE_HEADERS)) assert.ok(head.toLowerCase().includes(`${name}: ${value}`.toLowerCase()), name);
  assert.ok(body.includes(NEVER_A_PAGE_BODY));
});

test('ENCODED-DOTS: a very long address is read once, and the bundle refuses before anything else sees the request', () => {
  const started = performance.now();
  for (const path of [`/%${'25'.repeat(5000)}2e`, `/${'%25'.repeat(5000)}2e`, `/${'%'.repeat(15000)}`, `/${'.'.repeat(15000)}a`, '/'.repeat(15000)]) hasDotSegment(path);
  assert.ok(performance.now() - started < 2000);
  assert.equal(hasDotSegment(`/%${'25'.repeat(5000)}2e`), true, 'encoded five thousand times over');
  const main = readFileSync(new URL('./origin-serve.cjs', import.meta.url), 'utf8').split('require.main === module')[1];
  assert.match(main, /stampRequests\(\);\s*refuseDotSegments\(\);/, 'put on last, so it runs first');
});
