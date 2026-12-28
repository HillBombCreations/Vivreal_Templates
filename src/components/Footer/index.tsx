import {
  Footer as RendererFooter,
  deriveNav,
  deriveFooterPages,
} from '@hillbombcreations/site-renderer';
import type { PageConfig as RendererPageConfig } from '@hillbombcreations/site-renderer';
import { getSiteData } from '@/lib/api/siteData';
import { getSignedUrl } from '@/lib/api/media';
import { menuPageConfigs, toRendererSocialLinks } from '@/lib/api/composition/rendererSiteData';
import { footerHours } from '@/lib/footerHours';
import { getMenuHiddenPaths } from '@/lib/seo/getMenuHiddenPaths';
import { resolveSubscribersCollectionId, withSignupUnavailableCopy } from '@/lib/subscribe/subscribersList';

/**
 * Site footer. Thin server-side data shell around the renderer's <Footer>
 * (Group B one-footer model): fetches siteData + signed logo, threads the Q3b
 * overrides (columns / legal / hidePoweredBy / social) AND the Group-B footer
 * brand override.
 *
 * Group B chrome resolution:
 *  - The renderer renders the ONE footer from the explicit columns when present,
 *    else from the canonical derive (it runs `deriveChrome` internally when given
 *    `pageConfigs`). We pass `pageConfigs` so un-migrated sites still render.
 *  - Brand override is PER-FIELD: render value = `brand.<field>` when the KEY IS
 *    PRESENT (an empty string is an honored override → renders nothing), else
 *    inherit `businessInfo.<field>`. The renderer cannot sign URLs, so the
 *    override logo is signed HERE (mirroring the businessInfo logo) from the
 *    backend-delivered signed media object on `brand.logo`.
 *  - "Powered by Vivreal" attribution stays tier-gated.
 */
