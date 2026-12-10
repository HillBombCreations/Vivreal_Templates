/**
 * The vivreal.io consent controller (G13 / change item C2).
 *
 * PORTED, not invented: `Vivreal_SSR_Landing/src/components/CookieConsent` +
 * the grant/restore paths in its `Providers` are the reference implementation
 * (defect D3 was fixed there first, deliberately, so this stays a port). What
 * is NEW here and owned by C2: the fleet gate, the withdrawal control, and
 * vendor dispatch.
 *
 * Four responsibilities, and they are not separable:
 *
 *  1. CAPTURE a choice from the banner.
 *  2. RESTORE it on every subsequent mount. This is a correctness requirement,
 *     not polish. On the live site a returning visitor who accepted previously
 *     gets no banner, so `onAccept` never fires, so GA4 stays in
 *     `analytics_storage:'denied'` forever and no vendor is ever injected.
 *  3. WITHDRAW it. GDPR requires withdrawal to be as easy as giving consent,
 *     and `/privacy` cannot describe a control that does not exist.
 *  4. Be the ONLY injection point for the C9 registry vendors. GA4 has a
 *     consent API, but on Vivreal's own site it is no longer loaded denied
 *     either (owner decision 2026-10-12): it is injected here on accept, like
 *     Clarity, so "not loaded" is the gate for both (`lib/gaConsentLoad.ts`).
 *
 * React-free on purpose: Templates' test runner (`node --test` with type
 * stripping) cannot compile JSX, so all behaviour lives here and
 * <SiteConsent> is a rendering shell. See `__testing__/domHarness.ts`.
 *
 * FLEET POSTURE, CORRECTED. This block used to claim the module was
 * "behaviourally inert on every customer site" because the gate was the
 * vivreal.io apex. It was not, and the claim was false for most of the fleet: a
 * customer with no purchased domain is served from a SUBDOMAIN of vivreal.io,
 * which the apex predicate matched. Vivreal's banner rendered on customer
 * sites, offering Vivreal's copy and linking to `/privacy` on the customer's
 * own domain, which is the customer's policy and does not mention these
 * cookies. Measured in a browser on the deployed fleet, 2026-09-22.
 *
 * The gate is now the SITE ID, resolved once on the server and passed in as
 * `vivrealOwnSite`. `resolveConsentState(false)` returns `gated: false` and
 * every other entry point short-circuits on the same argument, so the module IS
 * now inert on every customer site, including on a vivreal.io subdomain. The
 * argument is required, so omitting it is a type error rather than a silent
 * fail-open. See `lib/vivrealApex.ts`.
 *
 * Design: docs/projects/vivreal-io-relaunch/DESIGN-G12-G14-INSTRUMENTATION.md
 */

import { acceptAttribution, rejectAttribution, withdrawAttribution } from './attributionCapture.ts';
import { COOKIE_CONSENT_KEY, CONSENT_COOKIE_NAME } from './consentKeys.ts';
import { deleteVisitorId, mintVisitorId, vivrealCookieDomainAttr } from './visitorId.ts';

// Defined in the leaf `consentKeys.ts` so the GA init (also server-loaded) can
// read them without importing this client module; re-exported so every
// existing importer is unchanged.
export { COOKIE_CONSENT_KEY, CONSENT_COOKIE_NAME };

/**
 * The stored choice. v2 since 2026-10-12: an accept given under the old banner
 * wording (which described a visitor-identification service) is not consent to
 * the current one, so every visitor is asked again. The v1 key is ignored and
 * removed on the first mount (`LEGACY_CONSENT_KEYS`). The key itself,
 * `COOKIE_CONSENT_KEY`, lives in `consentKeys.ts`.
 */
/** Earlier keys, never read as consent, removed on mount. */
export const LEGACY_CONSENT_KEYS: readonly string[] = Object.freeze(['cookie_consent_v1']);

