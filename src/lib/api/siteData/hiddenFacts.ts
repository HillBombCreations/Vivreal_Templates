import type { SiteData } from '@/types/SiteData';

/**
 * SITE-DATA-HIDDEN-FACTS: the business facts with what the owner hid taken out.
 *
 * The site's data is written into every page for the browser, so a street the
 * page never draws was still in its source, and the phone's Directions button
 * still led to it. `getSiteData` answers through this, so no page, template,
 * search listing or button can hold a hidden fact:
 *   - `hideStreetAddress: true` ("Customers don't visit this address") leaves
 *     the town and the state, and nothing else of the address;
 *   - `showEmail: false` leaves the email out. Absent means shown.
 *
 * The contact form is not touched: it reads the owner's address for messages
 * itself, on the server (`src/lib/contactRecipient.ts`).
 *
 * NO `server-only` IMPORT, so this runs under the plain Node test runner.
 */
export function withoutHiddenFacts(info: SiteData['businessInfo']): SiteData['businessInfo'] {
  if (!info) return info;
  const shown = { ...info };
  if (info.hideStreetAddress === true && info.address) {
    const { city, state } = info.address;
    shown.address = { ...(city ? { city } : {}), ...(state ? { state } : {}) };
  }
  if (info.showEmail === false && info.contactInfo) {
    const contactInfo = { ...info.contactInfo };
    delete contactInfo.email;
    shown.contactInfo = contactInfo;
  }
  return shown;
}
