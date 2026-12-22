// TPL-ZIP-LINKS (release E 9.2.9 B2): the origin zip carries every package Turbopack's standalone output reaches
// through a directory link, and the start proof catches a zip that does not. A fixture bundle shaped like that output
// (.next/node_modules/<pkg>-<hash> -> ../../node_modules/<pkg>, the linked package needing a dependency found only in
// the root node_modules) runs a tiny server through ./run.sh. Linux only (links and modes), as the release runner is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { proveStarts, PROOF_EDGE_SECRET } from './origin-start-proof.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ZIP_BUNDLE = path.join(HERE, 'zip-bundle.py');
const LINK = '.next/node_modules/rim-2ca7b9c2766f317e';

/**
 * The server the fixture runs: it loads the linked package at start, then answers as the gate does, and writes the
 * S25 timing lines the start proof reads (site-server capacity T5): a given `initMs` stands in for a slow start.
 */
const fixtureServer = (initMs) => `
const rim = require('./${LINK}');
const http = require('node:http');
const initMs = ${initMs === undefined ? "Math.round(performance.now())" : Number(initMs)};
console.log(JSON.stringify({ event: 'server.start', initMs, phases: {} }));
let ordinal = 0;
http.createServer((req, res) => {
  const n = ++ordinal;
  const arrived = performance.now();
  res.once('close', () => console.log(JSON.stringify({ event: 'server.request', ordinal: n, ageMs: Math.round(arrived), wallMs: Math.round(performance.now() - arrived), phases: {} })));
  if (req.url.startsWith('/_next/static/') && req.headers['x-vivreal-edge'] === ${JSON.stringify(PROOF_EDGE_SECRET)}) {
    res.end(rim);
    return;
  }
  res.writeHead(403, { 'cache-control': 'no-store' });
  res.end();
}).listen(Number(process.env.PORT), '127.0.0.1');
`;

function fixtureBundle(root, { initMs } = {}) {
  const w = (rel, body, mode) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
    if (mode) fs.chmodSync(path.join(root, rel), mode);
  };
  w('node_modules/dep/index.js', 'module.exports = "dep-ok";\n');
  w('node_modules/dep/package.json', '{"name":"dep","main":"index.js"}\n');
  w('node_modules/rim/index.js', 'module.exports = "rim:" + require("dep");\n');
  w('node_modules/rim/package.json', '{"name":"rim","main":"index.js"}\n');
  w('.next/static/chunks/main.js', '/* build file */\n');
  w('server.js', fixtureServer(initMs));
  w('run.sh', '#!/bin/sh\nexec node server.js\n', 0o755);
  fs.mkdirSync(path.join(root, '.next/node_modules'), { recursive: true });
  fs.symlinkSync('../../node_modules/rim', path.join(root, LINK));
}

