#!/usr/bin/env node
/**
 * The origin zip's start proof (release E 9.2.9 B2, TPL-ZIP-LINKS), run by scripts/pack-origin.sh before any upload.
 * Phase 0 part A4 shipped a zip that dropped Turbopack's linked externals and answered 500 on every request; this
 * proves the zip itself starts and serves.
 *
 * It unzips the package (modes kept), makes the tree read-only (Lambda's /var/task is), and starts it with its own
 * handler (`./run.sh`) in the shared mode, with a local stand-in for Secrets Manager (the AWS SDK's
 * AWS_ENDPOINT_URL_SECRETS_MANAGER) holding two made-up values, so no AWS account is read and no credential exists.
 * PASS needs all four: a build file under `/_next/static` answers 200 with the made-up edge secret (the gate ran and
 * the server served); `/` without the secret answers 403 `no-store` (the gate refuses); no line says the server
 * failed to prepare, could not find a module or refused its start; and the timing lines meet S25 with the start
 * inside INIT_BOUND_MS (site-server capacity T5, below). It prints the start's `initMs` and the first request's
 * `wallMs`, the numbers walk row B-1 records before and after.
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

/**
 * The timing lines (site-server capacity T5, plan S25; walk row B-1). The server writes one `server.start` line and a
 * `server.request` line for each of its first requests (src/lib/serverTiming.ts). The proof needs exactly one start
 * line, at least one request line, every line holding S25's fields and no other, and the start's `initMs` within
 * INIT_BOUND_MS, so a package whose start grew past the bound stops here rather than on a customer's first request.
 * Plain JavaScript on purpose (this runs as `node` on the release runner, with no TypeScript step); the field lists
 * and the bound are SERVER_INIT_BOUND_MS, START_PHASES and REQUEST_PHASES there, and the parity is tested
 * (scripts/originStartProof.test.mjs).
 */
export const INIT_BOUND_MS = 5_000;
export const TIMING_FIELDS = {
  'server.start': { keys: ['event', 'initMs', 'phases'], phases: ['beforeRegisterMs', 'secretsMs', 'sentryMs'] },
  'server.request': { keys: ['event', 'ordinal', 'ageMs', 'wallMs', 'phases'], phases: ['headMs', 'bodyMs'] },
};
/** How long the proof waits, after its last request, for the timing lines to be written. */
const TIMING_WAIT_MS = 3_000;

const isTimingText = (line) => /"event"\s*:\s*"server\.(start|request)"/.test(line);

/** What is wrong with one timing line against S25; empty when it is right. */
function timingLineFaults(line) {
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return ['not one JSON line'];
  }
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return ['not an object'];
  const shape = TIMING_FIELDS[obj.event];
  if (!shape) return [`unknown event ${String(obj.event)}`];
  const faults = [];
  for (const key of Object.keys(obj)) if (!shape.keys.includes(key)) faults.push(`field ${key} is not in S25`);
  for (const key of shape.keys) {
    if (!(key in obj)) faults.push(`field ${key} is missing`);
    else if (key !== 'event' && key !== 'phases' && (typeof obj[key] !== 'number' || !Number.isFinite(obj[key]))) faults.push(`field ${key} is not a number`);
  }
  const phases = obj.phases;
  if (typeof phases !== 'object' || phases === null || Array.isArray(phases)) faults.push('phases is not an object');
  else {
    for (const [name, value] of Object.entries(phases)) {
      if (!shape.phases.includes(name)) faults.push(`phase ${name} is not in S25`);
      if (typeof value !== 'number' || !Number.isFinite(value)) faults.push(`phase ${name} is not a number`);
    }
  }
  return faults;
}

/**
 * The verdict on a server's output: `problems` is empty when the timing lines meet S25 and the bound. `initMs` and
 * `firstRequestWallMs` are what the walker records before and after (B-1, T4), null when the line is absent.
 */
export function timingVerdict(log, { initBoundMs = INIT_BOUND_MS } = {}) {
  const lines = String(log)
    .split('\n')
    .map((l) => l.trim())
    .filter(isTimingText);
  const problems = [];
  const starts = [];
  const requests = [];
  for (const line of lines) {
    const faults = timingLineFaults(line);
    if (faults.length) {
      problems.push(`a timing line is not S25: ${faults.join(', ')}`);
      continue;
    }
    const obj = JSON.parse(line);
    (obj.event === 'server.start' ? starts : requests).push(obj);
  }
  if (starts.length !== 1) problems.push(`${starts.length} server.start lines, not 1`);
  if (requests.length === 0) problems.push('no server.request line');
  const initMs = starts.length ? starts[0].initMs : null;
  if (initMs !== null && initMs > initBoundMs) problems.push(`init ${initMs} ms is over the ${initBoundMs} ms bound`);
  const first = requests.find((r) => r.ordinal === 1);
  return { problems, initMs, firstRequestWallMs: first ? first.wallMs : null };
}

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
export async function proveStarts(dir, { timeoutMs = 90_000, initBoundMs = INIT_BOUND_MS } = {}) {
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
    // A request's line is written when its response closes, which can follow the answer by a moment.
    let timing = timingVerdict(log, { initBoundMs });
    const timingDeadline = Date.now() + TIMING_WAIT_MS;
    while (served && timing.problems.length && Date.now() < timingDeadline && child.exitCode === null) {
      await sleep(100);
      timing = timingVerdict(log, { initBoundMs });
    }
    const failed = log.split('\n').find((l) => FAILURE_LINE.test(l));
    lines.push(`static ${staticPath}: ${served ? served.status : 'no answer'}`);
    lines.push(`/ without the edge secret: ${refused ? `${refused.status} ${refused.cacheControl}` : 'no answer'}`);
    lines.push(`server.start initMs ${timing.initMs ?? 'none'} (bound ${initBoundMs}); first request wallMs ${timing.firstRequestWallMs ?? 'none'}`);
    if (failed) lines.push(`STOP: ${failed.slice(0, 200)}`);
    for (const problem of timing.problems) lines.push(`STOP: timing: ${problem}`);
    const pass =
      !failed && !timing.problems.length && served?.status === 200 && refused?.status === 403 && refused?.cacheControl === 'no-store';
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