/**
 * A cookie mirror of an ACCEPT, so the server can tell (the choice itself
 * lives in localStorage, which a request does not carry). Set only on accept,
 * deleted on reject, withdrawal and any mount without a stored accept. The two
 * lead routes attach `vr_attr` only when it reads `accepted`
 * (`lib/leadAttribution.ts`). Recording a consent choice is strictly
 * necessary, and this one exists only for a visitor who accepted. Its name,
 * `CONSENT_COOKIE_NAME`, lives in `consentKeys.ts`.
 *
 * Release E (TPL-CONSENT-DOMAIN): on Vivreal's own sites served on vivreal.io
 * or a subdomain of it, the mirror carries `Domain=.vivreal.io`, so the choice
 * crosses to the app on app.vivreal.io, the same host rule `vr_attr` uses. On
 * any other host it stays host-only, and on a customer's site it is host-only
 * whatever the host, a `*.vivreal.io` name included: a customer's site never
 * writes or deletes a cookie wider than itself.
 */
const CONSENT_COOKIE_MAX_AGE = 180 * 24 * 60 * 60;

function writeConsentCookie(accepted: boolean, ownSite: boolean): void {
  if (typeof document === 'undefined') return;
  try {
    const secure = typeof window !== 'undefined' && window.location?.protocol === 'https:' ? '; Secure' : '';
    const domain = ownSite ? vivrealCookieDomainAttr() : '';
    const expired = `${CONSENT_COOKIE_NAME}=; Path=/; Max-Age=0; SameSite=Lax`;
    if (accepted) {
      // A host-only copy an earlier release wrote would sit beside the wide one: drop it first.
      if (domain) document.cookie = expired;
      document.cookie = `${CONSENT_COOKIE_NAME}=${COOKIE_CONSENT_ACCEPTED}${domain}; Path=/; Max-Age=${CONSENT_COOKIE_MAX_AGE}; SameSite=Lax${secure}`;
      return;
    }
    document.cookie = expired;
    if (domain) document.cookie = `${expired}${domain}`;
  } catch {
    // Cookies blocked: the server sees no accept, so no attribution is attached. Fail-closed.
  }
}

function removeLegacyConsentKeys(): void {
  if (typeof localStorage === 'undefined') return;
  for (const key of LEGACY_CONSENT_KEYS) {
    try {
      localStorage.removeItem(key);
    } catch {
      // Storage blocked: the legacy key is never read anyway.
    }
  }
}

/**
 * The ONLY stored value that means "this visitor granted consent". Strict
 * equality against it on every read: a stored 'rejected', an empty string, a
 * legacy value, or anything else another script on this origin wrote to the
 * key is NOT consent and must fall through to the denied default.
 */
export const COOKIE_CONSENT_ACCEPTED = 'accepted';
export const COOKIE_CONSENT_REJECTED = 'rejected';

export type ConsentChoice = typeof COOKIE_CONSENT_ACCEPTED | typeof COOKIE_CONSENT_REJECTED;

/**
 * Owner ideas T6 (D20): the first argument of every entry point below is the
 * GATE, "does this site ask its visitors first". It was only ever Vivreal's
 * own site; a customer site that connected a Google tag now asks too
 * (`lib/adsTag.ts`, `customerConsentTags`). `ownSite: false` keeps everything
 * that is Vivreal's own business off a customer site whatever the visitor
 * chooses: the registry vendors (Clarity), the `vr_attr` first touch, and the
 * `cookie_consent_*` measurement events. Absent means own site, so every
 * existing call reads exactly as before.
 */
export interface ConsentOptions {
  ownSite?: boolean;
}

/**
 * One third-party tag, already resolved to a hard-coded snippet. The consent
 * controller never sees a URL or a provider name — C9's registry
 * (`lib/vendorTags.ts`) does the validating and hands over an inert
 * `{ domId, innerHTML }` pair. Keeping this type free of provider identity is
 * what stops the controller from becoming a second place vendors can be added.
 */
