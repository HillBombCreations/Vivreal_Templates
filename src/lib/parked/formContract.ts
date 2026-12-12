/**
 * The contract shared by the holding page's form and the parked branch of `POST /api/subscribe`
 * (release E PARK-TPL-3, R-PARK 3.4, ported from vivreal-parking `src/lib/formContract.ts` at 53ca803e). No
 * imports, because the client component needs it and must not drag the handler's AWS clients
 * into the browser bundle.
 */

/** RELATIVE, and it stays relative: the post is same-origin, so there is no CORS anywhere here. */
export const SUBSCRIBE_PATH = '/api/subscribe';

/** The field a person never sees and a form-filling bot fills in anyway. */
export const HONEYPOT_FIELD = 'company_website';

/** What the handler answers with when it refuses. */
export type SubscribeErrorCode = 'invalid_email' | 'rate_limited' | 'unavailable';
