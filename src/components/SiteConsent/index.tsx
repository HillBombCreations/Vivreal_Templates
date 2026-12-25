'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import Link from 'next/link';
import {
  runConsentMount,
  runConsentVisible,
  grantConsent,
  denyConsent,
  withdrawConsent,
  type ConsentState,
  type VendorScript,
} from '@/lib/consent';
import { resolveVendorScripts, type AdditionalVendorConfig } from '@/lib/vendorTags';
import { resolveConsentGaScripts, type ConsentGaConfig } from '@/lib/gaConsentLoad';
import {
  configureAdsConversions,
  readAdsConfig,
  resolveCustomerConsentScripts,
  type CustomerConsentTags,
  type GoogleTagConfig,
} from '@/lib/adsTag';
import { consentBannerSentences } from '@hillbombcreations/site-renderer';
import { focusMain } from '@/lib/focusMain';
import { bannerPolicySentence } from './bannerPolicy';
import { keepNoticeRoom } from './noticeRoom';

/**
 * The vivreal.io cookie-consent surface (G13 / C2) — banner + persistent
 * withdrawal control.
 *
 * A RENDERING SHELL ONLY. Every decision (apex gate, stored-choice restore,
 * GPC, vendor injection, withdrawal) lives in `lib/consent.ts`, which is
 * React-free so it can be unit-tested under `node --test`. If logic starts
 * accumulating here it becomes untestable in this repo — keep it out.
 *
 * FLEET POSTURE, CORRECTED. This block used to end "NOTHING enters a customer
 * site's DOM", and it was wrong. The gate it described was the vivreal.io apex,
 * and a customer site with no purchased domain is served from a subdomain of
 * vivreal.io, which that predicate matched. So the banner below DID render on
 * customer sites, with Vivreal's copy, a Vivreal cookie explanation, and a
 * Privacy Policy link resolving to the customer's own `/privacy` page, which
 * describes none of it. Confirmed in a browser on `windward-house.vivreal.io`
 * on 2026-09-22.
 *
 * The gate is now the site id. `vivrealOwnSite` is resolved once in the server
 * layout by `isVivrealOwnSite(currentSiteId())` and passed in, because a
 * client component cannot read a server-only env var. It is false on every
 * customer site regardless of host, so `state.gated` is false, both branches
 * below render `null`, and nothing enters a customer site's DOM.
 *
 * SSR: initial state is inert, so the server renders nothing and the first
 * client paint matches it. The banner appears only after the mount effect
 * reads `localStorage`, which does not exist on the server — there is nothing
 * for hydration to mismatch on.
 *
 * Motion: no transitions or animations, so `prefers-reduced-motion` needs no
 * special case.
 */

const INERT: ConsentState = {
  gated: false,
  choice: null,
  gpc: false,
  showBanner: false,
  showWithdraw: false,
  vendorsAllowed: false,
};

