'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  EMAIL_LABEL,
  EMAIL_PLACEHOLDER,
  GENERIC_ERROR_MESSAGE,
  INVALID_EMAIL_MESSAGE,
  RATE_LIMITED_MESSAGE,
  SUBMIT_LABEL,
  SUBMIT_PENDING_LABEL,
  SUCCESS_MESSAGE,
  consentLine,
} from '@/lib/parked/copy';
import { HONEYPOT_FIELD, SUBSCRIBE_PATH, type SubscribeErrorCode } from '@/lib/parked/formContract';
import { sitePath } from '@/lib/sitePath';

type FormState = 'idle' | 'sending' | 'done' | 'error';

const MESSAGE_FOR_CODE: Record<SubscribeErrorCode, string> = {
  invalid_email: INVALID_EMAIL_MESSAGE,
  rate_limited: RATE_LIMITED_MESSAGE,
  unavailable: GENERIC_ERROR_MESSAGE,
};

/**
 * One field, one button, one honeypot (release E PARK-TPL-2, R-PARK 3.3, ported from vivreal-parking
 * `src/components/SignupForm.tsx` at 53ca803e). The post is same-origin to this server's own
 * `POST /api/subscribe`, whose parked branch the middleware selects; the browser never talks to
 * another origin and nothing here holds a credential.
 */
export function ParkedSignupForm({ businessName }: { businessName: string }) {
  const emailId = useId();
  const honeypotId = useId();
  const errorId = useId();
  const boxRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef<HTMLParagraphElement>(null);
  const [state, setState] = useState<FormState>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [wrongEmail, setWrongEmail] = useState(false);
  const sending = state === 'sending';

  // The form leaves when it is sent, so the focus goes to the line that replaced it.
  useEffect(() => {
    if (state === 'done') doneRef.current?.focus();
  }, [state]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;

    const form = new FormData(event.currentTarget);
    setState('sending');
    setMessage(null);
    setWrongEmail(false);

    try {
      const response = await fetch(sitePath(SUBSCRIBE_PATH), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: String(form.get('email') ?? ''),
          [HONEYPOT_FIELD]: String(form.get(HONEYPOT_FIELD) ?? ''),
        }),
      });

      if (response.ok) {
        setState('done');
        setMessage(SUCCESS_MESSAGE);
        return;
      }

      const body: unknown = await response.json().catch(() => null);
      const code = readErrorCode(body);
      setState('error');
      setMessage(MESSAGE_FOR_CODE[code]);
      if (code === 'invalid_email') {
        setWrongEmail(true);
        boxRef.current?.focus();
      }
    } catch {
      // The visitor lost their connection, or we did. Either way they can try again.
      setState('error');
      setMessage(GENERIC_ERROR_MESSAGE);
    }
  }

  if (state === 'done') {
    return (
      <p ref={doneRef} tabIndex={-1} className="status status-done" role="status">
        {message}
      </p>
    );
  }

  return (
    // `method="post"`: with JavaScript off a GET would put the address in the query string, and so
    // in CloudFront's access logs. The POST fallback lands on the handler, which answers 400 to a
    // form-encoded body: no signup, but no address in a log either.
    <form className="signup" method="post" action={SUBSCRIBE_PATH} onSubmit={handleSubmit} noValidate>
      <label className="field-label" htmlFor={emailId}>
        {EMAIL_LABEL}
      </label>

      <div className="field-row">
        <input
          ref={boxRef}
          id={emailId}
          className="field"
          type="email"
          name="email"
          placeholder={EMAIL_PLACEHOLDER}
          autoComplete="email"
          inputMode="email"
          required
          // Never `disabled` while it sends: a browser drops the focus from a control switched off under it.
          readOnly={sending}
          aria-invalid={wrongEmail || undefined}
          aria-describedby={message ? errorId : undefined}
        />
        <button className="submit" type="submit" aria-disabled={sending || undefined}>
          {sending ? SUBMIT_PENDING_LABEL : SUBMIT_LABEL}
        </button>
      </div>

      {/* The honeypot: off screen rather than display:none, and unreachable by keyboard or screen reader. */}
      <div className="honeypot" aria-hidden="true">
        <label htmlFor={honeypotId}>Company website</label>
        <input id={honeypotId} name={HONEYPOT_FIELD} type="text" tabIndex={-1} autoComplete="off" defaultValue="" />
      </div>

      <p className="consent">{consentLine(businessName)}</p>

      {message ? (
        <p id={errorId} className="status status-error" role="alert">
          {message}
        </p>
      ) : null}
    </form>
  );
}

function readErrorCode(body: unknown): SubscribeErrorCode {
  if (typeof body === 'object' && body !== null) {
    const code = (body as { error?: unknown }).error; // read as unknown and checked below
    if (code === 'invalid_email' || code === 'rate_limited' || code === 'unavailable') return code;
  }
  return 'unavailable';
}
