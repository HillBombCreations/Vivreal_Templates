/**
 * Release E: TPL-CONSENT-DOMAIN (the accept mirror `vr_consent` crosses to the
 * app) and `vr_vid`, the experiments' visitor id (VR-VID-IN-E, rows TPL-VID-1
 * to 7). Every case runs the REAL consent controller the banner calls
 * (`lib/consent.ts`, the four calls `<SiteConsent>` makes) against the DOM
 * harness in its per-scope cookie mode, where a host-only cookie and a
 * `Domain=.vivreal.io` cookie are two cookies and a delete removes only the
 * scope it names, as in a browser.
 *
 * Each build's gate is computed as the layout computes it,
 * `isVivrealOwnSite(<the build's site id>)`, so a gate that leaves the help
 * build out goes red here, not only in a walk.
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { installDom, type DomHarness, type ScopedCookie } from './__testing__/domHarness.ts';
import {
  COOKIE_CONSENT_ACCEPTED,
  COOKIE_CONSENT_KEY,
  LEGACY_CONSENT_KEYS,
  denyConsent,
  grantConsent,
  resetConsentApplied,
  runConsentMount,
  withdrawConsent,
  type ConsentOptions,
  type VendorScript,
} from './consent.ts';
import { isVivrealOwnSite, VIVREAL_HELP_SITE_ID, VIVREAL_MARKETING_SITE_ID } from './vivrealApex.ts';

// The contract (plan 9.2.14's cookie table), pinned here as this repo's own copy: no test reads another repo.
const VISITOR_ID_COOKIE = 'vr_vid';
const VISITOR_ID_PATTERN = /^[0-9a-f]{32}$/;
const VISITOR_ID_MAX_AGE = 31536000;

const VENDORS: VendorScript[] = [{ domId: 'fake-vendor-a', innerHTML: 'window.__fakeVendorA = true;' }];
const KNOWN = '0123456789abcdef0123456789abcdef';
const CUSTOMER_SITE_ID = '0123456789abcdef01234567';

/** Vivreal's two own builds, as the front door serves them on vivreal.io. */
const BUILDS = [
  { build: 'marketing', siteId: VIVREAL_MARKETING_SITE_ID, path: '/' },
  { build: 'help', siteId: VIVREAL_HELP_SITE_ID, path: '/help' },
] as const;

let dom: DomHarness;

function load(hostname: string, path = '/', protocol = 'https:'): void {
  dom?.restore();
  dom = installDom({ hostname, protocol, path, cookieScopes: true });
  resetConsentApplied();
}

/** A new page on the same origin: same jar and storage, the per-page guard reset. */
function nextPage(path: string): void {
  dom.setUrl(path);
  resetConsentApplied();
}

beforeEach(() => load('vivreal.io'));
afterEach(() => dom.restore());

/** The controller calls `<SiteConsent>` makes, with the gate and options the layout gives a build. */
function controllerFor(siteId: string) {
  const own = isVivrealOwnSite(siteId);
  const opts: ConsentOptions = { ownSite: own };
  return {
    own,
    mount: () => runConsentMount(own, VENDORS, [], opts),
    accept: () => grantConsent(own, VENDORS, [], opts),
    reject: () => denyConsent(own, opts),
    withdraw: () => withdrawConsent(own, () => {}, opts),
  };
}

/** A customer site that connected a Google tag: gated (it asks), never own. */
function customerWithTagsController() {
  const own = isVivrealOwnSite(CUSTOMER_SITE_ID);
  assert.equal(own, false, 'control: an invented customer site id is not one of ours');
  const opts: ConsentOptions = { ownSite: own };
  return {
    mount: () => runConsentMount(true, VENDORS, [], opts),
    accept: () => grantConsent(true, VENDORS, [], opts),
    reject: () => denyConsent(true, opts),
    withdraw: () => withdrawConsent(true, () => {}, opts),
  };
}

const vid = (): ScopedCookie[] => dom.cookieScopes(VISITOR_ID_COOKIE);
const vidWrites = (): string[] => dom.cookieWrites().filter((w) => w.startsWith(`${VISITOR_ID_COOKIE}=`));
const setters = (writes: string[]): string[] => writes.filter((w) => !/Max-Age=0\b/.test(w));
const ATTRS = `; Domain=.vivreal.io; Path=/; Max-Age=${VISITOR_ID_MAX_AGE}; SameSite=Lax; Secure`;

