/**
 * TPL-SENTRY-BOT-NOISE (release E fold-in, backlog row 1019): one event on a
 * customer site, VIVREAL-TEMPLATES-S (2026-12-11), was an unhandled
 * `DOMException` 19 (`NetworkError`) with no stack, after sixteen `FontFace`
 * console lines: a font-fingerprinting bot probing fonts that do not exist.
 * It paged the owners through the admin app's new-error alert, and nothing on
 * the site was broken for anyone.
 *
 * `dropStacklessNetworkError`, a Sentry event processor, drops ONLY an event
 * that is all three:
 *  - unhandled (the global `onerror` or `onunhandledrejection` handlers);
 *  - a network error: the browser SDK names a `DOMException` without a stack
 *    `NetworkError: <message>` with the tag `DOMException.code` = 19, and one
 *    with a stack by its name (`@sentry/browser` `eventbuilder.js`,
 *    `eventFromUnknownInput`), so any of the hint's exception, the tag, the
 *    type or the value naming it counts;
 *  - with no stack frame of ours: no frame from this site's own scripts
 *    (`/_next/` or the SDK's `app:///` rewrite of them, or a frame the SDK
 *    marked `in_app`).
 * A network error raised inside our own code keeps reaching Sentry, and so
 * does every handled one.
 *
 * No Sentry or React import, so `node --test` drives it with plain events.
 */

interface FrameLike {
  filename?: string;
  abs_path?: string;
  in_app?: boolean;
}

interface ExceptionLike {
  type?: string;
  value?: string;
  mechanism?: { type?: string; handled?: boolean };
  stacktrace?: { frames?: FrameLike[] };
}

export interface NetworkNoiseEventLike {
  exception?: { values?: ExceptionLike[] };
  tags?: Record<string, unknown>;
}

export interface NetworkNoiseHint {
  originalException?: unknown;
  mechanism?: { type?: string; handled?: boolean };
}

/** DOMException's legacy code for `NetworkError`. */
const NETWORK_ERR_CODE = 19;

function isUnhandled(first: ExceptionLike | undefined, hint: NetworkNoiseHint | undefined): boolean {
  if (first?.mechanism?.handled === false || hint?.mechanism?.handled === false) return true;
  const types = `${hint?.mechanism?.type ?? ''} ${first?.mechanism?.type ?? ''}`;
  return /onerror|onunhandledrejection/i.test(types);
}

function isNetworkError(event: NetworkNoiseEventLike, first: ExceptionLike | undefined, hint: NetworkNoiseHint | undefined): boolean {
  const original = hint?.originalException;
  if (typeof original === 'object' && original !== null) {
    const { name, code } = original as { name?: unknown; code?: unknown };
    if (name === 'NetworkError' || code === NETWORK_ERR_CODE) return true;
  }
  if (String(event.tags?.['DOMException.code'] ?? '') === String(NETWORK_ERR_CODE)) return true;
  if (first?.type === 'NetworkError') return true;
  return /^NetworkError(:|$)/.test(first?.value ?? '');
}

function isOurFrame(frame: FrameLike): boolean {
  if (frame.in_app === true) return true;
  const file = `${frame.filename ?? ''} ${frame.abs_path ?? ''}`;
  return file.includes('/_next/') || file.includes('app:///');
}

/** Sentry event processor: drops an unhandled, stackless-of-ours network error. Anything else passes unchanged. */
export function dropStacklessNetworkError<E extends NetworkNoiseEventLike>(event: E, hint?: NetworkNoiseHint): E | null {
  const values = event.exception?.values ?? [];
  const first = values[0];
  if (!first || !isUnhandled(first, hint) || !isNetworkError(event, first, hint)) return event;
  const ours = values.some((v) => (v.stacktrace?.frames ?? []).some(isOurFrame));
  return ours ? event : null;
}
