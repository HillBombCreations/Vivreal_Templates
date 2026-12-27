/**
 * SITE-DATA-HIDDEN-FACTS and HIDDEN-STREET-IN-MAP-LINK: what an owner hid is in nothing the site hands to the browser.
 * Each REFUSE has its ALLOW on the same facts. `getSiteData` reads `server-only` data, so its one line is pinned.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { SiteData } from '@/types/SiteData';
import { withoutHiddenFacts } from './hiddenFacts.ts';
import { contactButtonsSiteData } from '../../contactButtons.ts';
import { buildSiteJsonLd } from '../../../components/JsonLd/schema.ts';
// The renderer's own gate, by file path, as in contactButtons.test.ts.
import { resolveContactButtons } from '../../../../node_modules/@hillbombcreations/site-renderer/dist/chrome/ContactButtons.js';

type Info = NonNullable<SiteData['businessInfo']>;
const FACTS: Info = {
  name: 'Cobalt Repairs',
  contactInfo: { email: 'owner@example.com', phoneNumber: '(865) 555-0100' },
  address: { street1: '12 Quiet Lane', street2: 'Unit 4', city: 'Knoxville', state: 'TN', zip: '37902' },
};
const STREET = /Quiet|Unit 4|37902/;

/** Everything built from the site's data: the data itself, the phone's buttons and the search listing. */
function handedOver(info: Info) {
  // Cast: only the fields these readers touch.
  const siteData = { name: 'Cobalt Repairs', pageConfigs: [], businessInfo: withoutHiddenFacts(info) } as unknown as SiteData;
  const slice = contactButtonsSiteData(siteData);
  const buttons = resolveContactButtons((slice ?? undefined) as unknown as Parameters<typeof resolveContactButtons>[0]);
  return { buttons, text: JSON.stringify({ siteData, slice, buttons, listing: buildSiteJsonLd(siteData) }) };
}

test('REFUSE: a hidden street is in nothing handed over, and there is no Directions button', () => {
  const { buttons, text } = handedOver({ ...FACTS, hideStreetAddress: true });
  assert.doesNotMatch(text, STREET);
  assert.equal(buttons?.directions, null);
  assert.ok(buttons?.call, 'the Call button stays');
  assert.match(text, /Knoxville/, 'the town stays');
  assert.match(text, /owner@example[.]com/, 'the email is not hidden by this setting');
});

test('REFUSE: an address part this app does not know is hidden with the street', () => {
  const address = { ...FACTS.address, line1: '12 Quiet Lane' } as Info['address'];
  assert.deepEqual(withoutHiddenFacts({ ...FACTS, address, hideStreetAddress: true })?.address, { city: 'Knoxville', state: 'TN' });
});

test('REFUSE: a hidden email is in nothing handed over', () => {
  const { buttons, text } = handedOver({ ...FACTS, showEmail: false });
  assert.doesNotMatch(text, /owner@example/);
  assert.match(text, STREET, 'the street is not hidden by this setting');
  assert.match(text, /555-0100/, 'the phone stays');
  assert.ok(buttons?.directions);
});

test('ALLOW: a business that hid nothing keeps every fact, and Directions leads to its door', () => {
  for (const shown of [{}, { hideStreetAddress: false, showEmail: true }]) {
    const { buttons, text } = handedOver({ ...FACTS, ...shown });
    assert.match(decodeURIComponent(buttons?.directions?.href ?? ''), /12 Quiet Lane, Unit 4, Knoxville, TN, 37902$/);
    assert.match(text, /owner@example[.]com/);
    assert.deepEqual(withoutHiddenFacts({ ...FACTS, ...shown }), { ...FACTS, ...shown });
  }
  assert.equal(withoutHiddenFacts(undefined), undefined);
  const bare: Info = { contactInfo: {}, hideStreetAddress: true, showEmail: false };
  assert.deepEqual(withoutHiddenFacts(bare), bare, 'nothing to hide, nothing added');
});

test('the facts read are left as they were: the kept copy is shared between requests', () => {
  const info: Info = { ...FACTS, hideStreetAddress: true, showEmail: false };
  const before = structuredClone(info);
  withoutHiddenFacts(info);
  assert.deepEqual(info, before);
});

test('getSiteData answers through it, and the contact form reads the address for messages itself', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
  const lines = read('./index.tsx').split('\n').map((line) => line.trim());
  assert.deepEqual(lines.filter((line) => line.startsWith('businessInfo: ')), [
    'businessInfo: withoutHiddenFacts(raw.businessInfo ?? raw.siteDetails.values.businessInfo),',
  ]);
  const recipient = read('../../contactRecipient.ts');
  assert.ok(recipient.includes('/tenant/siteDetails?siteId='));
  assert.ok(!recipient.includes('getSiteData('));
});