/** Plant a cookie as a browser would hold it (through the harness's own setter). */
function plant(name: string, value: string, domain: boolean): void {
  document.cookie = `${name}=${value}${domain ? '; Domain=.vivreal.io' : ''}; Path=/; Max-Age=600; SameSite=Lax`;
}

test("the module's names are the contract's", async () => {
  const mod = await import('./visitorId.ts');
  assert.equal(mod.VISITOR_ID_COOKIE, VISITOR_ID_COOKIE);
  assert.equal(mod.VISITOR_ID_MAX_AGE, VISITOR_ID_MAX_AGE);
  assert.equal(String(mod.VISITOR_ID_PATTERN), String(VISITOR_ID_PATTERN));
});

// ── TPL-VID-1: Accept on either own build writes one vr_vid, exactly as the contract says ──

for (const { build, siteId, path } of BUILDS) {
  test(`TPL-VID-1 ALLOW: Accept on the ${build} build at https://vivreal.io${path} writes one vr_vid at .vivreal.io`, () => {
    load('vivreal.io', path);
    const c = controllerFor(siteId);
    assert.equal(c.own, true, `control: the ${build} build is one of ours`);
    c.mount();
    c.accept();
    const held = vid();
    assert.equal(held.length, 1, 'one cookie, one scope');
    const [cookie] = held;
    assert.equal(cookie.domain, 'vivreal.io');
    assert.match(cookie.value, VISITOR_ID_PATTERN);
    assert.equal(cookie.raw, `${VISITOR_ID_COOKIE}=${cookie.value}${ATTRS}`, 'exactly the contract attributes');
    assert.doesNotMatch(cookie.raw, /HttpOnly/i);
  });

  test(`TPL-VID-1 REFUSE: no vr_vid on the ${build} build while undecided, after the X, after Reject, or under GPC`, () => {
    load('vivreal.io', path);
    const c = controllerFor(siteId);
    c.mount();
    assert.deepEqual(vid(), [], 'undecided');
    // The X only hides the banner for this page (`setDismissed(true)`), so the next page is undecided again.
    nextPage(path);
    c.mount();
    assert.deepEqual(vid(), [], 'after the X');
    c.reject();
    assert.deepEqual(vid(), [], 'after Reject');
    assert.deepEqual(setters(vidWrites()), [], 'no vr_vid write on any of those pages');
    load('vivreal.io', path);
    dom.setGpc(true);
    c.mount();
    c.accept();
    assert.deepEqual(vid(), [], 'under GPC, even on an Accept');
    assert.deepEqual(setters(vidWrites()), [], 'no vr_vid write under GPC');
    assert.equal(dom.storage.get(COOKIE_CONSENT_KEY), COOKIE_CONSENT_ACCEPTED, 'control: the Accept under GPC was stored');
  });
}

// The X's whole handler: the focus goes to the page and the banner hides for this page. Anything more would be an answer.
const X_ONLY_HIDES = /const onClose = useCallback\(\(\) => \{\s*focusMain\(\);\s*setDismissed\(true\);\s*\}, \[\]\);/;

test('TPL-VID-1: the X calls nothing in the controller (it only hides the banner for this page)', () => {
  const source = fs.readFileSync(new URL('../components/SiteConsent/index.tsx', import.meta.url), 'utf8');
  assert.match(source, /onClick=\{onClose\}\s*aria-label="Close cookie consent"/);
  assert.match(source, X_ONLY_HIDES);
});

test('TPL-VID-1 REFUSE: an X that also answers for the visitor is caught', () => {
  assert.doesNotMatch('const onClose = useCallback(() => { focusMain(); setDismissed(true); setState(denyConsent(gate)); }, []);', X_ONLY_HIDES);
});

