/**
 * Every word a visitor can read on a parked host's holding page (R-SPIKE-SERVER T9), unchanged
 * from vivreal-parking `src/lib/copy.ts` at 53ca803e (R-PARK 3.3's approved words; no new words).
 *
 * Note who is speaking. This page sits on the OWNER's domain, so "we" is the business, not
 * Vivreal. Vivreal appears exactly twice: the quiet mark at the foot of the page, and the sentence
 * in the consent line that says Vivreal does not use the address. The owner is the controller,
 * Vivreal is the processor.
 *
 * The spike's host map always holds a business name for a parked entry (src/lib/spike/hostMap.ts
 * refuses one without), so only the named forms are carried over.
 */

/** The line on every parked page. */
export const HOLDING_HEADLINE = 'Something new is coming.';

/** Shown when the business name resolved, above the form. */
export const HOLDING_SUBLINE = 'Leave your email and we will let you know when it is ready.';

export const EMAIL_LABEL = 'Your email';
export const EMAIL_PLACEHOLDER = 'you@example.com';
export const SUBMIT_LABEL = 'Keep me posted';
export const SUBMIT_PENDING_LABEL = 'Sending';

export const SUCCESS_MESSAGE = 'You are on the list. We will email you when the site is live.';

export const INVALID_EMAIL_MESSAGE = 'That email does not look right. Please check it and try again.';

/**
 * Covers the cap, and is true of it. The visitor is never told anything about the domain.
 */
export const RATE_LIMITED_MESSAGE =
  'We cannot take any more sign ups right now. Please try again in a little while.';

export const GENERIC_ERROR_MESSAGE = 'That did not go through. Please try again in a little while.';

/** The quiet mark at the foot of the page. */
export const BUILT_WITH_LABEL = 'built with Vivreal';
export const BUILT_WITH_HREF = 'https://vivreal.io';

/**
 * The consent line. It names the OWNER's business first, because these are the owner's
 * subscribers, collected on the owner's domain.
 */
export function consentLine(businessName: string): string {
  return `Your email goes to ${businessName} so they can tell you when their site is live. You can unsubscribe from the first email, and Vivreal never uses your address for its own marketing.`;
}

export function pageTitle(businessName: string): string {
  return `${businessName} | Something new is coming`;
}

export function pageDescription(businessName: string): string {
  return `${businessName} has something new on the way. Leave your email and they will let you know when the site is live.`;
}
