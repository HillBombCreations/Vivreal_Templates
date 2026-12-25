import type { MetadataRoute } from 'next';
import type {
  NavMenuItem,
  NavbarCta,
  NavbarHeaderStyle,
  NavSwitcherConfig,
  FooterColumn,
  FooterLegal,
  FooterFact,
  FooterBrand,
  NavbarBrand,
  CartIcon,
  EmailPopupConfig,
  EmailCaptureConfig,
  SocialLink as RendererSocialLink,
  Block,
  FloatingCtaConfig,
  AnnouncementStripConfig,
  UtilityStripConfig,
  FulfillmentStripConfig,
  DetailPageConfig,
  SiteHours,
} from '@hillbombcreations/site-renderer';

/**
 * Per-block media descriptor — mirrors the renderer's `PageMediaDescriptor`
 * (`vivreal-site-renderer/src/types/SiteData.ts:236-240`).
 * Re-declared here because the renderer package does not re-export it from index.ts.
 * Keep in sync if the renderer shape changes.
 */
interface PageMediaDescriptor {
  name?: string;
  key?: string;
  type?: string;
}

/**
 * Hero background configuration — mirrors the renderer's `HeroBackground`
 * (`vivreal-site-renderer/src/types/SiteData.ts:251-264`).
 * Re-declared here because the renderer package does not re-export it from index.ts.
 * Keep in sync if the renderer shape changes.
 */
interface HeroBackground {
  type: 'gradient' | 'image' | 'video';
  image?: PageMediaDescriptor;
  video?: PageMediaDescriptor;
  poster?: PageMediaDescriptor;
  overlay?: number;
}

/**
 * Universal page hero struct — mirrors the renderer's `PageHero`
 * (`vivreal-site-renderer/src/types/SiteData.ts:275-287`).
 * Re-declared here because the renderer package does not re-export it from index.ts.
 * Keep in sync if the renderer shape changes.
 *
 * `heroImage` is the optional SIDE/feature image (NOT the background).
 */
export interface PageHero {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  heroImage?: PageMediaDescriptor;
  buttonLabel?: string;
  buttonLink?: string;
  partnerTagline?: string;
  trustIndicators?: { icon: string; text: string }[];
  background?: HeroBackground;
}

/**
 * Group B — a brand-override logo as delivered to the Templates wrapper. The
 * renderer cannot sign URLs, so the WRAPPER signs. Brand override stores a bare
 * `logoKey`; the backend (VR_Client_API getSiteDetails) signs it and delivers a
 * sibling media object here (mirroring how `siteData.logo` arrives pre-signed
 * with `currentFile.source`). Until the backend lands that, `logo` is absent and
 * the wrapper falls back to inheriting the businessInfo logo.
 */
export interface BrandLogoMedia {
    key?: string;
    type?: string;
    currentFile?: { source: string };
}

export interface Businessinfo {
    address?: {
        street1?: string,
        street2?: string,
        city?: string,
        state?: string,
        zip?: string
    },
    contactInfo: {
        email?: string,
        phoneNumber?: string
    },
    name?: string,
    description?: string,
    shipping?: boolean,
    /** The owner's Google Maps listing, emitted as JSON-LD `sameAs`. */
    googleBusinessUrl?: string | null,
    /**
     * F-C15 (Schemas 1.59.0): the business's one set of hours, in the
     * renderer's hours grammar. Absent on every site saved before it, and then
     * every hours surface draws exactly as before.
     */
    hours?: SiteHours,
    /** F-C15: the towns the business serves (JSON-LD `areaServed`). */
    serviceArea?: string[],
    /** F-C15: where customers leave a review (https only, Schemas-validated). */
    reviewLink?: string,
    /**
     * F-C15 (OD-9): show the email on the site. VR_Client_API resolves an
     * absent value to `true` (v5 `withResolvedShowEmail`); only an explicit
     * `false` hides it.
     */
    showEmail?: boolean,
    /**
     * Discovery batch 3.6 (Schemas 1.62.0): "What kind of business", one of
     * VR_Secure_API's allowlist. Absent means unset; read only through
     * `resolveBusinessType`.
     */
    businessType?: string,
    /** Discovery batch 3.6: "Customers don't visit this address". */
    hideStreetAddress?: boolean
}

export interface SocialLink {
    type: string;
    link: string;
    /** The owner's own name for an Other link (Schemas 1.67.0, owner Q12). Optional, at most 40 characters. */
    label?: string;
}

export interface PageIntegrationBinding {
    type?: string;
    name?: string;
    role?: 'primary' | 'secondary' | 'supplemental' | 'sidebar';
    displayAs?: 'feed' | 'grid' | 'carousel' | 'cards' | 'table' | 'timeline' | 'gallery' | 'banner' | 'showcase' | 'feature-list' | 'form' | 'stats' | 'reviews';
    /** Collection ID for integration-type collections (e.g., product filters). */
    collectionId?: string;
}

export interface PageCollectionBinding {
    collectionId: string;
    name?: string;
    role?: 'primary' | 'secondary' | 'supplemental' | 'sidebar';
    displayAs?: 'cards' | 'table' | 'carousel' | 'timeline' | 'gallery' | 'banner' | 'showcase' | 'feature-list' | 'form' | 'stats' | 'reviews' | 'grid' | 'feed';
    sectionType?: string;
    sectionConfig?: Record<string, unknown>;
    order?: number;
    enabled?: boolean;
    subtitle?: string;
}