test("TPL-VID-1 ALLOW: help's vr_vid is kept by a marketing page's mount, and the reverse", () => {
  for (const [first, second] of [[BUILDS[1], BUILDS[0]], [BUILDS[0], BUILDS[1]]]) {
    load('vivreal.io', first.path);
    controllerFor(first.siteId).mount();
    controllerFor(first.siteId).accept();
    const [written] = vid();
    assert.ok(written, `control: ${first.build}'s Accept wrote one`);
    nextPage(second.path);
    controllerFor(second.siteId).mount();
    assert.deepEqual(vid().map((c) => [c.domain, c.value]), [['vivreal.io', written.value]], `${second.build} keeps ${first.build}'s id`);
    assert.equal(setters(vidWrites()).length, 1, `${second.build}'s mount writes none`);
  }
});

// ── TPL-VID-2: a present id is never replaced ──

test('TPL-VID-2 ALLOW: with vr_vid=<known> in the jar, Accept, a second Accept and a mount leave <known>', () => {
  // An undecided mount deletes it (TPL-VID-4), so the known id is one an accepting visitor holds.
  dom.storage.set(COOKIE_CONSENT_KEY, COOKIE_CONSENT_ACCEPTED);
  plant(VISITOR_ID_COOKIE, KNOWN, true);
  const before = dom.cookieWrites().length;
  const c = controllerFor(VIVREAL_MARKETING_SITE_ID);
  c.mount();
  c.accept();
  nextPage('/pricing');
  c.accept();
  nextPage('/');
  c.mount();
  assert.deepEqual(vid().map((x) => [x.domain, x.value]), [['vivreal.io', KNOWN]]);
  assert.deepEqual(
    dom.cookieWrites().slice(before).filter((w) => w.startsWith(`${VISITOR_ID_COOKIE}=`)),
    [],
    'REFUSE: no write of vr_vid at all while one is present',
  );
});

test('TPL-VID-2 ALLOW: a host-only vr_vid already present is kept too (no second, wider copy)', () => {
  load('vivreal.io');
  dom.storage.set(COOKIE_CONSENT_KEY, COOKIE_CONSENT_ACCEPTED);
  plant(VISITOR_ID_COOKIE, KNOWN, false);
  controllerFor(VIVREAL_MARKETING_SITE_ID).accept();
  assert.deepEqual(vid().map((x) => [x.domain, x.value]), [[null, KNOWN]]);
});

// ── TPL-VID-3: the scope follows the host ──

for (const host of ['localhost', '127.0.0.1', 'mkt.local']) {
  test(`TPL-VID-3 ALLOW: on ${host} the vr_vid cookie is host-only`, () => {
    load(host, '/', 'http:');
    const c = controllerFor(VIVREAL_MARKETING_SITE_ID);
    c.mount();
    c.accept();
    const held = vid();
    assert.equal(held.length, 1);
    assert.equal(held[0].domain, null, 'host-only');
    assert.doesNotMatch(held[0].raw, /Domain=/i);
    assert.doesNotMatch(held[0].raw, /Secure/, 'not Secure on an http page');
    assert.match(held[0].value, VISITOR_ID_PATTERN);
  });
}

for (const host of ['vivreal.io', 'walk-mkt.vivreal.io', 'VIVREAL.IO']) {
  test(`TPL-VID-3 REFUSE: on ${host} no host-only vr_vid line is ever written`, () => {
    load(host);
    const c = controllerFor(VIVREAL_MARKETING_SITE_ID);
    c.mount();
    c.accept();
    const lines = setters(vidWrites());
    assert.equal(lines.length, 1, 'control: one vr_vid line was written');
    for (const line of lines) assert.match(line, /; Domain=\.vivreal\.io;/, `a host-only copy: ${line}`);
    assert.deepEqual(vid().map((x) => x.domain), ['vivreal.io']);
  });
}

// ── TPL-VID-4: deleted in both scopes wherever consent is missing ──

for (const { build, siteId, path } of BUILDS) {
  for (const [label, act] of [
    ['Reject', (c: ReturnType<typeof controllerFor>) => c.reject()],
    ['withdrawal', (c: ReturnType<typeof controllerFor>) => c.withdraw()],
    ['a mount with no stored accept', (c: ReturnType<typeof controllerFor>) => c.mount()],
    [
      'a mount with a stored reject',
      (c: ReturnType<typeof controllerFor>) => {
        dom.storage.set(COOKIE_CONSENT_KEY, 'rejected');
        return c.mount();
      },
    ],
  ] as const) {
    test(`TPL-VID-4: ${label} on the ${build} build deletes vr_vid in both scopes`, () => {
      load('vivreal.io', path);
      plant(VISITOR_ID_COOKIE, KNOWN, true);
      plant(VISITOR_ID_COOKIE, 'fedcba9876543210fedcba9876543210', false);
      assert.equal(vid().length, 2, 'control: both scopes are held');
      act(controllerFor(siteId));
      assert.deepEqual(vid(), [], 'REFUSE: a vr_vid left at either scope');
    });
  }
}

