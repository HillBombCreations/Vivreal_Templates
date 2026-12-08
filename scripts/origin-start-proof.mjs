#!/usr/bin/env node
/**
 * The origin zip's start proof (release E 9.2.9 B2, TPL-ZIP-LINKS), run by scripts/pack-origin.sh before any upload.
 * Phase 0 part A4 shipped a zip that dropped Turbopack's linked externals and answered 500 on every request; this
 * proves the zip itself starts and serves.
 *
 * It unzips the package (modes kept), makes the tree read-only (Lambda's /var/task is), and starts it with its own
 * handler (`./run.sh`) in the shared mode, with a local stand-in for Secrets Manager (the AWS SDK's
 * AWS_ENDPOINT_URL_SECRETS_MANAGER) holding two made-up values, so no AWS account is read and no credential exists.
 * PASS needs all three: a build file under `/_next/static` answers 200 with the made-up edge secret (the gate ran and
 * the server served); `/` without the secret answers 403 `no-store` (the gate refuses); and no line says the server
 * failed to prepare, could not find a module or refused its start.
 *
 * Usage: node scripts/origin-start-proof.mjs <zip>   (Linux; needs python3 to unzip). Exit 0 PASS, 1 STOP, 2 refused.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Made-up values, not credentials: they exist only inside this proof's own process tree. */
export const PROOF_EDGE_SECRET = 'start-proof-edge-value-made-up';
const PROOF_FLEET_KEY = 'start-proof-fleet-key-made-up';
const FAILURE_LINE = /Failed to prepare server|Cannot find module|start refused/;

/** A local Secrets Manager answering GetSecretValue for the proof's two names. */
function secretsStandIn() {
  const values = { 'proof/edge': PROOF_EDGE_SECRET, 'proof/fleet': PROOF_FLEET_KEY };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const id = (() => {
        try {
          return JSON.parse(body).SecretId;
        } catch {
          return undefined;
        }
      })();
      const value = values[id];
      res.setHeader('content-type', 'application/x-amz-json-1.1');
      if (!value) {
        res.statusCode = 400;
        res.end(JSON.stringify({ __type: 'ResourceNotFoundException', message: 'not in the proof' }));
        return;
      }
      res.end(JSON.stringify({ Name: id, SecretString: value }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function unzip(zip, dir) {
  const script = [
    'import os, sys, zipfile',
    'z = zipfile.ZipFile(sys.argv[1])',
    'for i in z.infolist():',
    '    p = z.extract(i, sys.argv[2])',
    '    m = (i.external_attr >> 16) & 0o777',
    '    if m and not i.is_dir(): os.chmod(p, m)',
  ].join('\n');
  const r = spawnSync('python3', ['-c', script, zip, dir], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`unzip failed: ${(r.stderr || '').trim().split('\n').pop()}`);
}

function firstStaticFile(dir) {
  const root = path.join(dir, '.next', 'static');
  const stack = [root];
  while (stack.length) {
    const d = stack.pop();
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) return `/_next/static/${path.relative(root, full).split(path.sep).join('/')}`;
    }
  }
  return null;
}

async function freePort() {
  const s = http.createServer();
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  const { port } = s.address();
  await new Promise((resolve) => s.close(resolve));
  return port;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs the proof on an unzipped tree; returns { pass, lines }. */
export async function proveStarts(dir, { timeoutMs = 90_000 } = {}) {
  const lines = [];
  const staticPath = firstStaticFile(dir);
  if (!staticPath) return { pass: false, lines: ['STOP: the package holds no file under .next/static'] };
  spawnSync('chmod', ['-R', 'a-w', dir]);
  const secrets = await secretsStandIn();
  const port = await freePort();
  const env = {
    PATH: process.env.PATH,
    HOME: os.tmpdir(),
    PORT: String(port),
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    AWS_REGION: 'us-east-1',
    AWS_ACCESS_KEY_ID: 'start-proof',
    AWS_SECRET_ACCESS_KEY: 'start-proof',
    AWS_ENDPOINT_URL_SECRETS_MANAGER: `http://127.0.0.1:${secrets.address().port}`,
    VIVREAL_EDGE_SECRET_ID: 'proof/edge',
    VIVREAL_FLEET_CREDENTIAL_SECRET_ID: 'proof/fleet',
  };
  const child = spawn('./run.sh', [], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let log = '';
  child.stdout.on('data', (d) => {
    log += d;
  });
  child.stderr.on('data', (d) => {
    log += d;
  });
  const get = (p, headers = {}) =>
    fetch(`http://127.0.0.1:${port}${p}`, { headers, redirect: 'manual' }).then(
      (r) => ({ status: r.status, cacheControl: r.headers.get('cache-control') }),
      () => null,
    );
  try {
    let served = null;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && child.exitCode === null) {
      served = await get(staticPath, { 'x-vivreal-edge': PROOF_EDGE_SECRET });
      if (served) break;
      await sleep(1000);
    }
    const refused = served ? await get('/') : null;
    const failed = log.split('\n').find((l) => FAILURE_LINE.test(l));
    lines.push(`static ${staticPath}: ${served ? served.status : 'no answer'}`);
    lines.push(`/ without the edge secret: ${refused ? `${refused.status} ${refused.cacheControl}` : 'no answer'}`);
    if (failed) lines.push(`STOP: ${failed.slice(0, 200)}`);
    const pass = !failed && served?.status === 200 && refused?.status === 403 && refused?.cacheControl === 'no-store';
    return { pass, lines };
  } finally {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // already gone
    }
    await new Promise((resolve) => secrets.close(resolve));
    spawnSync('chmod', ['-R', 'u+w', dir]);
  }
}

async function main(argv) {
  const zip = argv[0];
  if (!zip || !fs.existsSync(zip)) {
    console.log('REFUSED: usage: node scripts/origin-start-proof.mjs <zip>');
    return 2;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'origin-start-proof-'));
  try {
    unzip(zip, dir);
    const { pass, lines } = await proveStarts(dir);
    for (const line of lines) console.log(line);
    console.log(pass ? 'START PROOF PASS: the zipped server starts read-only and serves' : 'STOP: the zipped server did not start and serve');
    return pass ? 0 : 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
