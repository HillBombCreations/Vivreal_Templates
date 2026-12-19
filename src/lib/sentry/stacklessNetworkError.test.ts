/**
 * TPL-SENTRY-BOT-NOISE: the unhandled, stackless network error a font-probing
 * bot raises is dropped; a network error with a frame of ours, a handled one,
 * and any other error still reach Sentry.
 *
 * The events are built the way the installed browser SDK builds them
 * (`@sentry/browser` `build/npm/esm/prod/eventbuilder.js`, `eventFromUnknownInput`:
 * a `DOMException` without a stack becomes `type: 'Error'`, `value:
 * 'NetworkError: <message>'`, tag `DOMException.code`; the global handlers set
 * `mechanism: { type: 'auto.browser.global_handlers.onunhandledrejection', handled: false }`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dropStacklessNetworkError, type NetworkNoiseEventLike } from './stacklessNetworkError.ts';

const UNHANDLED = { type: 'auto.browser.global_handlers.onunhandledrejection', handled: false };

/** The VIVREAL-TEMPLATES-S shape: a stackless DOMException 19 as an unhandled rejection. */
function botEvent(): { event: NetworkNoiseEventLike; hint: { originalException: unknown; mechanism: typeof UNHANDLED } } {
  const original = new DOMException('A network error occurred.', 'NetworkError');
  return {
    event: {
      exception: { values: [{ type: 'Error', value: 'NetworkError: A network error occurred.', mechanism: UNHANDLED }] },
      tags: { 'DOMException.code': '19' },
    },
    hint: { originalException: original, mechanism: UNHANDLED },
  };
}

test('ALLOW: the bot font probe (unhandled, stackless DOMException 19) is dropped', () => {
  const { event, hint } = botEvent();
  assert.equal(new DOMException('x', 'NetworkError').code, 19, 'control: the runtime names NetworkError code 19');
  assert.equal(dropStacklessNetworkError(event, hint), null);
  // Without the hint (the event's own marks alone), and with only frames from outside the site.
  assert.equal(dropStacklessNetworkError(event), null);
  const outside = botEvent().event;
  outside.exception!.values![0].stacktrace = { frames: [{ filename: 'chrome-extension://abc/content.js' }] }; // set just above
  assert.equal(dropStacklessNetworkError(outside), null);
});

test('REFUSE: a network error with one frame of ours is sent', () => {
  for (const frame of [
    { filename: 'https://shop.example.com/_next/static/chunks/app/page-abc.js' },
    { filename: 'app:///_next/static/chunks/main.js' },
    { filename: 'https://cdn.example.com/x.js', in_app: true },
  ]) {
    const { event, hint } = botEvent();
    event.exception!.values![0].stacktrace = { frames: [{ filename: 'https://cdn.example.com/x.js' }, frame] }; // the event built just above
    assert.equal(dropStacklessNetworkError(event, hint), event, JSON.stringify(frame));
  }
});

test('REFUSE: a handled network error, and an unhandled error that is not a network error, are sent', () => {
  const handled = botEvent();
  const mechanism = { type: 'generic', handled: true };
  handled.event.exception!.values![0].mechanism = mechanism; // the event built just above
  assert.equal(dropStacklessNetworkError(handled.event, { originalException: handled.hint.originalException, mechanism }), handled.event);
  const other: NetworkNoiseEventLike = { exception: { values: [{ type: 'TypeError', value: "Cannot read properties of undefined (reading 'x')", mechanism: UNHANDLED }] } };
  assert.equal(dropStacklessNetworkError(other, { originalException: new TypeError('x'), mechanism: UNHANDLED }), other);
  const abort: NetworkNoiseEventLike = { exception: { values: [{ type: 'Error', value: 'AbortError: The user aborted a request.', mechanism: UNHANDLED }] }, tags: { 'DOMException.code': '20' } };
  assert.equal(dropStacklessNetworkError(abort, { originalException: new DOMException('x', 'AbortError'), mechanism: UNHANDLED }), abort);
  assert.deepEqual(dropStacklessNetworkError({}), {}, 'a message event passes');
});

test('the client init runs the filter as an event processor', () => {
  const init = fs.readFileSync(new URL('../../instrumentation-client.ts', import.meta.url), 'utf8');
  assert.match(init, /import \{ dropStacklessNetworkError \} from "@\/lib\/sentry\/stacklessNetworkError";/);
  assert.match(init, /\nSentry\.addEventProcessor\(dropStacklessNetworkError\);/);
});
