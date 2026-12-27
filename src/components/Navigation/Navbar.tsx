import { deriveNav, resolveHeaderPinned, resolveMastheadTone } from '@hillbombcreations/site-renderer';
import type { HeroSection, PageConfig as RendererPageConfig } from '@hillbombcreations/site-renderer';
import { getSiteData } from '@/lib/api/siteData';
import { getSignedUrl } from '@/lib/api/media';
import { menuPageConfigs, toRendererSocialLinks } from '@/lib/api/composition/rendererSiteData';
import { keepLiveHeadings, menuWithALink } from '@/lib/seo/deadMenuPaths';
import { getDeadMenuPaths, getMenuHiddenPaths } from '@/lib/seo/getMenuHiddenPaths';
import NavbarChrome from './NavbarChrome';

/**
 * Site header. Thin server-side data shell around the renderer's <Navbar>
 * (1.0 site chrome + Group B brand override / cart-icon): fetches siteData +
 * signed logo, derives header nav via the renderer's deriveNav, and threads the
 * Q3b overrides (menuItems / cta) plus Group-B header brand + cartIcon. Cart
 * wiring (count + open handler) lives in the NavbarChrome client bridge.
 *
 * Group B header brand is PER-FIELD inherit/override, symmetric with the footer:
 * render value = `brand.<field>` when the KEY IS PRESENT (incl. "" → renders
 * nothing), else inherit `businessInfo.<field>`. The renderer can't sign URLs,
 * so the override logo is signed HERE from the backend-delivered signed media
 * object on `brand.logo`.
 */
/**
 * H1 (saas-1 kit, renderer 1.54.0) — `page` is the CURRENT route's (raw,
 * pre-compose) PageConfig. The shell derives the masthead tone from its
 * authored hero with the renderer's own `resolveMastheadTone` and threads it
 * as `mastheadTone`, so a `transparent-on-hero` header lands on the solid
 * token set at scroll 0 over a LIGHT masthead (a media-less `statement`
 * hero) instead of painting white ink on white. Omitting `page` ⇒ `null` ⇒
 * the renderer's pre-1.54.0 behaviour, byte-identical. The welcome fallback
 * passes nothing.
 *
 * FP2-27 (TC-r2): `hasMasthead`, passed `false` by every item-detail mount
 * (`[slug]/[itemId]/page.tsx`). No detail hero draws a full-bleed image under
 * the bar (every variant sits in a padded column below it), so a
 * `transparent-on-hero` kit (Larkspur) must land on the solid token set at
 * scroll 0, not white ink over a white item page. Absent ⇒ the renderer's
 * default `true`, byte-identical for every other mount.
 *
 * GATE-1b (saas-1 kit, same renderer train) — the SAME `page` also decides
 * whether the header stays PINNED: `resolveHeaderPinned(page)` is `false`
 * only when the page carries a `section-bar` binding in `mode:'replace'`
 * (the sticky product-family bar takes over the chrome once the hero scrolls
 * by, so the header must scroll away with it — Shopify /pos, Wix /ecommerce).
 * Every page without a bar, and every mount that passes no `page`, resolves
 * `true` ⇒ the fixed header, byte-identical. Item-18 lockstep: the Studio
 * preview wrapper (Vivreal_Portal_Mobile/.../preview-shell/page.tsx) threads
 * the same derivation.
 *
 * Owner find 3 (renderer 1.90.0): on a Mood dark site ONLY, the shell passes
 * the stored `surface-alt` twice. As `surfaceAlt`, so the renderer decides the
 * dark ground (the site's own colour when it already carries light text, the
 * dark literal when it is light) in the server render with no DOM read. And as
 * the second argument of `resolveMastheadTone`, so a media-less page top the
 * renderer now paints dark answers `'dark'` and the header is not told "light
 * top" over it. Every other site gets the one-argument call and no
 * `surfaceAlt`, byte-identical to 1.89.1. The Studio preview wrapper threads
 * the same two inputs (item-18 lockstep).
 *
 * `renderedHero` (renderer 1.92.0): the hero as `composePage` will render it,
 * from `renderedHeroFor`. A mount passes it only on a Dark site and only where
 * it already holds the page's compose input before the header renders (today
 * the home route, see `darkRenderedHero.ts`). It joins the Dark-only object,
 * so a `feature-item` hero with no qualifying item, which falls through to the
 * plain panel on the dark ground, gets a header that matches its top. Absent:
 * the stored hero decides, as before. Never read on a non-Dark site.
 */