export interface PageCtaConfig extends Record<string, unknown> {
    enabled?: boolean;
    heading?: string;
    subheading?: string;
    label?: string;
    linkTo?: string;
    [key: string]: unknown;
}

export interface PageConfig {
    name: string;
    slug: string;
    format: 'collection-list' | 'collection-detail' | 'form' | 'static' | string;
    collectionId: string | null;
    collections?: PageCollectionBinding[];
    integrations?: PageIntegrationBinding[];
    labels: Record<string, string>;
    /**
     * Dedicated universal hero struct (Group A §1 — blocks-unification ph.0).
     * Mirror of the renderer's `PageHero` (`vivreal-site-renderer/src/types/SiteData.ts:302`).
     * Absent on legacy pages not yet backfilled; the renderer falls back to `page.labels`
     * for copy derivation. Ph.1 prefetch reads this via block bindings, not this field.
     */
    hero?: PageHero;
    /**
     * Authored building-block composition (blocks-unification ph.1 KEYSTONE).
     * When present + non-empty, `collectBindingTargets` enumerates bindings from
     * these blocks instead of the legacy `collections`/`integrations` arrays.
     * `Block` is imported from `@hillbombcreations/site-renderer`
     * (`vivreal-site-renderer/src/types/Block.ts`).
     * Absent ⇒ legacy `getPageBindingsByRole` path runs unchanged (back-compat fallback).
     */
    blocks?: Block[];
    displayOnHeader?: boolean;
    displayOnFooter?: boolean;
    /**
     * The owner's per-page on/off switch. Mirror of the portal's
     * `UniversalPage.enabled` ("Whether this page is currently active.
     * Default true") and of the renderer's `PageConfig.enabled`.
     *
     * Absent means ON, which is what nearly every page in the fleet carries:
     * the field was added after the fact and was never backfilled. Read it
     * ONLY through `isPageTurnedOff` (`src/lib/pages/pageEnabled.ts`), which
     * owns the `=== false` comparison for the route and the sitemap alike, so
     * this app cannot grow a second, looser reading of the same switch.
     *
     * This mirror declared no `enabled` at all until the routes started
     * reading it, which is how the flag stayed navigation-only here for so
     * long: the renderer dropped an off page from the menu while this app,
     * unable to even see the field, served it at its URL and submitted it to
     * search engines.
     */
    enabled?: boolean;
    /** R5: when this page last changed (VR_Client_API v5; the site's date when the page has none). */
    updatedAt?: string | null;
    cta?: PageCtaConfig;
    /**
     * References the renderer's `DetailPageConfig` directly (two-axis
     * detail-route design — this mirror previously declared only `enabled`
     * + `integrations`, forcing every v0.4.0+ field read in this repo
     * through an `as DetailPageConfig` cast at the call site; extending the
     * type here doesn't remove those existing casts, but stops this
     * specific mirror from drifting further).
     */
    detailPage?: Omit<DetailPageConfig, 'integrations'> & {
        integrations?: PageIntegrationBinding[];
    };
    /**
     * Studio-authored SEO text overrides (optional). `PageSchema` is
     * `strict:false`, so this round-trips through VR_Client_API untouched — no
     * migration needed. Absent ⇒ the label/name-derived metadata defaults apply
     * (no regression).
     *   - `metaTitle`: exact `<title>` / `og:title` (NOT suffixed with the site
     *     name — the author owns the full string).
     *   - `metaDescription`: exact meta description / `og:description`.
     *
     * The per-page OG *image* is authored separately as a media descriptor under
     * `labels.ogImage` (VR_Client_API signs it into `.currentFile.source`, same
     * as `logo`/`heroImage`); the `/og/[slug]` route proxies it, falling back to
     * a generated branded card when absent.
     */
    seo?: {
        metaTitle?: string;
        metaDescription?: string;
        /**
         * Studio W6 — hide this page from search engines. Drives
         * `robots: { index: false, follow: false }` in the page's
         * `generateMetadata`.
         *
         * The NEGATIVE is stored on purpose: indexing is the default, so an
         * absent key must mean "indexed" — every page authored before this
         * field existed keeps its current behavior with no backfill.
         *
         * This only affects crawlers. The page stays publicly reachable by URL,
         * which is exactly what it is for (a thank-you or link-only page).
         */
        noindex?: boolean;
    };
}

export interface HomeSectionConfig {
    collectionId?: string;
    sectionName?: string;
    [key: string]: unknown;
}

export interface HomeSection {
    type: string;
    order: number;
    enabled: boolean;
    config: HomeSectionConfig;
}

