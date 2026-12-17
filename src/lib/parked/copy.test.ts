import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as copy from './copy.ts';

/**
 * The voice gate for every word a visitor can read on a parked host's holding page (release E
 * PARK-TPL-2 and TPL-WORDS), ported from vivreal-parking 53ca803e `tests/copy.test.ts`. Two rules of
 * brand/voice.md are mechanical, so they are checked mechanically; the words themselves are pinned
 * to R-PARK 3.3's table with VP-E-1's one fix (the consent line). Sample names are invented.
 */

const SAMPLE_BUSINESS = 'Example Bakery';

/** Every visitor-facing string this module can produce. */
function allCopyStrings(mod: Record<string, unknown> = copy): Array<[string, string]> {
  const strings: Array<[string, string]> = [];
  for (const [name, value] of Object.entries(mod)) {
    if (typeof value === 'string') strings.push([name, value]);
  }
  if (typeof mod.consentLine === 'function') {
    strings.push(['consentLine', copy.consentLine(SAMPLE_BUSINESS)]);
    strings.push(['pageTitle', copy.pageTitle(SAMPLE_BUSINESS)]);
    strings.push(['pageTitle(neutral)', copy.pageTitle(null)]);
    strings.push(['pageDescription', copy.pageDescription(SAMPLE_BUSINESS)]);
    strings.push(['pageDescription(neutral)', copy.pageDescription(null)]);
  }
  return strings;
}

const DASHES = /[‒–—―−]/;
const BANNED = [
  'synergy', 'leverage', 'empower', 'revolutionize', 'seamless', 'optimize', 'utilize', 'omnichannel',
  'headless', 'api-first', 'robust', 'solutions', 'render', 'schema', 'pwa', 'ssr', 'domain name',
];

test('positive control: the scan reads a copy module that has copy in it; an empty module fails it', () => {
  // Every assertion below passes vacuously against an empty list, and a renamed export would empty it.
  assert.ok(allCopyStrings().length >= 18, `${allCopyStrings().length} strings`);
  assert.ok(allCopyStrings({}).length < 18, 'REFUSE: an empty module is caught by the count');
});

test('REFUSE: no em dash or en dash in any string (and the check sees one when there is one)', () => {
  for (const [name, value] of allCopyStrings()) assert.doesNotMatch(value, DASHES, name);
  assert.match('Coming soon — really', DASHES, 'control: the pattern catches an em dash');
});

test('owner-visible words only', () => {
  for (const [name, value] of allCopyStrings()) {
    const lowered = value.toLowerCase();
    for (const word of BANNED) assert.ok(!lowered.includes(word), `${name} says "${word}"`);
  }
});

test("TPL-WORDS: R-PARK 3.3's words, word for word, with VP-E-1's consent line", () => {
  assert.equal(copy.HOLDING_HEADLINE, 'Something new is coming.');
  assert.equal(copy.HOLDING_SUBLINE, 'Leave your email and we will let you know when it is ready.');
  assert.equal(copy.NEUTRAL_SUBLINE, 'This site is on its way.');
  assert.deepEqual(
    [copy.EMAIL_LABEL, copy.EMAIL_PLACEHOLDER, copy.SUBMIT_LABEL, copy.SUBMIT_PENDING_LABEL],
    ['Your email', 'you@example.com', 'Keep me posted', 'Sending'],
  );
  assert.equal(copy.SUCCESS_MESSAGE, 'You are on the list. Thanks.');
  assert.equal(copy.INVALID_EMAIL_MESSAGE, 'That email does not look right. Please check it and try again.');
  assert.equal(copy.RATE_LIMITED_MESSAGE, 'We cannot take any more sign ups right now. Please try again in a little while.');
  assert.equal(copy.GENERIC_ERROR_MESSAGE, 'That did not go through. Please try again in a little while.');
  assert.equal(copy.BUILT_WITH_LABEL, 'built with Vivreal');
  assert.equal(copy.BUILT_WITH_HREF, 'https://vivreal.io');
  assert.equal(
    copy.consentLine(SAMPLE_BUSINESS),
    'Your email goes to Example Bakery so they can tell you when their site is live. You can unsubscribe from the first email, and Vivreal never uses your email for its own marketing.',
  );
  assert.equal(copy.pageTitle(SAMPLE_BUSINESS), 'Example Bakery | Something new is coming');
  assert.equal(copy.pageTitle(null), 'Something new is coming');
  assert.equal(
    copy.pageDescription(SAMPLE_BUSINESS),
    'Example Bakery has something new on the way. Leave your email and they will let you know when the site is live.',
  );
  assert.equal(copy.pageDescription(null), 'Something new is on the way.');
});

test('REFUSE (VP-E-1): the consent line never says "your address" (on this page that reads as the web address)', () => {
  assert.doesNotMatch(copy.consentLine(SAMPLE_BUSINESS), /your address/);
});

test('the consent line names the owner business first, promises the unsubscribe, and renames with the business', () => {
  const line = copy.consentLine(SAMPLE_BUSINESS);
  assert.ok(line.startsWith(`Your email goes to ${SAMPLE_BUSINESS}`));
  assert.ok(line.indexOf(SAMPLE_BUSINESS) < line.indexOf('Vivreal'));
  assert.ok(line.includes('unsubscribe from the first email'));
  assert.ok(line.includes('Vivreal never uses your email for its own marketing'));
  const other = copy.consentLine('Example Plumbing');
  assert.ok(other.includes('Example Plumbing') && !other.includes(SAMPLE_BUSINESS), 'no other name leaks in');
});

test('Vivreal appears exactly twice in what a visitor reads on the named page', () => {
  const visible = [
    copy.HOLDING_HEADLINE, copy.HOLDING_SUBLINE, copy.EMAIL_LABEL, copy.EMAIL_PLACEHOLDER, copy.SUBMIT_LABEL,
    copy.consentLine(SAMPLE_BUSINESS), copy.BUILT_WITH_LABEL,
  ].join(' ');
  assert.equal((visible.match(/Vivreal/g) ?? []).length, 2);
});

// WALK-FIX-E-02 (OQ-WF-3: A): the holding page promised an email no code sends.
test('WALK-FIX-E-02 ALLOW: the sign-up success line is WF-W1, word for word', () => {
  assert.equal(copy.SUCCESS_MESSAGE, 'You are on the list. Thanks.');
});

test('WALK-FIX-E-02 REFUSE: no parked string promises to email the visitor (and the check sees one when there is one)', () => {
  const promise = /\bemail you\b/i;
  for (const [name, value] of allCopyStrings()) assert.doesNotMatch(value, promise, name);
  assert.match('You are on the list. We will email you when the site is live.', promise, 'control: the old line is caught');
});
