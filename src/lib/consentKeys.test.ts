/**
 * The consent key names are shared by two modules that cannot import each
 * other (`consent.ts` is client-only, `gaInitScript.ts` is also server-side).
 * These tests pin that the GA init actually reads the names the controller
 * writes, so renaming one without the other is red.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COOKIE_CONSENT_KEY, CONSENT_COOKIE_NAME } from './consentKeys.ts';
import { CONSENT_RECORD_COOKIE, CONSENT_WORDS_VERSION } from './consentRecord.ts';
import * as consent from './consent.ts';
import { buildGaInitScript } from './gaInitScript.ts';

test('the stored-choice GA init reads the localStorage key and the record cookie the controller writes', () => {
  const script = buildGaInitScript('G-FAKE0000TEST', { consentMode: true, consentFromStoredChoice: true, ownSite: true });
  assert.ok(
    script.includes(`getItem('${COOKIE_CONSENT_KEY}')`),
    'the init must read the same localStorage key consent.ts writes',
  );
  assert.ok(
    script.includes(`${CONSENT_RECORD_COOKIE}=${CONSENT_WORDS_VERSION}[.]a[.]`),
    'the init must read the same record cookie consent.ts writes (DS-CONSENT 7.6)',
  );
  assert.equal(script.includes(`${CONSENT_COOKIE_NAME}=`), false, 'REFUSE: the init no longer reads the vr_consent mirror');
});

test('consent.ts re-exports the same two names, so existing importers are unchanged', () => {
  assert.equal(consent.COOKIE_CONSENT_KEY, COOKIE_CONSENT_KEY);
  assert.equal(consent.CONSENT_COOKIE_NAME, CONSENT_COOKIE_NAME);
});