export interface SiteData {
    primary?: string;
    /** Operator-owned public canonical origin, persisted with lifecycleState. */
    canonicalUrl?: string;
    domainName?: string;
    /**
     * Deployed URL info from the Client API. `live_url` is the site's actual
     * live origin (subdomain like https://<sub>.vivreal.io, or the custom
     * domain once live) — set on every deployed site, unlike `domainName`
     * (custom domain only, absent on subdomain sites). Used as the canonical
     * origin fallback for metadata when NEXT_PUBLIC_SITE_URL isn't set.
     */
    domainInformation?: { live_url?: string };
    name?: string;
    businessInfo?: Businessinfo;
    socialLinks?: SocialLink[];
    secondary?: string;
    hover?: string;
    surface?: string;
    pages: Record<string, string>;
    pageConfigs: PageConfig[];
    siteMap: MetadataRoute.Sitemap;
    ["surface-alt"]?: string;
    ["text-primary"]?: string;
    ["text-secondary"]?: string;
    ["text-inverse"]?: string;
    border?: string;
    partnerTagline?: string;
    logo: {
        name?: string,
        key: string,
        type: string,
        currentFile: {
            source: string
        }
    },
    /**
     * Studio W10.3 — the SITE-WIDE default share image. Same signed media shape
     * as `logo`/`heroImage`; stored under `siteDetails.values.defaultOgImage` and
     * signed by VR_Client_API through the `values.mediaFields` registry that
     * VR_Secure_API's site-level media lifecycle now writes for it.
     *
     * Consumed by `/og/[slug]` as the middle rung of the share-image fallback:
     * the page's own `labels.ogImage` wins, this covers every page that has
     * none, and the generated branded card is the floor. Absent ⇒ unchanged
     * behavior (page image, else generated card).
     */
    defaultOgImage?: {
        name?: string,
        key: string,
        type: string,
        currentFile?: {
            source: string
        }
    },
    heroImage?: {
        name?: string,
        key: string,
        type: string,
        currentFile: {
            source: string
        }
    },
    aboutSection?: {
        heading?: string,
        description?: string,
    },
    homeSections?: HomeSection[];
    homePageConfig?: PageConfig | null;
    /**
     * Template-level metadata. `templateType` is used by the root layout to gate
     * template-specific UI (e.g., the restaurant Reserve-a-Table FloatingCta).
     * Plumbed through VR_Client_API → getSiteData → here.
     */
    siteInfo?: {
        templateType?: 'ecommerce' | 'showcase' | 'restaurant' | 'services' | 'portfolio' | string;
        mode?: string;
        typography?: {
            presetId?: string;
            [key: string]: unknown;
        };
        [key: string]: unknown;
    };
    /** Q3b — Studio-authored navbar override (lazy; null/absent ⇒ auto-derive). */
    navigation?: {
        menuItems?: NavMenuItem[] | null;
        cta?: NavbarCta | null;
        /**
         * Group B — per-field inherit/override header brand. ABSENT key ⇒ inherit
         * businessInfo; PRESENT (incl. "") ⇒ override. `logo` is the backend-signed
         * media object for `brand.logoKey` (the wrapper signs via getSignedUrl).
         */
        /**
         * `logoHeight` widened locally until the renderer bump publishes NavbarBrand.logoHeight.
         *
         * B1 media leg (renderer 1.54.0 R2) — `logoScrolled` is the backend-signed
         * sibling of the bare `logoScrolledKey`, exactly as `logo` is for `logoKey`.
         * `logoScrolledKey` is widened locally for the same reason `logoHeight` is:
         * the installed renderer publishes it only from 1.54.0 on.
         */
        brand?: (NavbarBrand & {
            logo?: BrandLogoMedia;
            logoHeight?: number;
            logoScrolledKey?: string;
            logoScrolled?: BrandLogoMedia;
        }) | null;
        /** Group B (N10) — cart glyph. Absent ⇒ default 'cart'. */
        cartIcon?: CartIcon | null;
        /** Header scroll treatment. null/absent ⇒ 'solid' (today's behavior). */
        headerStyle?: NavbarHeaderStyle | null;
        /** Secondary low-emphasis CTA left of the primary `cta` (e.g. "Log in"). */
        secondaryCta?: NavbarCta | null;
        /** Header container width. null/absent ⇒ 'contained' (today's max-w cap). */
        headerWidth?: 'contained' | 'full' | null;
        /**
         * H2 — MINIMUM desktop nav-row height in px, clamped [40,120] by the
         * renderer. null/absent ⇒ today's logo-derived bar height.
         */
        barHeight?: number | null;
        /** H2 — explicit MOBILE minimum; absent ⇒ min(barHeight, 72). */
        barHeightMobile?: number | null;
        /**
         * Gate-2 §7 — menu pattern. null/absent/'drawer' ⇒ today's MobileNav
         * drawer (byte-identical). 'overlay' ⇒ the renderer's full-screen
         * OverlayNav on ALL breakpoints (Pippin pattern). 'card' (Ansel kit,
         * bakery template #3) ⇒ the renderer's floating CardNav — the
         * hamburger is the sole trigger at every breakpoint.
         */
        menuStyle?: 'drawer' | 'overlay' | 'card' | null;
        /**
         * Gate-2 §7 — default OverlayNav background photo. Pre-signed contract
         * (a URL string or a descriptor with inlined currentFile.source — the
         * renderer's resolveMediaSrc reads either; it does no signing I/O).
         */
        overlayBackground?: { name?: string; key?: string; type?: string; currentFile?: { source?: string } } | string | null;
        /**
         * Bakery identity kit (Levain round) — header BAR arrangement.
         * 'logo-center' = nav tabs LEFT, brand absolutely CENTERED, actions
         * right. Absent/null ⇒ today's brand-left bar (byte-identical).
         * 'editorial' (Poilâne round) = the thin boutique bar: persistent
         * hairline rule, slim row, small uppercase letter-spaced tabs.
         * 'boutique' (Ansel kit, bakery template #3) = the utility header:
         * stacked brandKicker lockup + centered centerLabel + right-cluster
         * utilityNote lines. Pair with menuStyle:'card'.
         * 'band' (poster-pop kit, musician template #1) = the solid chrome
         * band: SOLID dark bar (bandColor), display-face uppercase arms with
         * a per-arm accent cycle (linkColorCycle), centered brand, and a
         * social-icon rail fed from top-level siteData.socialLinks.
         * 'garden' (House & Garden kit, wedding-venue look #2) = display-face
         * uppercase arms on generous letterspacing, centred.
         * 'stacked' (med-spa kit look #2) = the THREE-BAND header: the arms
         * lift onto a full-width JUSTIFIED row beneath the brand row.
         * 'mega' (saas-1 kit, vivreal.io relaunch) = the MEGA HEADER VEHICLE:
         * brand left, arms in flow beside it, dual action hard-right, each
         * children-bearing arm opening a full-width bar-docked mega panel
         * (multi-column grid + the tinted `megaFeature` promo rail), and a
         * net-new DRILL-DOWN condensed menu. Mirrors NavbarProps.layout.
         *
         * DRIFT NOTE: 'garden' and 'stacked' shipped in the renderer two and
         * one rounds ago respectively and were never mirrored here. Corrected
         * in the same edit that adds 'mega', on the item-5 precedent: widening
         * a mirror union is purely additive (no runtime output changes — TS
         * types are erased), and leaving a known stale enum on the line you
         * are already rewriting is worse than fixing it.
         */
        layout?: 'logo-center' | 'editorial' | 'boutique' | 'band' | 'garden' | 'stacked' | 'mega' | null;
        /**
         * Poster-pop kit — the 'band' bar's SOLID background color (renderer
         * validates via resolveColor). Mirrors NavbarProps.bandColor.
         */
        bandColor?: string | null;
        /**
         * Poster-pop kit — the 'band' per-arm nav accent cycle (arm i takes
         * linkColorCycle[i % length]). Mirrors NavbarProps.linkColorCycle.
         */
        linkColorCycle?: string[] | null;
        /**
         * Ansel kit — the small spaced-caps line ABOVE the siteName in the
         * 'boutique' stacked lockup. Mirrors NavbarProps.brandKicker.
         */
        brandKicker?: string | null;
        /**
         * Ansel kit — the wide-tracked caps label centered in the 'boutique'
         * bar (desktop; card/overlay menu only). Mirrors NavbarProps.centerLabel.
         */
        centerLabel?: string | null;
        /**
         * Ansel kit — up to two tiny info lines (address/hours) in the
         * 'boutique' right cluster. Mirrors NavbarProps.utilityNote.
         */
        utilityNote?: string[] | null;
        /**
         * Bakery identity kit (Levain round) — desktop dropdown treatment.
         * 'cards' = full-width image-card mega panel docked under the bar
         * (child image descriptors, pre-signed contract) with a trailing
         * "All <label> →" link. Absent/null ⇒ the compact/rich text panel.
         */
        dropdownStyle?: 'cards' | 'panel' | null;
        /**
         * REV-2 (heritage-editorial kit) — quiet uppercase TEXT action links
         * in the header's right cluster (the Poilane OUR ADDRESSES / SEARCH /
         * MY ACCOUNT language). Mirrors the renderer's NavbarProps.actions.
         */
        actions?: Array<{ label: string; href: string; external?: boolean; target?: '_self' | '_blank' }> | null;
        /**
         * Migration fidelity knob #8 — resting color of the desktop nav
         * link/trigger text. 'accent' ⇒ theme primary; any CSS color used
         * verbatim. Absent/null ⇒ current neutral. Mirrors the renderer's
         * NavbarProps.navLinkColor. (Missing from this local type was the
         * silent stable-build breaker: dev/Turbopack doesn't hard-fail type
         * errors, `next build` does — promote job 3 FAILED fleet-wide on it.)
         */
        navLinkColor?: string | null;
        /**
         * saas-1 kit — `layout:'mega'` panel DENSITY. Only 'compact' changes
         * anything; 'detailed'/null/absent are the roomy default (the default
         * IS the sentinel, so the Studio writes null rather than pinning a
         * literal). Ignored by every other layout. Mirrors
         * NavbarProps.megaDensity.
         */
        megaDensity?: 'compact' | 'detailed' | null;
        /**
         * saas-1 kit — `layout:'mega'`'s FEATURED REGION: a TINTED promo card
         * in every mega panel's right rail. Deliberately media-free (no
         * PageMediaDescriptor ⇒ no promote/sign surface). Absent/null/no
         * `heading` ⇒ nothing renders. Mirrors NavbarProps.megaFeature.
         */
        megaFeature?: {
            eyebrow?: string;
            heading?: string;
            body?: string;
            cta?: { label: string; href: string; external?: boolean; target?: '_self' | '_blank' };
        } | null;
        /**
         * Resale round — the net-new header SEARCH BAND. An arm in the bar
         * opens a full-width band docked over the header; the band submits a
         * native GET form to `action` carrying `queryParam` (e.g.
         * `/shop?search=…` — a REAL route the products storefront already
         * honours server-side). `suggestions` are AUTHORED links, not derived
         * typeahead. Absent/null/`enabled:false`/no `action` ⇒ no arm, no
         * band, byte-identical header. Mirrors the renderer's
         * NavbarProps.search / NavSearchConfig — and this local mirror is
         * LOAD-BEARING: a missing key here is a silent stable-build breaker
         * (dev/Turbopack tolerates it, `next build` does not).
         */
        search?: {
            enabled?: boolean;
            label?: string;
            placeholder?: string;
            action?: string;
            queryParam?: string;
            heading?: string;
            suggestionsLabel?: string;
            suggestions?: Array<{ label: string; href: string; external?: boolean; target?: '_self' | '_blank' }>;
            armSide?: 'left' | 'right';
            bandHeight?: number;
        } | null;
        /**
         * Identity kits, taproom round: the net-new nav SWITCHER, a compact
         * chooser that routes between PEER DESTINATIONS (a taproom's rooms, a
         * chain's shops). A sibling of `layout`, not a member of its union
         * (it composes with every layout rather than replacing one).
         * `null`/absent ⇒ nothing renders, byte-identical. Mirrors the
         * renderer's NavbarProps.switcher / NavSwitcherConfig directly
         * (unlike `search` above, imported rather than hand-mirrored,
         * matching how `secondaryCta` already imports `NavbarCta`).
         */
        switcher?: NavSwitcherConfig | null;
    } | null;
    /** Q3b — Studio-authored footer override (lazy; null/absent ⇒ auto-derive). */
    footer?: {
        columns?: FooterColumn[] | null;
        legal?: FooterLegal | null;
        /** Release E F917: the practice facts the engine's columns footer draws (`facts`). */
        facts?: FooterFact[] | null;
        hidePoweredBy?: boolean | null;
        /**
         * Group B — per-field inherit/override footer brand (logo + name + email
         * + description). Same presence-means-override semantics as the header
         * brand. `description` is widened locally until the renderer publishes
         * FooterBrand.description (Wave D) — drop the intersection member then.
         */
        brand?: (FooterBrand & { logo?: BrandLogoMedia; description?: string; logoFilter?: string }) | null;
        /** Group B — footer social-link overrides. Absent/null ⇒ falls back to siteData.socialLinks. */
        socialLinks?: RendererSocialLink[] | null;
        /** Owner pass 2 — 'icons' = glyph row in the brand column (vs the default Follow-Us text column). */
        socialStyle?: 'column' | 'icons' | null;
        /** Owner pass 2 — 'bar' = full-width "Stay in the loop" bar above the legal strip. */
        newsletterPlacement?: 'brand' | 'bar' | null;
        /**
         * Bakery identity kit (Levain round) — 'centerpiece' = centered brand +
         * newsletter + social icons between flanking link columns over
         * `background` (inverse text). Absent/null ⇒ today's 3-column grid.
         * 'wordmark' (Poilâne round) = the LIGHT grid + giant display
         * wordmark band (+ optional rotating `stamp` seal) + optional
         * `ticker` service marquee docked at the footer's top edge.
         * 'band' (poster-pop round B) = the SLIM single-strip legal band:
         * social icons left, legal cluster right, over `background`.
         */
        variant?: 'columns' | 'centerpiece' | 'wordmark' | 'band' | null;
        /** Centerpiece background — resolved CSS color; absent ⇒ var(--primary).
         *  Under 'wordmark' this is the LIGHT surface tint instead. */
        background?: string | null;
        /** Poilâne round — 'wordmark' only: the circular rotating stamp seal. */
        stamp?: { text?: string | null; label?: string | null } | null;
        /** Poilâne round — 'wordmark' only: the service-ticker marquee items. */
        ticker?: string[] | null;
        /**
         * vivreal.io relaunch R4 — how many grid columns the footer brand block
         * spans. Passed to `<Footer brandSpan>`; absent/null ⇒ the span-2
         * default. Mirrors the renderer's own `SiteData.footer.brandSpan`.
         */
        brandSpan?: 1 | 2 | null;
    } | null;
    /**
     * Footer newsletter signup (parity #9) — TOP-LEVEL field, mirrors the
     * renderer's `SiteData.footerNewsletter` (not nested under `footer`).
     */
    footerNewsletter?: EmailCaptureConfig | null;
    /**
     * CC9 — Studio-authored email-capture popup config. Lazy: null/absent ⇒ the
     * EmailPopup wrapper falls back to legacy behavior (implicit-on iff a
     * subscribers collection exists, hardcoded copy, 3000ms, 24h, home-only).
     * Plumbed through VR_Client_API getSiteDetails → getSiteData → here.
     */
    emailPopup?: EmailPopupConfig | null;
    /**
     * Chrome dark/light mode. When `'dark'`, the three chrome zones — Navbar,
     * Hero/banner, and Footer — render with `var(--surface-alt)` background and
     * `var(--text-inverse)` text. Body content blocks stay on `surface`.
     *
     * Lives at the flat top level of `siteData` (getSiteData spreads
     * `...raw.siteDetails.values`, so DB-stored fields land here, not under
     * a `theme` sub-object). Read as `siteData.chrome`, same as `siteData.primary`.
     *
     * Absent / `'light'` ⇒ existing light behavior (no regression).
     */
    chrome?: 'dark' | 'light';
    /** Group subscription tier — gates the footer "Powered by Vivreal" toggle. */
    tier?: string;
    /**
     * Storefront Phase 0.2: the group's single active payments provider, or
     * null when none is active. Absent from an older VR_Client_API, which the
     * purchase rule reads as "unknown" and does not block on.
     */
    paymentsProvider?: 'stripe' | 'square' | null;
    /**
     * CART-TAX-FLAG (release E): true only when this shop's checkout adds sales
     * tax (VR_Client_API's top-level `salesTax`, sent only as `true`). The cart
     * passes it to the engine, which then says tax is added at checkout.
     * getSiteData sets it from the top level alone, so a `siteDetails.values`
     * copy never reaches it.
     */
    salesTax?: boolean;
    /**
     * F2: the business wide "Show Only 3 left" switch from the group record.
     * `true` shows it on every site, `false` hides it, ABSENT means each
     * template's own default (release plan contract C5). Only a boolean is ever
     * mapped here; see `lib/api/siteData/showLowStock.ts`.
     */
    showLowStock?: boolean;
    /**
     * Release E, ORDER-PAUSE (SV-9, SV-10): the business is not taking orders. Present only while VR_Client_API
     * finds the pause in effect, already cleaned by the engine's `readOrdersPause`
     * (`lib/api/siteData/ordersPause.ts`). Absent: the shop is selling, exactly as before.
     */
    ordersPause?: { message: string; backOn?: string | null; until?: string | null };
    /**
     * Site-wide "get in touch" floating action button (parity #3). Stored flat on
     * the site doc (like `chrome` / `emailPopup`); the root layout mounts
     * {@link FloatingCta} from it. Absent ⇒ no FAB (back-compat).
     * Mirror of the renderer's `FloatingCtaConfig` (re-imported here, same
     * precedent as the other renderer-shaped fields above).
     */
    floatingCta?: FloatingCtaConfig;
    /**
     * Site-level announcement/promo strip. Stored flat on the site doc (like
     * `chrome` / `emailPopup`); the Navbar server shell threads it into the
     * renderer's fixed header. Absent/null ⇒ no strip (back-compat).
     */
    announcement?: AnnouncementStripConfig | null;
    /**
     * Utility strip — slim persistent info bar in the fixed header (identity
     * kits §5.3). Stored flat like announcement; null/absent ⇒ no strip.
     */
    utilityStrip?: UtilityStripConfig | null;
    /**
     * Fulfillment strip — the Ansel-kit viewport-bottom channel pill (bakery
     * template #3). Stored flat like utilityStrip; the root layout mounts the
     * renderer's FulfillmentStrip from it. null/absent ⇒ no strip.
     */
    fulfillmentStrip?: FulfillmentStripConfig | null;
    /** Coastal Estate kit (wedding-venue look #3) — persistent bottom action
        bar. Mounted at page root in layout.tsx (the FulfillmentStrip
        precedent). Absent/null ⇒ no dock. */
    utilityDock?: {
      /** `false` hides an authored dock; absent ⇒ content decides. */
      enabled?: boolean;
      phone?: { label: string; href?: string } | null;
      address?: { label: string; href?: string } | null;
      action?: { label: string; href?: string } | null;
      note?: string | null;
      background?: string | null;
    } | null;
    /** Med-spa kit look #1 (Vesper) — the persistent VERTICAL page-EDGE action
        rail. Mounted at page root in layout.tsx on the UtilityDock contract;
        differs from it on AXIS (side edge vs bottom bar) and is desktop only.
        Absent/null ⇒ no rail. */
    edgeDock?: {
      /** `false` hides an authored rail; absent ⇒ content decides. */
      enabled?: boolean;
      label?: string | null;
      side?: 'left' | 'right' | null;
      actions?: { label: string; href?: string }[] | null;
      background?: string | null;
    } | null;
    /**
     * Brand-asset hardening — per-site favicon URL. Stored flat on the site doc
     * (same precedent as `chrome`/`floatingCta`; plain string, not a media
     * descriptor — the migrator persists it verbatim, no S3 upload/signing).
     * Absent ⇒ the root layout emits no `icons` metadata override, so Next's
     * existing default favicon behavior is unchanged (byte-identical no-op).
     */
    favicon?: string;
    /**
     * Motion-signature preset (template-identity kits §6) — the kit's `--motion-*`
     * token set, SSR-stamped onto `<html data-motion-preset>` by the root layout
     * and re-stamped by Providers after hydration. A short id string
     * (`'atelier'`, `'coastal-drift'`); VR_Secure_API validates it against the
     * bundled renderer capability manifest.
     *
     * Stored FLAT AT THE TOP LEVEL of the site doc, like the other Studio "Site
     * extras" chrome, and resolved by `resolveSiteChrome`
     * (../lib/api/siteData/chrome.ts). It was previously reachable only via the
     * `...siteDetails.values` spread and read through an inline
     * `(siteData as { motionPreset?: string })` cast at both call sites, which
     * is exactly why it had no explicit mapping and silently served the stale
     * mirror. Declared here so the field has a real contract. The two inline
     * casts (app/layout.tsx, components/Providers/index.tsx) are now redundant
     * but still correct; they are left alone to keep this change small.
     *
     * Absent ⇒ no `data-motion-preset` attribute, so the renderer's default
     * motion tokens apply (byte-identical to a site that never had one).
     */
    motionPreset?: string;
    /**
     * Per-site font theming — the migrated site's captured primary typeface
     * (e.g. `'Geist'`), normalized by the migrator from the crawled font stack
     * (`capture.brand.fonts[0]`; see Vivreal_Site_Migrator's `normalizeFontFamily`).
     * Stored flat on the site doc (same precedent as `favicon`/`chrome`) via
     * `theme.fontFamily` -> `siteDetailsVal.fontFamily`. A single family covers
     * BOTH `--font-display` and `--font-body` — migrated sites capture one
     * site-wide typeface, not a display/body pairing. Absent ⇒ the root layout
     * applies no font override, so the site renders with the existing hardcoded
     * Outfit default (byte-identical to pre-feature behavior). Distinct from the
     * separate Studio-authored `typography` (displayFamily/bodyFamily pairing,
     * read in Providers) — that client-side override still wins post-hydration
     * when present.
     */
    fontFamily?: string;
    /**
     * Storefront Phase 0.7 (Contract 3): the font weights this site's design
     * draws, declared by its kit as `theme.fontWeights` and stored flat in
     * `siteDetails.values`, so it arrives through `getSiteData`'s values spread
     * with no VR_Client_API change. Absent (every site built before it, Dougs
     * Kitchen and Waves of Grain included) requests the renderer's default
     * weights, decided 2026-09-16. The renderer validates the list.
     */
    fontWeights?: number[];
    /**
     * Per-site web-analytics config (migration continuity + portal-editable).
     * Stored flat inside `siteDetails.values` (same precedent as `favicon`/
     * `fontFamily`/`chrome`), so it round-trips through `getSiteData`'s
     * `...siteDetails.values` spread with no VR_Client_API change. The migrator
     * captures the SOURCE site's existing tag id so a migrated site keeps
     * reporting to the customer's own property; the portal Sites screen edits it.
     * Absent/null ⇒ the layout emits NO analytics tag (byte-identical no-op).
     * `trackingId` is the GA4 measurement id (`G-XXXX`), the Plausible
     * data-domain, or the Fathom site id, per `provider`.
     */
    analytics?: {
        provider?: 'google_analytics' | 'plausible' | 'fathom';
        trackingId?: string;
        /**
         * Consent Mode (vivreal.io relaunch, change item C3). True ⇒ the GA4
         * init string emits `gtag('consent','default',…)` denied BEFORE
         * `gtag('config',…)` and reads the `vr_internal` staff-traffic cookie.
         * Absent/false ⇒ byte-identical output for every existing site. Set on
         * the vivreal.io site doc only. Persisted through VR_Secure_API
         * updateSiteValues — a value written before that validator key deploys
         * is stripped SILENTLY, so read the doc back after every write.
         */
        consentMode?: boolean;
        /**
         * Owner ideas 2026-10-29 (3.3, T6): the owner's own Google Ads code and
         * conversion label, and the results counted as conversions. Written by
         * VR_Secure_API's analytics validator (Pro to add or change, removal
         * always allowed), which also forces `consentMode: true` on connect. A
         * valid `AW-` code makes the site ask its visitors first and loads only
         * after Accept (`lib/adsTag.ts`); an invalid one emits nothing.
         */
        adsTagId?: string | null;
        adsConversionLabel?: string | null;
        adsConversionEvents?: Array<'message' | 'booking' | 'purchase'> | null;
        /**
         * Named-vendor tag registry (change item C9) — extra marketing tags as
         * `{provider, id}` against a HARD-CODED snippet in
         * `src/lib/vendorTags.ts`. Never a URL and never a script body. An
         * unknown provider or a non-matching id renders nothing (fail-closed).
         * The only provider today is `clarity`; the tags are injected solely by
         * the apex-gated consent controller, so nothing here can reach a
         * customer site. Absent ⇒ no extra tag, i.e. every existing site.
         */
        additional?: Array<{ provider?: string; id?: string }>;
    } | null;
    /**
     * Owner ideas 2026-10-29 (F4): the public booking subset, from the TOP
     * LEVEL of VR_Client_API's site details (`lib/api/siteData/booking.ts`).
     * Absent means booking is off: the lever is off for the group, or the
     * owner never switched requests on.
     */
    booking?: import('@/lib/api/siteData/booking').SiteBookingSubset;
    /**
     * Release E, TPL-F52: the site's new-client status (F917), from the TOP
     * LEVEL of VR_Client_API's site details (`lib/api/siteData/availability.ts`).
     * Absent on every site that never set one.
     */
    availability?: import('@hillbombcreations/site-renderer').SiteAvailability;
    /**
     * Owner ideas 2026-10-29 (3.9, D51): the cart's words and switches,
     * `siteDetails.values.cart`, written by VR_Secure_API's `cartSettingsRule`.
     * Read ONLY through `readCartSettings` (lib/cart/cartSettings.ts), which
     * treats every field as untrusted and falls back to today's cart.
     */
    cart?: unknown;
    /**
     * Migration lifecycle state (SEO demo-safety). `'demo'` = a pre-cutover
     * outreach/demo deployment that must NOT be indexed — it is a near-duplicate
     * of the prospect's real site, so indexing it would create live
     * duplicate-content exposure against them. `'live'` / absent = a normal,
     * indexable site. Stored flat inside `siteDetails.values` (same precedent as
     * `favicon`/`fontFamily`/`chrome`), so it round-trips through `getSiteData`'s
     * `...siteDetails.values` spread with no VR_Client_API change. Read by
     * `robots.txt`, `sitemap.xml`, and the root-layout metadata (see
     * `src/lib/seo/demoSafety.ts`). Cutover flips it to `'live'` (or clears it)
     * and revalidates — no rebuild. **Absent ⇒ indexable**, so every existing
     * site is byte-identically unaffected.
     */
    lifecycleState?: 'demo' | 'live';
    /**
     * IANA time zone of the business (`siteDetails.values.timezone`), for the
     * hours lines computed in the browser and the JSON-LD hours. Absent means
     * the renderer's own default.
     */
    timezone?: string;
    /**
     * Search R3: Call and Directions buttons on phones. Stored flat in
     * `siteDetails.values`. Absent or `true` shows them whenever there is a
     * phone or an address; `false` never.
     */
    contactButtons?: boolean;
    /**
     * RT5-181: an Inquire button beside Call and Directions, to the site's
     * inquiry page (renderer 1.85.4). Stored flat in `siteDetails.values`.
     * Only `true` turns it on.
     */
    contactButtonsInquire?: boolean;
    /**
     * R5: when the site document last changed (VR_Client_API v5), an ISO
     * string. The page list's dates come from here and from each page's and
     * item's own `updatedAt`, never from the clock.
     */
    updatedAt?: string | null;
    /**
     * N-C6: the subscribers list VR_Client_API resolves for a site that links
     * none (no synthetic `subscribers` page). The sign-up forms read it only
     * through `resolveSubscribersCollectionId`. The cart's newsletter box reads
     * it as is (`showsJoinBox`, release D): getSiteDetails answers it through
     * `siteSubscribersListId`, the rule checkout joins by, so no list means
     * no box. Absent on an older payload, or null when the site claims no list.
     */
    subscribersCollectionId?: string | null;
    /**
     * Discovery batch 2.1/2.2: this site's IndexNow key (K1), 32 lowercase hex,
     * derived by VR_Client_API for LIVE sites only and sent top-level. Absent
     * on a demo and on every payload before C1, which means no key file.
     * Read only through `readIndexNowKey`.
     */
    indexNowKey?: string;
    /**
     * F-C19: which product lists cannot sell right now. `state` is the
     * strongest over every list, `lists` maps a collection id to `'paused'`
     * or `'moving'`; a list absent from it is selling. Always present from
     * VR_Client_API v5; absent on an older payload, which means selling.
     */
    commerce?: {
        state: 'selling' | 'paused' | 'moving';
        lists: Record<string, 'paused' | 'moving'>;
    };
    /**
     * Discovery batch 3.7: the Google Search Console "HTML tag" code
     * (`siteDetails.values.googleSiteVerification`, normalised by
     * VR_Secure_API). Absent means no verification tag at all.
     */
    googleSiteVerification?: string | null;
    /**
     * Set ONLY by `FALLBACK_SITE_DATA`. This object is not a site, it is the
     * placeholder returned when VR_Client_API could not be read at all.
     *
     * It exists so the surfaces that make durable, machine-read claims
     * (`robots.txt`, `sitemap.xml`, the indexing meta, and the 404 verdict) can
     * tell "unknown" apart from every real answer and refuse rather than
     * guess. Never present on data that came back from the upstream, so it can
     * never be true of a real site, however empty that site is. See
     * `src/lib/api/siteData/degraded.ts`.
     */
    degraded?: true;
    /**
     * The prospect's ORIGINAL live URL, carried from the migration source
     * (`inventory.meta.sourceUrl`). No longer read for the canonical: a demo
     * or prospect names none (W25-12a, owner decision 2026-10-10; see
     * `src/lib/seo/rootMetadata.ts`), and its `noindex` protects the prospect.
     */
    sourceUrl?: string;
    /**
     * Phase 0 of the two-axis detail-route design (§5.1/§7.2 step 10) — the
     * WS3 301 redirect map. One entry per MIGRATED page whose URL changed at
     * cutover (a flattened deep slug, a renamed page), so an old inbound
     * link / search-index entry 301s to the new URL instead of 404ing.
     * Stored flat inside `siteDetails.values` (same precedent as
     * `favicon`/`fontFamily`/`utilityStrip`), so it round-trips through
     * `getSiteData`'s `...siteDetails.values` spread with no VR_Client_API
     * change. Read by `[slug]/page.tsx`, `[slug]/[itemId]/page.tsx`,
     * `[...segments]/page.tsx`, and `src/middleware.ts` (edge) via
     * `resolveMissingItemRedirect()` — consulted ONLY after every real
     * page/detail-item lookup has failed, so a redirect can never shadow
     * live content.
     * Absent/empty (every non-migrated or unchanged-URL site) ⇒ byte-identical
     * no-op, zero extra work beyond one length check.
     */
    redirects?: { from: string; to: string; status?: number }[];
    /**
     * H177 - inline rich-text image keys mapped to freshly signed media URLs,
     * for the rich text carried by the SITE SHELL (page labels, block configs,
     * home sections).
     *
     * VR_Client_API ships this on every content read from v2.10.16,
     * UNCONDITIONALLY: `{}` means "nothing to resolve", never "this API is too
     * old to ask". So read it without a presence check and never branch on it.
     *
     * It is NOT the whole map a page needs. Rich text also lives in collection
     * and integration ITEMS, which arrive from different endpoints carrying
     * their own maps; `buildPageContext` merges all of them. This field is only
     * the shell's half.
     *
     * Why the renderer cannot do this on its own: a stored inline image is
     * `<img data-media-key>` with NO src, because a signed CloudFront URL baked
     * into stored HTML would 403 the moment its ~300s TTL lapsed. The renderer
     * signs at render time through a resolver, and its sanitiser then keeps the
     * tag only when the src host is the media CDN. With no resolver mounted the
     * tag stays address-less and the sanitiser DROPS it. That is fail-closed
     * and correct, and it is exactly why three help-centre screenshots rendered
     * as nothing at all until this was threaded through.
     */
    richTextImageUrls?: Record<string, string>;
}

export type Pages = {
    name: string;
    format: string;
}

export type CMSSiteData = {
    _id: string;
    name: string;
    domainName: string;
    groupID: string;
    pages: [Pages];
    siteDetails: {
        schema: object;
        values: SiteData;
    }
    businessInfo: Businessinfo;
    socialLinks?: SocialLink[];
}
