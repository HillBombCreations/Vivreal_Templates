/**
 * view-transition-motion: does the site's reduced-motion rule stop the page
 * cross-fade? (D-112, release D walk fix plan revision 7; walk B lane 8,
 * W-653-6.) NOT in `npm test`: it starts a browser. Its pure parts are tested
 * in `scripts/viewTransitionMotion.test.mjs`, which is.
 *
 *   node scripts/view-transition-motion.mjs    exit 0 PASS, 1 FAIL
 *
 * The layout wraps every page in React's `<ViewTransition>`, which asks the
 * browser for a view transition on each route change, and the browser
 * cross-fades the page with animations on the `::view-transition-*` pseudo
 * elements. `src/styles/globals.css` turns those animations off under
 * `prefers-reduced-motion: reduce`. This reads that rule out of the real file
 * and measures it in a real headless Chromium (the one `browser-console.mjs`
 * finds; none is a FAIL, never a skip), three times over one page that starts
 * a view transition and lists the view transition animations running:
 *   - ALLOW, reduced motion with the rule: none may run (the fix);
 *   - REFUSE, no preference with the rule: some must run (everyone else keeps
 *     the fade; it is also the reader's control, proof it can see one);
 *   - control, reduced motion with no rule: some must run (the browser does
 *     not drop the fade by itself, so the rule is what stops it; the state
 *     before D-112).
 *
 * The production build's own route change is re-checked at the re-walk
 * (W-653-6 on the Templates pair).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowser } from './browser-console.mjs';

/** The site's global stylesheet, the file the rule must live in. */
export const GLOBALS_CSS = fileURLToPath(new URL('../src/styles/globals.css', import.meta.url));

const REDUCED_MEDIA = '@media (prefers-reduced-motion: reduce)';

/** The pseudo elements a view transition animates, each of which the rule must name. */
export const VIEW_TRANSITION_PSEUDOS = ['group', 'image-pair', 'old', 'new'].map((p) => `::view-transition-${p}(*)`);

/**
 * The first `@media (prefers-reduced-motion: reduce) { ... }` block in `css`
 * that names a view transition pseudo element, braces matched; null when there
 * is none.
 */
export function reducedMotionRule(css) {
  let from = 0;
  for (;;) {
    const at = css.indexOf(REDUCED_MEDIA, from);
    if (at < 0) return null;
    const open = css.indexOf('{', at);
    if (open < 0) return null;
    let depth = 0;
    let end = -1;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) return null;
    const block = css.slice(at, end + 1);
    if (block.includes('::view-transition-')) return block;
    from = end + 1;
  }
}

/** Every pseudo element the rule must name and does not, plus whether it sets `animation: none`. */
export function ruleGaps(rule) {
  if (!rule) return ['no reduced-motion rule names a view transition pseudo element'];
  const gaps = VIEW_TRANSITION_PSEUDOS.filter((p) => !rule.includes(p)).map((p) => `the rule does not name ${p}`);
  if (!/animation:\s*none/.test(rule)) gaps.push('the rule does not set animation: none');
  return gaps;
}

/** A page that holds `rule` and nothing else that moves. */
export function motionPage(rule) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>${rule ?? ''}</style></head><body><p id="swap">before</p></body></html>`;
}

/**
 * Runs in the page: start a view transition, wait until its animations are
 * set up, and list the view transition animations the document holds.
 */
export const MEASURE = `(async () => {
  if (typeof document.startViewTransition !== 'function') return { supported: false, names: [] };
  const t = document.startViewTransition(() => { document.getElementById('swap').textContent = 'after'; });
  await t.ready;
  const names = document.getAnimations()
    .map((a) => a.effect && a.effect.pseudoElement)
    .filter((p) => typeof p === 'string' && p.startsWith('::view-transition'));
  await t.finished;
  return { supported: true, names };
})()`;

/**
 * The verdict. `runs` maps each leg (`reducedWithRule`, `normalWithRule`,
 * `reducedWithoutRule`) to `{ supported, names }`; `rule` is what
 * `reducedMotionRule` read. Returns the failures, empty on a PASS.
 */
export function checkViewTransitionMotion({ rule, runs }) {
  const failures = [...ruleGaps(rule)];
  for (const leg of ['reducedWithRule', 'normalWithRule', 'reducedWithoutRule']) {
    if (!runs?.[leg]) failures.push(`${leg}: not measured`);
    else if (!runs[leg].supported) failures.push(`${leg}: the browser has no view transitions, so nothing was measured`);
  }
  if (failures.some((f) => f.endsWith('not measured') || f.includes('no view transitions'))) return failures;
  const n = (leg) => runs[leg].names.length;
  if (n('reducedWithRule') > 0) failures.push(`with reduced motion the page fade still runs: ${runs.reducedWithRule.names.join(', ')}`);
  if (n('normalWithRule') === 0) failures.push('with no motion preference no fade ran: the reader is blind, or the rule reaches everyone');
  if (n('reducedWithoutRule') === 0) failures.push('with reduced motion and no rule no fade ran: the browser drops it by itself, so this cannot show the rule works');
  return failures;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Measure each `{ html, reducedMotion }` in a fresh tab of a headless, muted Chromium. */
export async function measure(visits, { browser = findBrowser(), timeoutMs = 30_000 } = {}) {
  if (!browser) throw new Error('no browser found for the motion check: set CHROME_PATH');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-motion-'));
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
      let loaded = false;
      const onEvent = (msg) => {
        if (msg.sessionId === sessionId && msg.method === 'Page.loadEventFired') loaded = true;
      };
      listeners.add(onEvent);
      await send('Page.enable', {}, sessionId);
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: visit.reducedMotion ? 'reduce' : 'no-preference' }] }, sessionId);
      await send('Page.navigate', { url: `data:text/html;base64,${Buffer.from(visit.html, 'utf8').toString('base64')}` }, sessionId);
      const start = Date.now();
      while (!loaded && Date.now() - start < timeoutMs) await sleep(50);
      listeners.delete(onEvent);
      if (!loaded) throw new Error('the motion page never loaded');
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression: MEASURE, awaitPromise: true, returnByValue: true }, sessionId);
      if (exceptionDetails) throw new Error(`the measure threw: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
      results.push(result.value);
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

async function main() {
  const rule = reducedMotionRule(fs.readFileSync(GLOBALS_CSS, 'utf8'));
  const [reducedWithRule, normalWithRule, reducedWithoutRule] = await measure([
    { html: motionPage(rule), reducedMotion: true },
    { html: motionPage(rule), reducedMotion: false },
    { html: motionPage(null), reducedMotion: true },
  ]);
  const runs = { reducedWithRule, normalWithRule, reducedWithoutRule };
  for (const [leg, run] of Object.entries(runs)) console.log(`${leg}: ${run.supported ? `${run.names.length} view transition animations${run.names.length ? ` (${run.names.join(', ')})` : ''}` : 'no view transitions in this browser'}`);
  const failures = checkViewTransitionMotion({ rule, runs });
  for (const f of failures) console.log(`FAIL ${f}`);
  console.log(failures.length ? 'view-transition-motion: FAIL' : 'view-transition-motion: PASS');
  process.exitCode = failures.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.log(`view-transition-motion: FAIL ${err.message}`);
    process.exitCode = 1;
  });
}