function unzip(zip, dir) {
  const script = 'import os,sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nfor i in z.infolist():\n    p=z.extract(i,sys.argv[2]); m=(i.external_attr>>16)&0o777\n    if m and not i.is_dir(): os.chmod(p,m)\n';
  const r = spawnSync('python3', ['-c', script, zip, dir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

/** The packing phase 0 part A4 shipped: files only, links not followed, so a directory link is dropped. */
function oldPacking(src, zip) {
  const script = 'import os,sys,zipfile\nsrc,dst=sys.argv[1],sys.argv[2]\nwith zipfile.ZipFile(dst,"w",zipfile.ZIP_DEFLATED) as z:\n    for root,dirs,files in os.walk(src):\n        for f in files:\n            p=os.path.join(root,f); a=os.path.relpath(p,src)\n            i=zipfile.ZipInfo.from_file(p,a); z.writestr(i,open(p,"rb").read())\n';
  const r = spawnSync('python3', ['-c', script, src, zip], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'origin-zip-'));

test('TPL-ZIP-LINKS ALLOW: the zip stores the linked package as real files, and the start proof passes on it', async () => {
  const t = tmp();
  try {
    fixtureBundle(path.join(t, 'b'));
    const zipped = spawnSync('python3', [ZIP_BUNDLE, path.join(t, 'b'), path.join(t, 'b.zip')], { encoding: 'utf8' });
    assert.equal(zipped.status, 0, zipped.stdout);
    assert.match(zipped.stdout, /links dereferenced: 1 \(1 to directories/);
    unzip(path.join(t, 'b.zip'), path.join(t, 'u'));
    assert.ok(!fs.lstatSync(path.join(t, 'u', LINK)).isSymbolicLink());
    assert.ok(fs.existsSync(path.join(t, 'u', LINK, 'index.js')));
    assert.equal(fs.statSync(path.join(t, 'u', 'run.sh')).mode & 0o777, 0o755);
    const proof = await proveStarts(path.join(t, 'u'), { timeoutMs: 20_000 });
    assert.ok(proof.pass, proof.lines.join(' | '));
    assert.ok(proof.lines.some((l) => /^server\.start initMs \d+ \(bound 5000\); first request wallMs \d+$/.test(l)), proof.lines.join(' | '));
  } finally {
    fs.rmSync(t, { recursive: true, force: true });
  }
});

// Skipped off Linux: the fixture's directory link and file modes need it (the release runner is Linux arm64), and the
// verdict's own ALLOW and REFUSE cases run everywhere (scripts/originStartProof.test.mjs).
test('T5 REFUSE (walk row B-1): a start over the init bound fails the start proof on the zip, naming the init', { skip: process.platform !== 'linux' && 'Linux only: links and modes' }, async () => {
  const t = tmp();
  try {
    fixtureBundle(path.join(t, 'b'), { initMs: 5_001 });
    const zipped = spawnSync('python3', [ZIP_BUNDLE, path.join(t, 'b'), path.join(t, 'b.zip')], { encoding: 'utf8' });
    assert.equal(zipped.status, 0, zipped.stdout);
    unzip(path.join(t, 'b.zip'), path.join(t, 'u'));
    const proof = await proveStarts(path.join(t, 'u'), { timeoutMs: 20_000 });
    assert.equal(proof.pass, false);
    assert.ok(proof.lines.includes('STOP: timing: init 5001 ms is over the 5000 ms bound'), proof.lines.join(' | '));
  } finally {
    fs.rmSync(t, { recursive: true, force: true });
  }
});

test('TPL-ZIP-LINKS REFUSE: the old packing (links dropped) fails the start proof with Cannot find module', async () => {
  const t = tmp();
  try {
    fixtureBundle(path.join(t, 'b'));
    oldPacking(path.join(t, 'b'), path.join(t, 'old.zip'));
    unzip(path.join(t, 'old.zip'), path.join(t, 'u'));
    const proof = await proveStarts(path.join(t, 'u'), { timeoutMs: 8_000 });
    assert.equal(proof.pass, false);
    assert.ok(proof.lines.some((l) => /STOP: .*Cannot find module/.test(l)), proof.lines.join(' | '));
  } finally {
    fs.rmSync(t, { recursive: true, force: true });
  }
});

test('TPL-ZIP-LINKS REFUSE: a dangling link is refused by name and no zip is left', () => {
  const t = tmp();
  try {
    fixtureBundle(path.join(t, 'b'));
    fs.symlinkSync('../../node_modules/gone', path.join(t, 'b', '.next/node_modules/gone-ac114f323ad7e863'));
    const r = spawnSync('python3', [ZIP_BUNDLE, path.join(t, 'b'), path.join(t, 'b.zip')], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /STOP: dangling link \.next\/node_modules\/gone-ac114f323ad7e863/);
    assert.ok(!fs.existsSync(path.join(t, 'b.zip')));
  } finally {
    fs.rmSync(t, { recursive: true, force: true });
  }
});

test('the pack script runs the start proof before it writes the package out', () => {
  const pack = fs.readFileSync(path.join(HERE, 'pack-origin.sh'), 'utf8');
  const proofAt = pack.indexOf('node "$ROOT/scripts/origin-start-proof.mjs" "$Z"');
  const copyAt = pack.indexOf('cp "$Z" "$OUT/origin-$SHA.zip"');
  assert.ok(proofAt > 0 && copyAt > proofAt);
  assert.match(pack, /python3 "\$ROOT\/scripts\/zip-bundle\.py" "\$B" "\$Z"/);
  assert.match(pack, /cp "\$ROOT\/scripts\/origin-serve\.cjs" "\$B\/serve\.cjs"/);
  assert.match(pack, /exec node serve\.cjs/);
});