export interface VendorScript {
  /** Stable DOM id, so a double-apply cannot double-inject. */
  domId: string;
  /** The vendor's snippet body — hard-coded in Templates source, never config. */
  innerHTML: string;
  /**
   * An external loader URL, built in Templates source from a validated id
   * (GA's `gtag.js`, `lib/gaConsentLoad.ts`). Absent for inline snippets.
   */
  src?: string;
}

export interface ConsentState {
  /**
   * Is this SITE under Vivreal's consent regime at all? True only for the site
   * ids Vivreal owns, so false on every customer site whatever its host.
   */
  gated: boolean;
  /** The stored choice, or null when the visitor has not decided. */
  choice: ConsentChoice | null;
  /** Global Privacy Control — a standing refusal. */
  gpc: boolean;
  /** Show the banner? Only on a Vivreal site, and only while undecided. */
  showBanner: boolean;
  /** Show the persistent withdrawal affordance? Only once a choice exists. */
  showWithdraw: boolean;
  /** May the registry vendors run right now? */
  vendorsAllowed: boolean;
}

const DENIED_STATE: ConsentState = {
  gated: false,
  choice: null,
  gpc: false,
  showBanner: false,
  showWithdraw: false,
  vendorsAllowed: false,
};

/**
 * Read the stored choice. Storage can throw outright (Safari private mode,
 * hardened browser settings); we cannot read a prior choice then, so we must
 * not assume one — the visitor stays in the denied default, exactly like a
 * first-time visitor.
 */
export function readStoredConsentChoice(): ConsentChoice | null {
  if (typeof localStorage === 'undefined') return null;
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(COOKIE_CONSENT_KEY);
  } catch {
    return null;
  }
  if (stored === COOKIE_CONSENT_ACCEPTED) return COOKIE_CONSENT_ACCEPTED;
  if (stored === COOKIE_CONSENT_REJECTED) return COOKIE_CONSENT_REJECTED;
  return null;
}

function writeStoredConsentChoice(choice: ConsentChoice, ownSite: boolean): void {
  writeConsentCookie(choice === COOKIE_CONSENT_ACCEPTED, ownSite);
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(COOKIE_CONSENT_KEY, choice);
  } catch {
    /* storage blocked — the in-page effect below still applies for this visit */
  }
}

function clearStoredConsentChoice(ownSite: boolean): void {
  writeConsentCookie(false, ownSite);
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(COOKIE_CONSENT_KEY);
  } catch {
    /* storage blocked — nothing to clear */
  }
}

/**
 * Global Privacy Control (CCPA/CPRA universal opt-out). `attribution.ts` honours
 * it for the first-party cookie; C2 extends it to the third-party vendors, which
 * are the higher exposure.
 */
export function isGpcEnabled(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl === true;
}

/**
 * The whole state machine, as one pure-ish read. On any site that is not
 * Vivreal's own it returns the inert state and NOTHING downstream renders or
 * fires.
 *
 * Deliberate: GPC does NOT suppress the banner. The design's uniform-posture
 * decision (Open Question 4, closed by 9) is that everyone sees it, and a GPC
 * visitor who actively clicks Accept still gets GA4's `analytics_storage`
 * upgrade — a first-party measurement signal they affirmatively asked for.
 * What GPC categorically suppresses is `vr_attr` (in attribution.ts's own
 * unconditional early return), every registry VENDOR (`vendorsAllowed`
 * below), and Google's ad signals (`ad_storage`, `ad_user_data`,
 * `ad_personalization` stay denied in both the GA init default and the
 * update), which are the person-level, third-party and sharing exposures.
 */
export function resolveConsentState(vivrealOwnSite: boolean): ConsentState {
  if (!vivrealOwnSite) return DENIED_STATE;

  const choice = readStoredConsentChoice();
  const gpc = isGpcEnabled();

  return {
    gated: true,
    choice,
    gpc,
    showBanner: choice === null,
    showWithdraw: choice !== null,
    vendorsAllowed: choice === COOKIE_CONSENT_ACCEPTED && !gpc,
  };
}

