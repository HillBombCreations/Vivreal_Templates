// Release E, TPL-FORCED-500 (hq #177 review pass 1 B4): the walk's one armed 500 from the shared server.
// The REAL takeForced500 on a real file in a fresh temporary folder, plus a recording file system for
// the paths that must touch nothing. `src/forced500Middleware.test.ts` drives it through the middleware.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { FORCE_500_FILE_ENV, __resetForced500ForTests, takeForced500, type Forced500Fs } from './forced500.ts';

let dir = '';
let armed = '';

beforeEach(() => {
  delete process.env.VIVREAL_SITE_MODE; // shared, the mode the shared server runs
  __resetForced500ForTests();
  dir = mkdtempSync(path.join(tmpdir(), 'forced500-'));
  armed = path.join(dir, 'force-500');
});

afterEach(() => {
  delete process.env.VIVREAL_SITE_MODE;
  rmSync(dir, { recursive: true, force: true });
});

const arm = () => writeFileSync(armed, '');

/** A file system that records every member read, so "reads nothing" means no member was even looked up. */
function recordingFs(): { fsImpl: Forced500Fs; touched: string[] } {
  const touched: string[] = [];
  const fsImpl = new Proxy({} as Forced500Fs, {
    get(_target, name) {
      touched.push(String(name));
      return () => {
        throw new Error(`unexpected fs.${String(name)}`);
      };
    },
  });
  return { fsImpl, touched };
}

test('ALLOW: an armed file in shared mode is taken once: true, the file is gone, and the next take is false', () => {
  arm();
  const env = { [FORCE_500_FILE_ENV]: armed };
  assert.equal(takeForced500(env), true);
  assert.equal(existsSync(armed), false, 'the take removes the file');
  assert.equal(takeForced500(env), false, 'one armed file, one 500');
});

test('ALLOW: re-armed after a take, the next request takes it again', () => {
  const env = { [FORCE_500_FILE_ENV]: armed };
  arm();
  assert.equal(takeForced500(env), true);
  arm();
  assert.equal(takeForced500(env), true);
});

test('REFUSE: the variable unset (production) reads no file at all', () => {
  const { fsImpl, touched } = recordingFs();
  assert.equal(takeForced500({}, fsImpl), false);
  assert.deepEqual(touched, [], 'no file system member is looked up');
});

test('REFUSE: the variable set but empty reads no file at all', () => {
  const { fsImpl, touched } = recordingFs();
  assert.equal(takeForced500({ [FORCE_500_FILE_ENV]: '' }, fsImpl), false);
  assert.deepEqual(touched, []);
});

test('REFUSE: fixed mode (a front-door build) ignores an armed file and reads nothing', () => {
  arm();
  process.env.VIVREAL_SITE_MODE = 'fixed';
  const { fsImpl, touched } = recordingFs();
  assert.equal(takeForced500({ [FORCE_500_FILE_ENV]: armed }, fsImpl), false);
  assert.deepEqual(touched, []);
  assert.equal(takeForced500({ [FORCE_500_FILE_ENV]: armed }), false, 'the real file system too');
  assert.equal(existsSync(armed), true, 'the armed file is left for the shared server');
});

test('REFUSE: no armed file (ENOENT) is the ordinary answer, with nothing logged', () => {
  const logged: string[] = [];
  assert.equal(takeForced500({ [FORCE_500_FILE_ENV]: armed }, undefined, (line) => logged.push(line)), false);
  assert.deepEqual(logged, []);
});

test('REFUSE: two takes racing for one armed file give exactly one true', async () => {
  arm();
  const env = { [FORCE_500_FILE_ENV]: armed };
  const takes = await Promise.all([0, 1, 2, 3].map(() => Promise.resolve().then(() => takeForced500(env))));
  assert.equal(takes.filter(Boolean).length, 1, JSON.stringify(takes));
});

test('REFUSE: four threads released at once onto one armed file give exactly one true (the unlink is the one-shot)', async () => {
  arm();
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const moduleUrl = new URL('./forced500.ts', import.meta.url).href;
  let ready = 0;
  const source = `
    const { parentPort, workerData } = require('node:worker_threads');
    import(workerData.moduleUrl).then(({ takeForced500 }) => {
      parentPort.postMessage('ready');
      Atomics.wait(workerData.gate, 0, 0);
      parentPort.postMessage(takeForced500({ VIVREAL_TEST_FORCE_500_FILE: workerData.file }));
    });
  `;
  const results = await Promise.all(
    [0, 1, 2, 3].map(
      () =>
        new Promise<boolean>((resolve, reject) => {
          const worker = new Worker(source, { eval: true, workerData: { moduleUrl, gate, file: armed } });
          worker.on('message', (message) => {
            if (message === 'ready') {
              ready += 1;
              if (ready === 4) {
                Atomics.store(gate, 0, 1);
                Atomics.notify(gate, 0);
              }
              return;
            }
            resolve(message === true);
            void worker.terminate();
          });
          worker.on('error', reject);
        }),
    ),
  );
  assert.equal(results.filter(Boolean).length, 1, JSON.stringify(results));
  assert.equal(existsSync(armed), false);
});

test('REFUSE: any other file error answers false and is logged once per process, naming only its code', () => {
  const logged: string[] = [];
  const fsImpl: Forced500Fs = {
    unlinkSync: () => {
      throw Object.assign(new Error(`EACCES: permission denied, unlink '${armed}'`), { code: 'EACCES' });
    },
  };
  const env = { [FORCE_500_FILE_ENV]: armed };
  assert.equal(takeForced500(env, fsImpl, (line) => logged.push(line)), false);
  assert.equal(takeForced500(env, fsImpl, (line) => logged.push(line)), false);
  assert.deepEqual(logged, [JSON.stringify({ event: 'site.forced500.unreadable', code: 'EACCES' })]);
  assert.ok(!logged[0].includes(armed), 'the path is never logged');
});
