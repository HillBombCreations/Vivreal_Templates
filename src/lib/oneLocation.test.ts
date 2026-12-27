import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sendOneLocation } from './oneLocation.ts';

/** OLD-ITEM-LINKS-DOUBLED: read on the bytes a real node:http server sends, never on a header getter. */

const TARGET = '/shows/a-night-of-stories-dddddd';

/** The raw header lines of one answer, in order, written by `handler` on a response class of its own. */
async function linesOf(handler: http.RequestListener, install: boolean): Promise<string[]> {
  class OwnResponse extends http.ServerResponse {}
  if (install) sendOneLocation(OwnResponse.prototype);
  const server = http.createServer({ ServerResponse: OwnResponse }, handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as { port: number };
    const raw = await new Promise<string[]>((resolve, reject) => {
      http.get({ port, host: '127.0.0.1', path: '/', agent: false }, (res) => {
        res.resume();
        resolve(res.rawHeaders);
      }).on('error', reject);
    });
    const lines: string[] = [];
    for (let i = 0; i < raw.length; i += 2) lines.push(`${raw[i].toLowerCase()}: ${raw[i + 1]}`);
    return lines;
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const only = (lines: string[], name: string) => lines.filter((line) => line.startsWith(`${name}: `));

/** What Next does for a page's redirect on the request that renders it: set, then replay the recorded headers. */
const renderedRedirect: http.RequestListener = (_req, res) => {
  res.statusCode = 308;
  res.setHeader('location', TARGET);
  res.appendHeader('location', TARGET);
  res.end();
};

test('the fault: without the rule, a rendered redirect carries two Location lines', async () => {
  assert.deepEqual(only(await linesOf(renderedRedirect, false), 'location'), [`location: ${TARGET}`, `location: ${TARGET}`]);
});

test('ALLOW: a rendered redirect, a stored one and a middleware one each carry one Location', async () => {
  const stored: http.RequestListener = (_req, res) => {
    res.statusCode = 308;
    res.appendHeader('location', TARGET);
    res.end();
  };
  const middleware: http.RequestListener = (_req, res) => {
    res.writeHead(301, { Location: TARGET });
    res.end();
  };
  const listed: http.RequestListener = (_req, res) => {
    res.statusCode = 308;
    res.setHeader('Location', TARGET);
    res.appendHeader('Location', [TARGET, TARGET]);
    res.end();
  };
  for (const [name, handler] of Object.entries({ renderedRedirect, stored, middleware, listed })) {
    assert.deepEqual(only(await linesOf(handler, true), 'location'), [`location: ${TARGET}`], name);
  }
});

test('REFUSE: a header that may repeat keeps every value, and an answer with no redirect gains no Location', async () => {
  const lines = await linesOf((_req, res) => {
    res.setHeader('set-cookie', 'a=1');
    res.appendHeader('set-cookie', 'b=2');
    res.appendHeader('set-cookie', ['c=3', 'd=4']);
    res.appendHeader('link', '</a>; rel=preload');
    res.appendHeader('link', '</b>; rel=preload');
    res.end('ok');
  }, true);
  assert.deepEqual(only(lines, 'set-cookie'), ['a=1', 'b=2', 'c=3', 'd=4'].map((v) => `set-cookie: ${v}`));
  assert.equal(only(lines, 'link').length, 2);
  assert.deepEqual(only(lines, 'location'), []);
});

test('installed once, whichever start calls it again', () => {
  class OwnResponse extends http.ServerResponse {}
  sendOneLocation(OwnResponse.prototype);
  const first = OwnResponse.prototype.appendHeader;
  sendOneLocation(OwnResponse.prototype);
  assert.equal(OwnResponse.prototype.appendHeader, first);
});

test('every Node server start installs it on the real response, in both site modes, before anything is read', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(path.join(here, '..', 'instrumentation.ts'), 'utf8');
  const node = source.slice(source.indexOf('process.env.NEXT_RUNTIME === "nodejs"'), source.indexOf('process.env.NEXT_RUNTIME === "edge"'));
  const call = node.indexOf('sendOneLocation(ServerResponse.prototype)');
  assert.ok(call > 0, 'register() installs it for the nodejs runtime');
  assert.ok(call < node.indexOf('if (sharedServer)'), 'outside the shared-server arm, so the front doors get it too');
});