/**
 * Idempotence guard for the granted state, mirroring the upstream
 * `consentAppliedRef`. `injectVendorScript` has its own DOM-id guard, but the
 * gtag consent update does not — and React StrictMode invokes mount effects
 * twice in development, so the two paths (click and restore) must not be able
 * to double-apply within one page lifetime.
 */
let consentApplied = false;

/** Reset the per-page-load guard. Used by withdrawal and by the unit tests. */
export function resetConsentApplied(): void {
  consentApplied = false;
}

/**
 * Inject one already-validated vendor snippet. Mirrors the upstream Clarity
 * injector: body set BEFORE insertion, so the inline script executes on append.
 * Guarded on its DOM id so a re-apply is a no-op.
 */
export function injectVendorScript(vendor: VendorScript): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(vendor.domId)) return;
  const script = document.createElement('script');
  script.id = vendor.domId;
  script.type = 'text/javascript';
  if (vendor.src) {
    script.async = true;
    script.src = vendor.src;
  }
  if (vendor.innerHTML) script.innerHTML = vendor.innerHTML;
  document.head.appendChild(script);
}

/**
 * The single place consented behaviour is turned on — used by BOTH the banner
 * click and the return-visit restore. If these two ever diverge, D3 is back.
 *
 * No `cookie_consent_accept` event here: that event measures the ACT of
 * choosing, which only happens on the click path. Firing it on every return
 * visit would inflate the accept count.
 */
export function applyConsentedState(vendors: readonly VendorScript[] = [], ga: readonly VendorScript[] = []): void {
  if (consentApplied) return;
  consentApplied = true;

  // Google Analytics loads HERE and nowhere else on Vivreal's own site
  // (`lib/gaConsentLoad.ts`). Before a choice, or after a reject, it never
  // loads. Its init sets the consent default from the STORED choice before
  // `config` (`gaInitScript.ts`, `consentFromStoredChoice`), so the first
  // page_view already goes out granted; the choice is stored before this runs
  // on both the click and the restore path. The update below is the fallback
  // for a browser where the init could not read the stored choice (storage and
  // cookies blocked): there the first hit is denied and later hits granted.
  //
  // `ad_storage` and `ad_user_data` are granted alongside `analytics_storage`
  // because Vivreal runs its own paid Google Ads landing on vivreal.io: both
  // are Consent Mode v2's requirement for Google to persist the click id
  // (`gclid`) in the `_gcl` cookie across the session and attribute a later
  // signup to the ad. Without them GA4 falls back to Direct and Google Ads
  // reports zero conversions. Customer sites that opt into consent mode keep
  // their fixed denied default byte for byte; only Vivreal's own init reads
  // the stored choice. `ad_personalization` is stated as DENIED, never
  // granted: it governs building a personalized/remarketing ad profile, a
  // separate and more sensitive decision not taken here (basic consent mode).
  //
  // Under Global Privacy Control the ad signals stay DENIED even on an accept
  // (owner approved 2026-10-26): GPC opts out of sharing, and a cookie Accept
  // is not a sharing opt-in. Analytics is still granted. The init default
  // applies the same rule (`gaInitScript.ts`).
  for (const script of ga) injectVendorScript(script);
  if (typeof window !== 'undefined') {
    const ads = isGpcEnabled() ? 'denied' : 'granted';
    window.gtag?.('consent', 'update', {
      analytics_storage: 'granted',
      ad_storage: ads,
      ad_user_data: ads,
      ad_personalization: 'denied',
    });
  }

  // GPC is a standing refusal for third parties even when a stored 'accepted'
  // exists — checked HERE rather than by the caller so no future call site can
  // forget it.
  if (isGpcEnabled()) return;
  for (const vendor of vendors) injectVendorScript(vendor);
}

/**
 * Mount-time entry point. Restores a stored acceptance WITHOUT any banner
 * interaction, which is the entire point of C2-AC1 — this function must fail
 * against a click-only implementation.
 */