test('TPL-VID-4 control: on localhost the delete writes no Domain the browser would refuse, and still clears it', () => {
  load('localhost', '/', 'http:');
  plant(VISITOR_ID_COOKIE, KNOWN, false);
  controllerFor(VIVREAL_MARKETING_SITE_ID).reject();
  assert.deepEqual(vid(), []);
  assert.ok(vidWrites().every((w) => !/Domain=/.test(w)));
});

// ── TPL-VID-5: never on a customer site ──

for (const host of ['bakery.vivreal.io', 'bakery-a.example.test']) {
  test(`TPL-VID-5 REFUSE: a customer site on ${host} mints nothing on Accept, and never touches Vivreal's vr_vid`, () => {
    load(host);
    plant(VISITOR_ID_COOKIE, KNOWN, host.endsWith('.vivreal.io'));
    const vivrealsBefore = vid();
    // Both shapes a customer site can take: no Google tag (ungated) and a connected one (gated, not own).
    const ungated = controllerFor(CUSTOMER_SITE_ID);
    assert.equal(ungated.own, false);
    for (const c of [ungated, customerWithTagsController()]) {
      c.mount();
      c.accept();
      nextPage('/menu');
      c.accept();
      c.reject();
      c.withdraw();
      c.mount();
    }
    assert.deepEqual(vidWrites(), [`${VISITOR_ID_COOKIE}=${KNOWN}${host.endsWith('.vivreal.io') ? '; Domain=.vivreal.io' : ''}; Path=/; Max-Age=600; SameSite=Lax`], 'only the planted line: no write, no delete');
    assert.deepEqual(vid(), vivrealsBefore);
    assert.equal(dom.storage.get(COOKIE_CONSENT_KEY), undefined, 'control: the gated customer site stored its own choice and cleared it');
  });
}

test('TPL-VID-5 REFUSE: a customer site with no vr_vid in the jar still mints none on Accept', () => {
  load('bakery.vivreal.io');
  const c = customerWithTagsController();
  c.mount();
  c.accept();
  assert.equal(dom.storage.get(COOKIE_CONSENT_KEY), COOKIE_CONSENT_ACCEPTED, 'control: the Accept was taken');
  assert.deepEqual(vid(), []);
});

// ── TPL-VID-7: a stored accept from before (OQ-E38, "New Accepts only") ──

test('TPL-VID-7 ALLOW: a stored accept from before mounts with no banner, its vendors restored, and no vr_vid', () => {
  dom.storage.set('cookie_consent_v2', 'accepted');
  plant('vr_consent', 'accepted', false); // the host-only mirror today's code wrote
  const state = controllerFor(VIVREAL_MARKETING_SITE_ID).mount();
  assert.equal(state.showBanner, false, 'REFUSE: the banner shown to a stored accept');
  assert.equal(state.vendorsAllowed, true);
  assert.deepEqual(dom.scripts().map((s) => s.id).filter(Boolean), ['fake-vendor-a'], 'vendors restored as today');
  assert.deepEqual(vid(), [], 'REFUSE: a mount that sets vr_vid');
  assert.deepEqual(setters(vidWrites()), []);
});

test('TPL-VID-7 ALLOW: after a withdrawal, a later Accept press sets one', () => {
  dom.storage.set('cookie_consent_v2', 'accepted');
  const c = controllerFor(VIVREAL_MARKETING_SITE_ID);
  c.mount();
  assert.deepEqual(vid(), [], 'control: none from the stored accept');
  c.withdraw();
  nextPage('/');
  assert.equal(c.mount().showBanner, true, 'asked again after the withdrawal');
  c.accept();
  assert.equal(vid().length, 1);
  assert.match(vid()[0].value, VISITOR_ID_PATTERN);
});