export default function SiteConsent({
  vivrealOwnSite,
  customerTags,
  additional,
  analytics,
  privacyHref,
}: {
  /**
   * `isVivrealOwnSite(currentSiteId())` from the root layout. Required, so
   * a mount that forgets it does not compile, and a mount that passes false
   * renders nothing.
   */
  vivrealOwnSite: boolean;
  /**
   * `siteData.analytics.additional` verbatim. Resolved to injectable snippets
   * HERE rather than on the server because this component is the consent
   * controller's only mount, one source of truth for "may these run", which is
   * exactly what the live app's D3 defect lacked. Resolving is pure and says
   * nothing about whether a snippet may RUN; `vivrealOwnSite` decides that.
   */
  additional?: AdditionalVendorConfig[];
  /**
   * `siteData.analytics` (provider and tracking id). On Vivreal's own site the
   * layout renders no GA tag; GA loads from here on accept only
   * (`lib/gaConsentLoad.ts`).
   */
  analytics?: (ConsentGaConfig & GoogleTagConfig) | null;
  /**
   * Owner ideas T6 (D20): on a CUSTOMER site that connected a Google tag,
   * `customerConsentTags(siteData.analytics)` from the root layout; null or
   * absent everywhere else. Non-null turns the gate on for that site, with
   * the renderer's `CONSENT_COPY` words (the ones the owner saw in the app),
   * and nothing of Vivreal's own (Clarity, `vr_attr`) ever runs there.
   */
  customerTags?: CustomerConsentTags | null;
  /**
   * The policy the banner links, resolved once by the root layout with
   * `resolveBannerPrivacyHref`: the site's stored policy page, else on
   * Vivreal's own sites `https://vivreal.io/privacy`. Absent drops the
   * banner's "See our Privacy Policy." sentence instead of linking to a 404.
   * See ./bannerPolicy.ts.
   */
  privacyHref?: string;
}) {
  const [state, setState] = useState<ConsentState>(INERT);
  // The gate: Vivreal's own site, or a customer site that connected a Google tag.
  const gate = vivrealOwnSite || customerTags != null;
  const opts = useMemo(() => ({ ownSite: vivrealOwnSite }), [vivrealOwnSite]);
  // Fail-closed inside: an unknown provider or a non-matching id yields
  // nothing. Resolving is pure. What stops a resolved snippet ever reaching a
  // customer site is `vivrealOwnSite`, threaded into every controller call
  // below, not anything this line does.
  const vendors: VendorScript[] = useMemo(
    () => (vivrealOwnSite ? resolveVendorScripts(additional) : []),
    [vivrealOwnSite, additional],
  );
  const ga: VendorScript[] = useMemo(
    () => (vivrealOwnSite ? resolveConsentGaScripts(analytics, { ownSite: true }) : resolveCustomerConsentScripts(analytics)),
    [vivrealOwnSite, analytics],
  );
  // A visitor who dismisses with the X has not decided; hide the banner for
  // this page view without storing anything, so the next load asks again.
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    // Restore-on-mount. This is the D3 fix: a returning visitor who accepted
    // previously never sees the banner, so the ONLY path that can upgrade GA4
    // and inject the registry vendors for them is right here.
    // Ads conversions (customer sites only) fire later, from a result, and
    // only after an Accept; see lib/adsTag.ts `fireAdsConversion`.
    configureAdsConversions(!vivrealOwnSite && customerTags ? readAdsConfig(analytics) : null);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the stored choice lives in the browser; restoring it on mount is the D3 fix (F102: react-hooks 7)
    setState(runConsentMount(gate, vendors, ga, opts));
    // `vendors` and `vivrealOwnSite` are both derived from server-rendered
    // props and are stable for the page's lifetime; re-running this effect
    // would re-enter the grant path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // DS-CONSENT VISIBLE (7.2), own sites only: a choice made on another
    // Vivreal host (the app, in another tab) is taken when this page is shown
    // again. No change does nothing; leaving an accept reloads, as a
    // withdrawal does; becoming an accept applies in place. A page restored
    // from the back-forward cache is shown again too.
    if (!vivrealOwnSite) return undefined;
    const onShown = () => {
      if (document.visibilityState !== 'visible') return;
      const next = runConsentVisible(gate, vendors, ga, opts);
      if (next !== null) setState(next);
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) onShown();
    };
    document.addEventListener('visibilitychange', onShown);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      document.removeEventListener('visibilitychange', onShown);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [vivrealOwnSite, gate, vendors, ga, opts]);

  // An answer takes the notice away, so the focus goes to "Cookie settings", which took its place. A press with a
  // pointer leaves the page where it was scrolled.
  const landing = useRef<HTMLButtonElement>(null);
  const pressed = useRef<FocusOptions | null>(null);
  useEffect(() => {
    if (pressed.current) landing.current?.focus(pressed.current);
    pressed.current = null;
  }, [state]);

  const onAccept = useCallback(
    (event: MouseEvent) => {
      pressed.current = { preventScroll: event.detail > 0 };
      setState(grantConsent(gate, vendors, ga, opts));
    },
    [gate, vendors, ga, opts],
  );
  const onReject = useCallback(
    (event: MouseEvent) => {
      pressed.current = { preventScroll: event.detail > 0 };
      setState(denyConsent(gate, opts));
    },
    [gate, opts],
  );
  // The X answers nothing, so no "Cookie settings" takes the notice's place: the page itself has the focus.
  const onClose = useCallback(() => {
    focusMain();
    setDismissed(true);
  }, []);
  const onWithdraw = useCallback(
    () => setState(withdrawConsent(gate, undefined, opts)),
    [gate, opts],
  );

  if (!state.gated) return null;

  if (state.showBanner) {
    if (dismissed) return null;
    // COOKIE-START-FREE-E (release E): on a phone the notice was 394 to 474 px tall and covered
    // vivreal.io's Start Free on a first visit (measured 320x568 to 390x664). Below `sm` it docks to the
    // bottom edge, at most 24% of the screen (Start Free ends at 73% at 320x568, the tightest
    // measured), with the title and both buttons always shown and the copy scrolling between them.
    // From `sm` up it floats at its full height; in a short window (a turned phone) its copy scrolls too, so the X
    // stays on the screen and a focused control fits between the site's header and the notice (the 84 px are the
    // 60 in globals.css, the 16 under the card and the 8 of GAP_PX). Layout only: every word is as approved.
    return (
      <div
        className="fixed bottom-0 sm:bottom-4 left-0 right-0 z-50 flex justify-center pointer-events-none"
        style={{ maxWidth: '100vw' }}
        role="region"
        aria-label="Cookie consent notification"
        ref={keepNoticeRoom}
        data-cookie-notice=""
      >
        <div
          className="relative border shadow-lg rounded-t-xl sm:rounded-xl p-3 sm:p-6 w-full sm:max-w-md sm:mx-4 max-h-[24dvh] sm:max-h-[max(11rem,calc(100dvh-var(--vr-header-h,72px)-84px))] pointer-events-auto flex flex-col"
          style={{
            background: 'var(--surface, #ffffff)',
            color: 'var(--text-primary, #111111)',
            boxShadow: '0 4px 24px rgba(0,0,0,0.12)',
          }}
        >
          <button
            type="button"
            className="absolute right-0 top-0 grid h-11 w-11 cursor-pointer place-items-center text-xl leading-none opacity-70 hover:opacity-100 sm:right-1 sm:top-1"
            onClick={onClose}
            aria-label="Close cookie consent"
          >
            &times;
          </button>
          <div className="mb-2 flex min-h-0 flex-1 flex-col">
            <h2 id="vr-consent-title" className="text-base sm:text-lg font-semibold leading-none tracking-tight mb-1 pr-8 shrink-0">
              We use cookies
            </h2>
            {/*
              Rev 2 requirement 3: the copy must match what Accept actually
              turns on (lib/consent.ts, lib/vendorTags.ts). Owner-approved
              wording, pinned by consentCopy.test.ts: change it only together
              with what the controller loads. On a phone the copy scrolls inside
              its box, so it is a named keyboard stop.
            */}
            {customerTags && !vivrealOwnSite ? (
              <p data-consent-copy="renderer" className="text-sm min-h-0 overflow-y-auto" role="group" aria-labelledby="vr-consent-title" tabIndex={0} style={{ color: 'var(--text-primary, #111111)' }}>
                {consentBannerSentences(customerTags).join(' ')}
                {bannerPolicySentence(privacyHref, Link)}
              </p>
            ) : (
            <p className="text-sm min-h-0 overflow-y-auto" role="group" aria-labelledby="vr-consent-title" tabIndex={0} style={{ color: 'var(--text-primary, #111111)' }}>
              We use cookies to see how people use this site and to make it better. If you
              accept, we turn on Google Analytics, which counts visits, and Microsoft Clarity,
              which shows us how people move around a page, with anything you type hidden.
              Accepting also lets Google measure whether a visit that began with one of our ads
              led to a signup, so we can see which ads are worth running. It does not build a
              personalized ad profile of you.
              Accepting also lets us show some visitors a different version of a page and
              remember which one you saw, so we can keep the one that works better.
              Reject, and none of this runs. You can change your mind any time under Cookie
              settings at the bottom of the page.
              {bannerPolicySentence(privacyHref, Link)}
            </p>
            )}
          </div>
          <div className="mt-2 sm:mt-4 flex shrink-0 justify-end gap-2">
            <button
              type="button"
              onClick={onReject}
              className="relative rounded-md border px-4 py-2 text-sm cursor-pointer after:absolute after:-inset-y-1 after:inset-x-0"
              style={{
                color: 'var(--accent-readable, inherit)',
                borderColor: 'color-mix(in srgb, var(--text-primary, #111111) 85%, transparent)',
              }}
            >
              Reject
            </button>
            <button
              type="button"
              onClick={onAccept}
              className="relative rounded-md px-4 py-2 text-sm cursor-pointer after:absolute after:-inset-y-1 after:inset-x-0"
              style={{
                background: 'var(--primary, #111111)',
                color: 'var(--inverse-readable, var(--text-inverse, #ffffff))',
              }}
            >
              Accept
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (state.showWithdraw) {
    // Withdrawal must be as easy as giving consent, and `/privacy` has to be
    // able to point at a control that exists. Rendered after the footer (this
    // component is mounted last in the layout body) rather than floating, so it
    // never covers page content.
    return (
      <div className="w-full py-3 text-center text-xs opacity-70">
        <button
          ref={landing}
          type="button"
          onClick={onWithdraw}
          className="relative underline cursor-pointer after:absolute after:-inset-x-3 after:-top-4 after:-bottom-3"
          aria-label="Cookie settings. Withdraw or change your consent"
        >
          Cookie settings
        </button>
      </div>
    );
  }

  return null;
}