export function runConsentMount(
  vivrealOwnSite: boolean,
  vendors: readonly VendorScript[] = [],
  ga: readonly VendorScript[] = [],
  opts: ConsentOptions = {},
): ConsentState {
  const state = resolveConsentState(vivrealOwnSite);
  if (!state.gated) return state;
  const ownSite = opts.ownSite ?? true;
  removeLegacyConsentKeys();
  // Keep the server-side mirror in step with the stored choice on every page.
  writeConsentCookie(state.choice === COOKIE_CONSENT_ACCEPTED, ownSite);
  if (state.choice === COOKIE_CONSENT_ACCEPTED) {
    // A stored accept keeps what it turned on, and mints no `vr_vid`: only an Accept pressed under
    // the sentence that names it does (owner answer, 2026-12-10, "New Accepts only").
    applyConsentedState(ownSite ? vendors : [], ga);
  } else {
    deleteVisitorId(ownSite);
  }
  return state;
}

/** Banner "Accept": store, apply, and measure the act of choosing. */
export function grantConsent(
  vivrealOwnSite: boolean,
  vendors: readonly VendorScript[] = [],
  ga: readonly VendorScript[] = [],
  opts: ConsentOptions = {},
): ConsentState {
  if (!vivrealOwnSite) return DENIED_STATE;
  const ownSite = opts.ownSite ?? true;
  writeStoredConsentChoice(COOKIE_CONSENT_ACCEPTED, ownSite);
  applyConsentedState(ownSite ? vendors : [], ga);
  // `vr_attr` is written only now, from the landing page held since the first visit.
  acceptAttribution(ownSite);
  // So is `vr_vid`, the experiments' visitor id, kept when one is already there (lib/visitorId.ts).
  mintVisitorId(ownSite);
  if (ownSite && typeof window !== 'undefined') {
    window.gtag?.('event', 'cookie_consent_accept', { event_category: 'Privacy' });
  }
  return resolveConsentState(vivrealOwnSite);
}

/** Banner "Reject": store the refusal. Nothing is injected, nothing upgrades. */
export function denyConsent(vivrealOwnSite: boolean, opts: ConsentOptions = {}): ConsentState {
  if (!vivrealOwnSite) return DENIED_STATE;
  const ownSite = opts.ownSite ?? true;
  writeStoredConsentChoice(COOKIE_CONSENT_REJECTED, ownSite);
  rejectAttribution(ownSite);
  deleteVisitorId(ownSite);
  if (ownSite && typeof window !== 'undefined') {
    window.gtag?.('event', 'cookie_consent_reject', { event_category: 'Privacy' });
  }
  return resolveConsentState(vivrealOwnSite);
}

/**
 * Withdraw a previously given consent.
 *
 * HONEST LIMITATION, and `/privacy` must state it rather than overclaim: an
 * already-executing third-party script cannot be un-injected from a live page.
 * What withdrawal actually does is record the withdrawal, downgrade GA4's
 * consent signal immediately, stop injecting on every subsequent page load, and
 * reload the current page so the withdrawal takes effect now rather than on the
 * next navigation.
 *
 * @param reload injected for testability; defaults to a real page reload.
 */
export function withdrawConsent(vivrealOwnSite: boolean, reload?: () => void, opts: ConsentOptions = {}): ConsentState {
  if (!vivrealOwnSite) return DENIED_STATE;
  const ownSite = opts.ownSite ?? true;
  clearStoredConsentChoice(ownSite);
  resetConsentApplied();
  withdrawAttribution(ownSite);
  deleteVisitorId(ownSite);
  if (typeof window !== 'undefined') {
    // Downgrade every signal the accept path granted, so withdrawal is complete
    // on the current page before the reload. `ad_personalization` was never
    // granted, so it is not named here.
    window.gtag?.('consent', 'update', {
      analytics_storage: 'denied',
      ad_storage: 'denied',
      ad_user_data: 'denied',
    });
    if (ownSite) window.gtag?.('event', 'cookie_consent_withdraw', { event_category: 'Privacy' });
  }
  const doReload =
    reload ?? (() => (typeof window !== 'undefined' ? window.location.reload() : undefined));
  doReload();
  return resolveConsentState(vivrealOwnSite);
}