const Navbar = async ({
  page,
  hasMasthead,
  renderedHero,
}: { page?: RendererPageConfig | null; hasMasthead?: boolean; renderedHero?: HeroSection | null } = {}) => {
  const siteData = await getSiteData();
  const darkSite =
    siteData?.chrome === 'dark'
      ? {
          chrome: siteData.chrome,
          surfaceAlt: typeof siteData['surface-alt'] === 'string' ? siteData['surface-alt'] : undefined,
          ...(renderedHero ? { renderedHero } : {}),
        }
      : null;
  const mastheadTone = darkSite ? resolveMastheadTone(page ?? null, darkSite) : resolveMastheadTone(page ?? null);
  const pinned = resolveHeaderPinned(page ?? null);

  const businessName = siteData?.businessInfo?.name || siteData?.name || '';
  // No logo ⇒ '' (renderer NavbarView gates the <img> on truthiness → name-only
  // wordmark). '/logo.png' does not exist in public/, so the old fallback
  // rendered a broken image on every logo-less site.
  const businessLogoUrl = getSignedUrl(siteData?.logo) || '';

  // Per-field inherit/override (presence-means-override; see Footer wrapper).
  const brand = siteData?.navigation?.brand ?? undefined;
  const has = (k: string): boolean =>
    !!brand && Object.prototype.hasOwnProperty.call(brand, k);

  const siteName = has('name') ? (brand!.name ?? '') : businessName;
  const logoUrl = has('logoKey') ? getSignedUrl(brand!.logo) : businessLogoUrl;
  // B1 media leg (renderer 1.54.0 R2) — the SOLID-state wordmark. Same
  // presence-means-override shape as `logoKey` one field over: VR_Client_API
  // signs the bare `logoScrolledKey` into the sibling `logoScrolled`, and the
  // renderer reads the resulting URL only on the `transparent-on-hero` path
  // (a `solid` header never consults it). Absent ⇒ null ⇒ `logoUrl` in every
  // state, byte-identical to the pre-1.54.0 header.
  const logoScrolledUrl = has('logoScrolledKey') ? getSignedUrl(brand!.logoScrolled) : null;

  const pageConfigs = (siteData?.pageConfigs ?? []) as unknown as RendererPageConfig[];
  // The menu gets the home page too, as in the Studio, so a renamed home page
  // shows the owner's name (see menuPageConfigs). Cast: Templates' PageConfig
  // mirror of the renderer's, the same cast as the line above.
  const navItems = deriveNav(menuPageConfigs(siteData) as unknown as RendererPageConfig[]);
  const hiddenPaths = await getMenuHiddenPaths();
  const menuItems = keepLiveHeadings(siteData?.navigation?.menuItems, await getDeadMenuPaths());

  return (
    <NavbarChrome
      siteName={siteName}
      // Release D SEO fold, B2 (the engine's A5, 1.103.3): the business name
      // names the logo when the header prints no name (alt `siteName ||
      // brandName || 'Logo'`); a printed name keeps its alt exactly.
      brandName={businessName}
      logoUrl={logoUrl}
      logoScrolledUrl={logoScrolledUrl}
      // W25 review C2 (renderer 1.85.8): seed-only pages answer 404, so their
      // links go, and so does a menu link to no page at all (MENU-LINKS-NO-PAGE).
      // Empty ⇒ the renderer's header, byte-identical.
      hiddenPaths={hiddenPaths}
      navItems={navItems}
      accentColor={siteData?.primary}
      pageConfigs={pageConfigs}
      menuItems={menuWithALink(menuItems, hiddenPaths)}
      cta={siteData?.navigation?.cta ?? null}
      secondaryCta={siteData?.navigation?.secondaryCta ?? null}
      headerStyle={siteData?.navigation?.headerStyle ?? null}
      mastheadTone={mastheadTone}
      hasMasthead={hasMasthead}
      pinned={pinned}
      // Gate-2 §7 — overlay menu opt-in. Pass-through only: the renderer's
      // resolveMediaSrc reads a pre-signed URL string or an inlined
      // currentFile.source descriptor (this shell does no signing for it — the
      // loader/preview supply it inlined, same contract as NavMenuItem.image).
      menuStyle={siteData?.navigation?.menuStyle ?? null}
      overlayBackground={siteData?.navigation?.overlayBackground ?? null}
      // Levain round — logo-center bar + image-card mega dropdowns (both
      // opt-in; null/absent keep the default bar byte-identical).
      layout={siteData?.navigation?.layout ?? null}
      // Poster-pop kit (musician template #1) — the 'band' chrome extras.
      // All three are inert unless layout === 'band' (renderer-gated):
      // bandColor = the solid bar color; linkColorCycle = the per-arm accent
      // cycle; socialLinks = the band's right-cluster icon rail, fed from the
      // site's own authored socials (top-level {type,link} wire shape mapped
      // to the renderer's {platform,url} — same mapping the Footer wrapper
      // uses; no fabrication, the rail null-outs when nothing is authored).
      bandColor={siteData?.navigation?.bandColor ?? null}
      linkColorCycle={siteData?.navigation?.linkColorCycle ?? null}
      socialLinks={toRendererSocialLinks(siteData?.socialLinks)}
      // Ansel kit (bakery template #3) — the boutique utility-header extras
      // (all boutique-only; null/absent keep every other layout byte-identical).
      brandKicker={siteData?.navigation?.brandKicker ?? null}
      // Release E F917 hookups (engine 1.104.0, the counselling kit): the lockup's second line and its
      // link, and the new-client status chip and band (the engine resolves it with booking and the
      // pages). Absent or null draws the header byte-identical.
      brandSubline={siteData?.navigation?.brand?.subline ?? null}
      brandSublineHref={siteData?.navigation?.brand?.sublineHref ?? null}
      availability={siteData?.availability ?? null}
      booking={siteData?.booking ?? null}
      centerLabel={siteData?.navigation?.centerLabel ?? null}
      utilityNote={siteData?.navigation?.utilityNote ?? null}
      dropdownStyle={siteData?.navigation?.dropdownStyle ?? null}
      // Universal (renderer 1.32.0) — resting nav link/trigger text color
      // ('accent' → brand primary, or a hex/rgb/hsl string). null/absent ⇒
      // today's chrome text, byte-identical.
      navLinkColor={siteData?.navigation?.navLinkColor ?? null}
      // REV-2 (Poilane round) — quiet uppercase text actions, right cluster.
      actions={siteData?.navigation?.actions ?? null}
      // Resale round — the net-new header SEARCH BAND (an arm in the bar that
      // opens a full-width band docked over the header). The band submits a
      // native GET form to the authored `action` + `queryParam`, so results
      // land on a REAL route (e.g. /shop?search=..., which the products
      // storefront already honours server-side). null/absent ⇒ no arm, no
      // band, byte-identical header.
      search={siteData?.navigation?.search ?? null}
      // Identity kits, taproom round: the net-new nav SWITCHER (a compact
      // chooser that routes between peer destinations, a taproom's rooms, a
      // chain's shops). A sibling of `layout`, not a member of its union, so
      // it composes with every layout. null/absent ⇒ nothing renders, byte-
      // identical header.
      switcher={siteData?.navigation?.switcher ?? null}
      // saas-1 kit (vivreal.io relaunch) — the `layout:'mega'` vehicle's two
      // knobs. Same item-18 lockstep rule as the block above: a prop threaded
      // here but not in the Studio preview wrapper
      // (Vivreal_Portal_Mobile/.../preview-shell/page.tsx) is invisible in the
      // Studio, and a prop threaded there but not here is invisible on the
      // LIVE site. Both are wired. `megaDensity` absent/null/'detailed' ⇒ the
      // roomy default; `megaFeature` absent/heading-less ⇒ no featured rail —
      // and both are ignored outright by every layout that is not 'mega', so
      // every existing site's header is byte-identical.
      megaDensity={siteData?.navigation?.megaDensity ?? null}
      megaFeature={siteData?.navigation?.megaFeature ?? null}
      // Typed in NavbarProps as of renderer 1.24.0 — spread-cast retired.
      headerWidth={siteData?.navigation?.headerWidth ?? null}
      logoHeight={siteData?.navigation?.brand?.logoHeight ?? null}
      // Item-18 lockstep, the direction that had slipped. The Studio preview
      // wrapper (Vivreal_Portal_Mobile/.../preview-shell/page.tsx) has passed
      // this since Lens-2 E and this file never did, so an author who set a
      // mobile logo height saw it in the Studio and the live site kept the
      // derived one. Absent ⇒ null ⇒ the renderer's own min(logoHeight, 64),
      // byte-identical for every site that has not set it.
      logoHeightMobile={siteData?.navigation?.brand?.logoHeightMobile ?? null}
      // H2 (renderer 1.54) — authored MINIMUM nav-row height, [40,120];
      // mobile derives as min(barHeight, 72) unless barHeightMobile is set.
      // Absent ⇒ today's logo-derived bar height, byte-identical.
      barHeight={siteData?.navigation?.barHeight ?? null}
      barHeightMobile={siteData?.navigation?.barHeightMobile ?? null}
      cartIcon={siteData?.navigation?.cartIcon ?? null}
      chrome={siteData?.chrome as 'dark' | 'light' | undefined}
      // Spread, not `surfaceAlt={undefined}`: an undefined prop still travels in
      // the RSC payload to this client bridge, so a non-Dark site would not be
      // byte-identical to 1.89.1. A Dark site always carries the key.
      {...(darkSite ? { surfaceAlt: darkSite.surfaceAlt } : {})}
      // Site-level announcement strip — rendered by the renderer INSIDE the
      // fixed header (spacer accounts for it automatically). Absent ⇒ nothing.
      announcement={siteData?.announcement ?? null}
      // Utility strip (identity kits §5.3) — same in-header contract as the
      // announcement; stacks under an 'above'-placed announcement.
      utilityStrip={siteData?.utilityStrip ?? null}
      // Renderer 1.85.0 (F-C15): with `utilityStrip.showHours` on, the strip's
      // left slot shows today's line from the business's one set of hours,
      // computed in the browser. Absent hours keep the authored text.
      hours={siteData?.businessInfo?.hours ?? null}
      timezone={siteData?.timezone}
    />
  );
};

export default Navbar;
