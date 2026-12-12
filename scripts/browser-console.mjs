/**
 * browser-console: read what a real browser logs while it loads and hydrates a
 * page (F648 T-4, release D, vivreal-hq design-f648-shop-filters.md 6; review
 * pass 1 B2). Used by `scripts/view-transition-motion.mjs`. NOT in `npm test`.
 *
 * NO DEPENDENCY. It drives a Chromium already on the machine over the Chrome
 * DevTools Protocol with Node's own `WebSocket` (Node 22): `CHROME_PATH` when
 * set, else the newest Playwright headless shell, else Chromium or Chrome from
 * the usual install places. No browser found is a FAILURE of the check, never a
 * skip: a hydration check that cannot run must not read as clean.
 *
 * Every browser it starts is headless, muted (P-mute-audio), on a throwaway
 * profile, and killed when the reads end.
 *
 * THE PLANTED CONTROL. `plantMismatch` rewrites one word of the server HTML of a
 * client-rendered element before the browser sees it (CDP `Fetch`), so React
 * finds server and client text that differ and logs its hydration error (#418,
 * or #423 and #425 in production). The control runs in the same run as the
 * real reads; if it logs no hydration error the reader is blind and the check
 * fails.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** What counts as a hydration error in a console line (design 6, T-4). */
export const HYDRATION_PATTERN = /hydrat|#418|#423|#425/i;

/** The hydration errors among logged lines. */
export function hydrationErrors(lines) {
  return lines.filter((line) => HYDRATION_PATTERN.test(line));
}

/**
 * The server HTML with one client-rendered word changed: the first `>{word}<`
 * text node inside `<body>` becomes `>{word} planted<`. Null when the word is
 * not there (the control cannot be planted: a failure, not a pass).
 */
export function plantMismatch(html, word) {
  const body = html.indexOf('<body');
  if (body < 0) return null;
  const needle = `>${word}<`;
  const at = html.indexOf(needle, body);
  if (at < 0) return null;
  return `${html.slice(0, at)}>${word} planted<${html.slice(at + needle.length)}`;
}

/** The first browser that exists: CHROME_PATH, a Playwright headless shell, a Chromium or Chrome install. */
export function findBrowser(env = process.env, exists = fs.existsSync, home = os.homedir()) {
  if (env.CHROME_PATH && exists(env.CHROME_PATH)) return env.CHROME_PATH;
  const caches = [
    path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'ms-playwright'),
    path.join(home, '.cache', 'ms-playwright'),
    path.join(home, 'Library', 'Caches', 'ms-playwright'),
  ];
  for (const cache of caches) {
    let dirs = [];
    try {
      dirs = fs.readdirSync(cache).filter((d) => d.startsWith('chromium_headless_shell-')).sort().reverse();
    } catch {
      continue;
    }
    for (const dir of dirs) {
      for (const rel of ['chrome-headless-shell-win64/chrome-headless-shell.exe', 'chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-linux/headless_shell', 'chrome-headless-shell-mac-arm64/chrome-headless-shell']) {
        const candidate = path.join(cache, dir, rel);
        if (exists(candidate)) return candidate;
      }
    }
  }
  for (const candidate of [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ]) {
    if (exists(candidate)) return candidate;
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Load each `{ url, width, height, plant? }` in a fresh tab and return what the
 * page logged: `[{ url, width, lines, planted }]`. `plant` (a word) rewrites the
 * document's HTML first (`plantMismatch`); `planted` says whether it was found.
 */
export async function readConsole(visits, { browser = findBrowser(), settleMs = 2500, timeoutMs = 30_000 } = {}) {
  if (!browser) throw new Error('no browser found for the hydration check: set CHROME_PATH');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-hydration-'));
  const proc = spawn(browser, ['--headless=new', '--mute-audio', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  try {
    let wsUrl = null;
    for (let i = 0; i < 100 && !wsUrl; i += 1) {
      try {
        const [port, wsPath] = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').trim().split('\n');
        if (port && wsPath) wsUrl = `ws://127.0.0.1:${port}${wsPath}`;
      } catch {
        await sleep(100);
      }
    }
    if (!wsUrl) throw new Error('the browser never opened its DevTools port');
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('DevTools connection failed')), { once: true });
    });
    let nextId = 0;
    const pending = new Map();
    const listeners = new Set();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else {
        for (const fn of listeners) fn(msg);
      }
    });
    const send = (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const id = (nextId += 1);
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      });

    const results = [];
    for (const visit of visits) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const lines = [];
      let planted = false;
      let loaded = false;
      const onEvent = async (msg) => {
        if (msg.sessionId !== sessionId) return;
        if (msg.method === 'Runtime.consoleAPICalled') {
          lines.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
        } else if (msg.method === 'Runtime.exceptionThrown') {
          const d = msg.params.exceptionDetails;
          lines.push(`${d.text ?? ''} ${d.exception?.description ?? ''}`);
        } else if (msg.method === 'Log.entryAdded') {
          lines.push(msg.params.entry.text ?? '');
        } else if (msg.method === 'Page.loadEventFired') {
          loaded = true;
        } else if (msg.method === 'Fetch.requestPaused') {
          const { requestId, responseStatusCode, responseHeaders } = msg.params;
          const { body, base64Encoded } = await send('Fetch.getResponseBody', { requestId }, sessionId);
          const html = base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
          const changed = plantMismatch(html, visit.plant);
          planted = changed !== null;
          await send('Fetch.fulfillRequest', {
            requestId,
            responseCode: responseStatusCode ?? 200,
            responseHeaders: (responseHeaders ?? []).filter((h) => !/^content-(length|encoding)$/i.test(h.name)),
            body: Buffer.from(changed ?? html, 'utf8').toString('base64'),
          }, sessionId);
        }
      };
      listeners.add(onEvent);
      await send('Runtime.enable', {}, sessionId);
      await send('Log.enable', {}, sessionId);
      await send('Page.enable', {}, sessionId);
      await send('Emulation.setDeviceMetricsOverride', { width: visit.width, height: visit.height ?? 900, deviceScaleFactor: 1, mobile: visit.width < 768 }, sessionId);
      if (visit.plant) await send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Response' }] }, sessionId);
      await send('Page.navigate', { url: visit.url }, sessionId);
      const start = Date.now();
      while (!loaded && Date.now() - start < timeoutMs) await sleep(100);
      await sleep(settleMs);
      listeners.delete(onEvent);
      results.push({ url: visit.url, width: visit.width, lines, planted, loaded });
      await send('Target.closeTarget', { targetId });
    }
    ws.close();
    return results;
  } finally {
    proc.kill();
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {
      /* the browser may still hold the profile for a moment; the temp folder is left to the OS */
    }
  }
}
