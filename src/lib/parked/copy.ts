/**
 * Every word a visitor can read on a parked host's holding page (release E PARK-TPL-2, R-PARK 3.3),
 * ported from vivreal-parking `src/lib/copy.ts` at 53ca803e, voice-passed again in VP-E-1 because
 * they move. One change, VP-E-1's FIX on the consent line: "never uses your email" (an "address"
 * on this page reads as the web address). Every other line is unchanged.
 *
 * It lives in one file so the voice rules (`copy.test.ts` scans every export) are checked
 * mechanically and a copy change is a one-file review.
 *
 * Note who is speaking. This page sits on the OWNER's domain, so "we" is the business, not
 * Vivreal. Vivreal appears exactly twice: the quiet mark at the foot of the page, and the sentence
 * in the consent line that says Vivreal does not use the email. The owner is the controller,
 * Vivreal is the processor.
 */

/** The line on every parked page, known business or not. */
export const HOLDING_HEADLINE = 'Something new is coming.';

/** Shown when the business name resolved, above the form. */
export const HOLDING_SUBLINE = 'Leave your email and we will let you know when it is ready.';

/**
 * Shown when the parked entry carries no business name. No form, because a signup with no business
 * to send it to would be dropped by the consumer anyway.
 */
export const NEUTRAL_SUBLINE = 'This site is on its way.';

export const EMAIL_LABEL = 'Your email';
export const EMAIL_PLACEHOLDER = 'you@example.com';
export const SUBMIT_LABEL = 'Keep me posted';
export const SUBMIT_PENDING_LABEL = 'Sending';

// WALK-FIX-E-02 (OQ-WF-3: A, VP-WF WF-W1): no code sends a go-live email, so the line promises none.
export const SUCCESS_MESSAGE = 'You are on the list. Thanks.';

export const INVALID_EMAIL_MESSAGE = 'That email does not look right. Please check it and try again.';

/** Covers both caps, and is true of both. The visitor is never told which one, nor anything about the domain. */
export const RATE_LIMITED_MESSAGE =
  'We cannot take any more sign ups right now. Please try again in a little while.';

export const GENERIC_ERROR_MESSAGE = 'That did not go through. Please try again in a little while.';

/** The quiet mark at the foot of the page. */
export const BUILT_WITH_LABEL = 'built with Vivreal';
export const BUILT_WITH_HREF = 'https://vivreal.io';

/**
 * The consent line (VP-E-1, W-E-20). It names the OWNER's business first, because these are the
 * owner's subscribers, collected on the owner's domain.
 */
export function consentLine(businessName: string): string {
  return `Your email goes to ${businessName} so they can tell you when their site is live. You can unsubscribe from the first email, and Vivreal never uses your email for its own marketing.`;
}

export function pageTitle(businessName: string | null): string {
  return businessName ? `${businessName} | Something new is coming` : 'Something new is coming';
}

export function pageDescription(businessName: string | null): string {
  return businessName
    ? `${businessName} has something new on the way. Leave your email and they will let you know when the site is live.`
    : 'Something new is on the way.';
}
