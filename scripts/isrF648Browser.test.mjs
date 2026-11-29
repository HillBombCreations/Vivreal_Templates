/**
 * F648 T-4 and T-5's build leg (release D; review pass 1 B2): the ISR build
 * check's verdicts and the browser reader's pure parts, fed planted inputs, so
 * a PASS can fail. Namespace imports, exports asserted first.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as check from './isr-build-check.mjs';
import * as browser from './browser-console.mjs';

const FIELD = '<div data-search-lede-field=""><input value="loaf"/></div>';
const faq = { status: 200, body: `${FIELD} First loaf` };
const heldHelp = { path: '/help?q=loaf', status: 200, body: '<h1>Help</h1> First loaf' };
const openHelp = { path: '/help?q=loaf', status: 200, body: `${FIELD} First loaf` };

test('T-5 ALLOW: gate on, the re-typed /help shows its results with no field while /faq keeps it; gate off, /help keeps it', () => {
  assert.equal(typeof check.checkRetypedSearchPage, 'function', 'checkRetypedSearchPage is exported');
  assert.deepEqual(check.checkRetypedSearchPage([{ path: '/help?q=loaf', status: 200, body: 'Help desk' }, heldHelp], faq, { gateOn: true }), []);
  assert.deepEqual(check.checkRetypedSearchPage([openHelp], faq, { gateOn: false }), []);
});

test('T-5 REFUSE: a field after the re-type with the gate on fails; /faq without the field fails; no results fails', () => {
  assert.equal(typeof check.checkRetypedSearchPage, 'function', 'checkRetypedSearchPage is exported');
  assert.match(check.checkRetypedSearchPage([openHelp], faq, { gateOn: true }).join(' '), /offers a search field/);
  assert.match(check.checkRetypedSearchPage([heldHelp], { status: 200, body: 'First loaf' }, { gateOn: true }).join(' '), /cannot see the mark/);
  assert.match(check.checkRetypedSearchPage([{ path: '/help?q=loaf', status: 200, body: 'Help desk' }], faq, { gateOn: true }).join(' '), /never showed the search results/);
});

const clean = (url, width) => ({ url, width, lines: ['[HMR] ok'], planted: false, loaded: true });
const caught = { url: '/about', width: 390, lines: ['Uncaught Error: Minified React error #418; visit https://react.dev/errors/418'], planted: true, loaded: true, control: true };

test('T-4 ALLOW: held pages log no hydration error and the planted control is caught', () => {
  assert.equal(typeof check.checkHydration, 'function', 'checkHydration is exported');
  assert.deepEqual(check.checkHydration([clean('/about', 390), clean('/help?q=loaf', 1440), caught]), []);
});

test('T-4 REFUSE: a page that logs #418 fails; a blind or unplanted control fails the check', () => {
  assert.equal(typeof check.checkHydration, 'function', 'checkHydration is exported');
  assert.match(check.checkHydration([{ ...clean('/about', 390), lines: ['Warning: Text content did not match. Server: "a" Client: "b" (hydration)'] }, caught]).join(' '), /logged a hydration error/);
  assert.match(check.checkHydration([clean('/about', 390), { ...caught, lines: [] }]).join(' '), /blind/);
  assert.match(check.checkHydration([clean('/about', 390), { ...caught, planted: false }]).join(' '), /could not plant/);
  assert.match(check.checkHydration([clean('/about', 390)]).join(' '), /no planted control/);
});

test('the reader: the pattern, the planted word, and the browser search', () => {
  assert.deepEqual(browser.hydrationErrors(['ok', 'Minified React error #423', 'Hydration failed because', 'error #4180']), ['Minified React error #423', 'Hydration failed because', 'error #4180']);
  assert.equal(browser.plantMismatch('<head><title>Fixture Bakery</title></head><body><a>Fixture Bakery</a></body>', 'Fixture Bakery'), '<head><title>Fixture Bakery</title></head><body><a>Fixture Bakery planted</a></body>', 'body text only, the head untouched');
  assert.equal(browser.plantMismatch('<body><a>Other</a></body>', 'Fixture Bakery'), null);
  assert.equal(browser.findBrowser({ CHROME_PATH: '/x/chrome' }, (p) => p === '/x/chrome', '/home/u'), '/x/chrome');
  assert.equal(browser.findBrowser({}, () => false, '/home/u'), null, 'none found: null, which the check reports as a failure');
});