const Footer = async () => {
  const siteData = await getSiteData();

  const businessName = siteData?.businessInfo?.name || siteData?.name || '';
  // No logo ⇒ '' (the renderer gates the footer <img> on truthiness → name-only).
  // '/logo.png' does not exist in public/ — the old fallback rendered a broken
  // image on every logo-less site.
  const businessLogoUrl = getSignedUrl(siteData?.logo) || '';
  // OD-9 (F-C15): the owner's "Show this email on your site". Absent means
  // shown (VR_Client_API resolves it); `false` hides the inherited email. A
  // footer brand email the owner typed in the footer itself is their explicit
  // choice and still shows.
  const businessEmail =
    siteData?.businessInfo?.showEmail === false ? undefined : siteData?.businessInfo?.contactInfo?.email;

  // Per-field inherit/override. A key being PRESENT on `brand` (even "") is an
  // override; ABSENT inherits the businessInfo value. `Object.prototype
  // .hasOwnProperty` is what distinguishes absent from present-empty — `?.field`
  // would conflate `undefined` (absent) with a real "" override.
  const brand = siteData?.footer?.brand ?? undefined;
  const has = (k: string): boolean =>
    !!brand && Object.prototype.hasOwnProperty.call(brand, k);

  const siteName = has('name') ? (brand!.name ?? '') : businessName;
  const email = has('email') ? (brand!.email ?? '') : businessEmail;
  // Wave D — footer tagline: brand override wins, else businessInfo.description.
  const description = has('description')
    ? (brand!.description ?? '')
    : siteData?.businessInfo?.description;
  // Override logo: sign the backend-delivered media object for brand.logoKey.
  // When the override key is present but no signed media object is delivered yet
  // (backend signing pending), an empty string renders no logo (honored override).
  const logoUrl = has('logoKey')
    ? getSignedUrl(brand!.logo)
    : businessLogoUrl;

  // The menus and the derived footer columns get the home page too, as in the
  // Studio (see menuPageConfigs). Release E F3 (RW-w3-1): the columns used to get
  // `siteData.pageConfigs`, which has the home page split out, so a Home with
  // "Show in footer" on was listed in the Studio's footer and not on the live one.
  // Cast: Templates' PageConfig mirror of the renderer's.
  const menuPages = menuPageConfigs(siteData) as unknown as RendererPageConfig[];
  const navItems = deriveNav(menuPages);
  const footerPages = deriveFooterPages(menuPages);

  // Footer social overrides win over the site-level social links.
  const socialLinks =
    siteData?.footer?.socialLinks ?? toRendererSocialLinks(siteData?.socialLinks);

  // Wrinsy round (D6) — 'wordmark-crown' giant-wordmark threading. The mark's
  // media object rides `footer.wordmark` (imageKey + backend-signed media —
  // the brand.logoKey precedent); signed HERE because the renderer cannot
  // sign URLs. `text`/`lift` pass through verbatim. Cast until the SiteData
  // footer mirror lands with the next renderer bump.
  const footerWordmark = (siteData?.footer as
    | { wordmark?: { imageKey?: string; imageAlt?: string | null; image?: unknown; text?: string; lift?: number } }
    | undefined)?.wordmark;

  return (
    <RendererFooter
      siteName={siteName}
      // The legal strip must NOT inherit `siteName`. A kit whose logo IS its
      // wordmark sets `footer.brand.name: ''` (the schema-prescribed logo-only
      // override) so the brand does not print twice — which resolves siteName to
      // '' above and rendered "© 2026" with no name on every page. businessName
      // is the per-field-override-proof source.
      legalName={businessName}
      logoUrl={logoUrl}
      email={email}
      navItems={navItems}
      socialLinks={socialLinks}
      accentColor={siteData?.primary}
      tier={siteData?.tier}
      hidePoweredBy={siteData?.footer?.hidePoweredBy ?? false}
      footerColumns={siteData?.footer?.columns ?? null}
      legal={siteData?.footer?.legal ?? null}
      // Release E F917 hookup (engine 1.104.0): the practice facts under the brand (the engine drops
      // an entry with no value and draws an unsafe link as text). Absent draws byte-identical.
      facts={siteData?.footer?.facts ?? null}
      footerPages={footerPages}
      // W25 review C2 (renderer 1.85.8): seed-only pages answer 404, so their
      // links go, and so does a link to no page at all (MENU-LINKS-NO-PAGE).
      // Empty ⇒ the renderer's footer, byte-identical.
      hiddenPaths={await getMenuHiddenPaths()}
      pageConfigs={menuPages}
      chrome={siteData?.chrome as 'dark' | 'light' | undefined}
      // N-C6: a site with no list says sign ups are not open, not "valid email".
      newsletter={withSignupUnavailableCopy(
        siteData?.footerNewsletter,
        resolveSubscribersCollectionId(siteData),
      )}
      // A Bakeshop feedback round (renderer 1.34.0): footer logo render height
      // — FooterProps declares it, so it rides as a plain prop.
      logoHeight={siteData?.footer?.brand?.logoHeight ?? null}
      // Same slipped-lockstep class as `logoHeightMobile` on the Navbar, on the
      // footer side: the Studio preview wrapper has passed `brandSpan` since the
      // vivreal.io relaunch round and this file never did, so a one-column brand
      // block previewed narrow and shipped spanning two. FooterProps declares it
      // (renderer 1.65.0), so it rides as a plain prop. Absent ⇒ null ⇒ today's
      // span-2 grid, byte-identical for every site that has not set it.
      brandSpan={siteData?.footer?.brandSpan ?? null}
      // Engine 1.112.0: the owner's words for the giant wordmark picture. None, or blank ⇒ the
      // business name, as before.
      wordmarkAlt={footerWordmark?.imageAlt ?? null}
      // Renderer 1.85.0 (B2 and F-C15). Without these the fixes ship inert.
      // `palette`: the light band's muted ink is pulled to AA against this
      // site's own tokens; a palette that already passes draws byte-identical.
      // `hours` + `timezone`: the column footer's compact week and the next
      // 14 days' changes, computed in the browser. Absent hours draw as before,
      // and so does a site that keeps other hours sets (rooms, an authored
      // opening-hours block): see lib/footerHours (W25-5ca).
      palette={{
        secondary: siteData?.secondary,
        surface: siteData?.surface,
        'text-primary': siteData?.['text-primary'],
        'text-secondary': siteData?.['text-secondary'],
        // Renderer 1.95.0: the dark arm's text and the newsletter's Subscribe
        // label are judged against the site's own inverse ink.
        'text-inverse': siteData?.['text-inverse'],
      }}
      hours={footerHours(siteData)}
      timezone={siteData?.timezone}
      // Wave D + owner pass 2: these land in FooterProps on the next renderer
      // bump — drop this spread-cast then and pass them as plain props.
      {...({
        description: description ?? null,
        socialStyle: siteData?.footer?.socialStyle ?? undefined,
        newsletterPlacement: siteData?.footer?.newsletterPlacement ?? undefined,
        logoFilter: siteData?.footer?.brand?.logoFilter ?? null,
        // Levain round — centerpiece footer (centered brand+newsletter over an
        // authored background). Opt-in; absent keeps the grid byte-identical.
        variant: siteData?.footer?.variant ?? null,
        background: siteData?.footer?.background ?? null,
        // Poilâne round — wordmark-footer extras (rotating stamp seal +
        // service-ticker marquee). Opt-in; absent renders nothing. The giant
        // wordmark falls back to the BUSINESS name so a logo-only brand
        // override (name:'') doesn't blank the band.
        stamp: siteData?.footer?.stamp ?? null,
        ticker: siteData?.footer?.ticker ?? null,
        // Wrinsy round (D6): authored crown wordmark text wins; else the
        // business name keeps the wordmark/crown bands readable.
        wordmarkText: footerWordmark?.text ?? (businessName || null),
        wordmarkUrl: footerWordmark?.imageKey ? getSignedUrl(footerWordmark.image) || null : null,
        wordmarkLift: footerWordmark?.lift ?? null,
      } as Record<string, unknown>)}
    />
  );
};

export default Footer;