test('TPL-VID-7 REFUSE: the consent key stays cookie_consent_v2, so no visitor is asked again', () => {
  assert.equal(COOKIE_CONSENT_KEY, 'cookie_consent_v2');
  assert.equal(LEGACY_CONSENT_KEYS.includes('cookie_consent_v2'), false, 'v2 is never removed as a legacy key');
  dom.storage.set('cookie_consent_v2', 'accepted');
  controllerFor(VIVREAL_HELP_SITE_ID).mount();
  assert.equal(dom.storage.get('cookie_consent_v2'), 'accepted', 'the stored accept is untouched');
});

// ── TPL-CONSENT-DOMAIN: the accept mirror crosses to the app on vivreal.io ──

const consentScopes = () => dom.cookieScopes('vr_consent');

for (const { build, siteId, path } of BUILDS) {
  test(`TPL-CONSENT-DOMAIN ALLOW: on walk-mkt.vivreal.io the ${build} build's vr_consent reads .vivreal.io, and replaces a host-only copy`, () => {
    load('walk-mkt.vivreal.io', path);
    plant('vr_consent', 'accepted', false); // as an earlier release left it
    const c = controllerFor(siteId);
    c.accept();
    assert.deepEqual(consentScopes().map((x) => [x.domain, x.value]), [['vivreal.io', 'accepted']]);
    assert.match(consentScopes()[0].raw, /^vr_consent=accepted; Domain=\.vivreal\.io; Path=\/; Max-Age=15552000; SameSite=Lax; Secure$/);
    nextPage(path);
    c.mount();
    assert.deepEqual(consentScopes().map((x) => x.domain), ['vivreal.io'], 'the mount keeps it wide');
    c.withdraw();
    assert.deepEqual(consentScopes(), [], 'withdrawal deletes both scopes');
  });
}

test('TPL-CONSENT-DOMAIN REFUSE: the marketing build on a host outside vivreal.io keeps a host-only vr_consent', () => {
  for (const host of ['localhost', 'mkt.local', 'main.d000000000000.amplifyapp.test']) {
    load(host, '/', 'http:');
    controllerFor(VIVREAL_MARKETING_SITE_ID).accept();
    assert.deepEqual(consentScopes().map((x) => x.domain), [null], host);
    assert.ok(dom.cookieWrites().every((w) => !/Domain=/.test(w)), `${host}: no Domain anywhere`);
  }
});

test("TPL-CONSENT-DOMAIN REFUSE: a customer site, on a *.vivreal.io name too, keeps a host-only vr_consent and never deletes Vivreal's", () => {
  for (const host of ['bakery.vivreal.io', 'bakery-a.example.test']) {
    load(host);
    if (host.endsWith('.vivreal.io')) plant('vr_consent', 'accepted', true); // Vivreal's own, from vivreal.io
    const planted = dom.cookieWrites().length;
    const c = customerWithTagsController();
    c.accept();
    const own = consentScopes().filter((x) => x.domain === null);
    assert.deepEqual(own.map((x) => x.value), ['accepted'], `${host}: the customer's mirror is host-only`);
    c.reject();
    c.withdraw();
    c.mount();
    const customerWrites = dom.cookieWrites().slice(planted).filter((w) => w.startsWith('vr_consent='));
    assert.ok(customerWrites.length >= 4, `control: ${host}: the customer site wrote and deleted its mirror`);
    assert.ok(customerWrites.every((w) => !/Domain=/.test(w)), `${host}: no vr_consent write or delete names a Domain`);
    assert.deepEqual(
      consentScopes().map((x) => x.domain),
      host.endsWith('.vivreal.io') ? ['vivreal.io'] : [],
      `${host}: the customer's own copy is gone, Vivreal's is untouched`,
    );
  }
});

test('TPL-CONSENT-DOMAIN: Reject and a mount with no stored accept on an own build delete vr_consent in both scopes', () => {
  for (const act of ['reject', 'mount'] as const) {
    load('vivreal.io');
    plant('vr_consent', 'accepted', true);
    plant('vr_consent', 'accepted', false);
    assert.equal(consentScopes().length, 2, 'control: both scopes held');
    controllerFor(VIVREAL_MARKETING_SITE_ID)[act]();
    assert.deepEqual(consentScopes(), [], act);
  }
});
