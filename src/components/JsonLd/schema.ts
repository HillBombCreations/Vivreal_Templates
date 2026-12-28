/**
 * Pure JSON-LD payload builders, split out of ./index.tsx.
 *
 * index.tsx carries JSX (the <script> component), and `node
 * --experimental-strip-types` cannot load a .tsx file at all, so anything
 * living there can only ever be covered by asserting on its source text. The
 * site-level builder below now carries a demo-safety gate, and a gate with no
 * behavioural test is exactly the failure mode review-templates-106.md B2
 * documented. Moving these two pure functions here makes the gate callable
 * from a test. index.tsx re-exports both, so every existing import of
 * `@/components/JsonLd` is unchanged.
 *
 * Imports `../../lib/og/siteOrigin.ts` directly rather than `@/lib/og/ogImage`:
 * relative + explicit extension for the test runner, and it keeps `server-only`
 * off this module so JsonLd does not become transitively server-only (a
 * component whose job is emitting a <script> tag is a plausible thing to render
 * from a client boundary someday).
 */
import type { SiteData } from '@/types/SiteData';
import type { HoursOverride, HoursRow, ReadSiteHours } from '@hillbombcreations/site-renderer';
import { unsignMediaUrl } from './unsignMediaUrl.ts';
import { isDemoSite } from '../../lib/seo/demoSafety.ts';
import { resolveSiteOrigin, resolveSitePublicBase } from '../../lib/og/siteOrigin.ts';
import { footerHours } from '../../lib/footerHours.ts';
import { seedFreeMeta } from '../../lib/seo/seedFreeText.ts';
import { resolveSiteBusinessType } from '../../lib/seo/businessTypeSchema.ts';
import { brandLogoUrl, jsonLdImage } from '../../lib/media/stableImage.ts';
import { trimEndSlashes } from '../../lib/trimSlashes.ts';

const SCHEMA_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

/** Minute of day as schema.org wants it, "09:00". */
function hhmm(minute: number): string {
  const m = ((minute % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Open and close for one row or change; closed all day is "00:00" to "00:00" (Google's own rule). */
function opensCloses(open: number | null, close: number | null): { opens: string; closes: string } | null {
  if (open === null || close === null) return { opens: '00:00', closes: '00:00' };
  return { opens: hhmm(open), closes: hhmm(close) };
}

/**
 * F-C15: the business's hours as `openingHoursSpecification`, from the SAME
 * parse every hours surface draws from (the renderer's `readSiteHours`, handed
 * in by the caller because the renderer's entry point does not load under the
 * plain-Node test runner).
 *
 * Only rows whose times were actually read (`timesKnown`) are claimed: a row
 * nobody could parse is shown on the page as written, and must never become a
 * machine-read fact. A dated change becomes its own entry with `validFrom` and
 * `validThrough`, so a closed holiday is claimed for that date only; changes
 * that ended before `today` are left out.
 */
export function openingHoursSpecification(
  hours: ReadSiteHours | null | undefined,
  today: string,
): Array<Record<string, unknown>> {
  if (!hours) return [];
  const weekly = hours.rows
    .map((row: HoursRow) => row.parsed)
    .filter((parsed): parsed is NonNullable<HoursRow['parsed']> => !!parsed && parsed.timesKnown && parsed.days.length > 0)
    .map((parsed) => ({
      '@type': 'OpeningHoursSpecification',
      dayOfWeek: parsed.days.map((d) => SCHEMA_DAYS[d]),
      ...opensCloses(parsed.open, parsed.close),
    }));
  const changes = hours.overrides
    .filter((o: HoursOverride) => o.timesKnown && o.to >= today)
    .map((o: HoursOverride) => ({
      '@type': 'OpeningHoursSpecification',
      validFrom: o.from,
      validThrough: o.to,
      ...opensCloses(o.open, o.close),
    }));
  return [...weekly, ...changes];
}

/** An https link, or nothing: `sameAs` is a public claim of identity. */
function httpsLink(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' ? url.toString() : undefined;
  } catch {
    // Not a URL at all: there is nothing to link, which is the same answer.
    return undefined;
  }
}

/**
 * BLESSED-BOWL-E (release E, plan row 36; R-BB): the networks whose bare front
 * page a kit ships as a placeholder "profile" (`https://www.instagram.com/`).
 * The engine's rule (`socialProfileUrl`, 1.104.0, not exported: its find F18);
 * `blessedBowlSameAs.test.ts` pins this copy to the engine's function.
 */
const SOCIAL_NETWORK_HOST = /(?:^|\.)(?:instagram|facebook|twitter|x|tiktok|pinterest|youtube|linkedin|threads)\.(?:com|net)$/i;

/** A social link `sameAs` may claim: https, and never a network's bare front page (no path, or only `/`). */
function socialProfileLink(value: unknown): string | undefined {
  const href = httpsLink(value);
  if (!href) return undefined;
  const { hostname, pathname } = new URL(href);
  return SOCIAL_NETWORK_HOST.test(hostname) && trimEndSlashes(pathname) === '' ? undefined : href;
}

/**
 * The site node's `@id`, `<origin>/#organization`, or `undefined` when the
 * site has no durable public origin (a demo, or no domain yet).
 *
 * Discovery batch 3.1/3.2/3.6: an Event's `organizer` and an article's
 * `author`/`publisher` point at the site node BY REFERENCE, so the business is
 * described once, in the root layout, and every page agrees with it. Same
 * origin rule as the site node's own `url`, so the reference can never name a
 * node that is not on the page.
 */
export function siteOrganizationId(siteData: SiteData): string | undefined {
  if (isDemoSite(siteData)) return undefined;
  // The ORIGIN, never the base path (F270, TP-5): one business entity across
  // the whole domain, so a help page and a marketing page name the same node.
  const origin = resolveSiteOrigin(siteData, { surface: 'durable' });
  return origin ? `${origin}/#organization` : undefined;
}

/**
 * Build the site-level JSON-LD payload (Organization or LocalBusiness +
 * WebSite). Emitted from root layout so it appears on every page.
 *
 * v5 (search R4, F-C15): a LocalBusiness also when it has hours (a business
 * with opening hours is a place people visit), with `openingHoursSpecification`,
 * `areaServed` from the towns it serves, `sameAs` carrying the Google Maps
 * listing, and the email only when the owner shows it (`showEmail`, absent
 * means shown). `hours` is `readSiteHours(businessInfo.hours)`, parsed by the
 * caller; `today` is the business's date, `YYYY-MM-DD`.
 */
export function buildSiteJsonLd(
  siteData: SiteData,
  { hours, today }: { hours?: ReadSiteHours | null; today?: string } = {},
): Array<Record<string, unknown>> {
  const siteName =
    siteData.businessInfo?.name || siteData.name || 'Website';
  const url = isDemoSite(siteData)
    ? undefined
    : resolveSitePublicBase(siteData, { surface: 'durable' }) || undefined;
  // W25f-1: a kit seed instruction never reaches search as the business description.
  const description = seedFreeMeta(siteData.businessInfo?.description);
  // Discovery batch 3.10 item 15: the logo's stable address on this site
  // (`/brand/logo`) when it has a public origin, else the unsigned form as before.
  const logoUrl = jsonLdImage(url ?? '', brandLogoUrl(url ?? ''), siteData.logo?.currentFile?.source);
  const email =
    siteData.businessInfo?.showEmail === false ? undefined : siteData.businessInfo?.contactInfo?.email;
  const phone = siteData.businessInfo?.contactInfo?.phoneNumber;
  const address = siteData.businessInfo?.address;
  const googleListing = httpsLink(siteData.businessInfo?.googleBusinessUrl);
  const socialLinks = [
    // BLESSED-BOWL-E: a kit's placeholder front page is no account of this business.
    ...(siteData.socialLinks ?? []).map((s) => socialProfileLink(s.link)).filter((link): link is string => Boolean(link)),
    ...(googleListing ? [googleListing] : []),
  ];
  const areaServed = (siteData.businessInfo?.serviceArea ?? [])
    .map((town) => (typeof town === 'string' ? town.trim() : ''))
    .filter(Boolean);
  const hoursSpec = openingHoursSpecification(hours, today ?? new Date().toISOString().slice(0, 10));
  // FP2-21 (owner call O-7): search results claim the business week only when
  // the footer draws it, i.e. when it is the site's ONE hours set. A site with
  // rooms or its own hours block would otherwise tell search one week and the
  // page another. Still a LocalBusiness: it has hours, just not one week.
  const claimsWeek = footerHours(siteData) !== null;

  const hasAddress = Boolean(
    address?.street1 || address?.city || address?.state || address?.zip
  );
  // Discovery batch 3.6: "What kind of business" names the type (Bakery,
  // Brewery, Organization...): the saved one, else the template industry's.
  // Neither keeps today's heuristic exactly: an address or hours makes a
  // LocalBusiness. See businessTypeSchema.ts.
  const businessType = resolveSiteBusinessType(siteData.businessInfo?.businessType, siteData.siteInfo);
  const isLocal = businessType ? businessType.local : hasAddress || hoursSpec.length > 0;
  // "Customers don't visit this address": the town and region stay (and the
  // towns served), the street and postcode are never published.
  const hideStreet = siteData.businessInfo?.hideStreetAddress === true;
  const shownAddress = hideStreet ? { city: address?.city, state: address?.state } : address;
  const hasShownAddress = Boolean(
    shownAddress?.street1 || shownAddress?.city || shownAddress?.state || shownAddress?.zip
  );

  const organizationId = siteOrganizationId(siteData);

  const orgBase: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': businessType ? businessType.schemaType : isLocal ? 'LocalBusiness' : 'Organization',
    ...(organizationId ? { '@id': organizationId } : {}),
    name: siteName,
    ...(url ? { url } : {}),
    ...(description ? { description } : {}),
    ...(logoUrl ? { logo: logoUrl, image: logoUrl } : {}),
    ...(email ? { email } : {}),
    ...(phone ? { telephone: phone } : {}),
    ...(socialLinks.length ? { sameAs: [...new Set(socialLinks)] } : {}),
    ...(areaServed.length ? { areaServed } : {}),
    ...(isLocal && claimsWeek && hoursSpec.length ? { openingHoursSpecification: hoursSpec } : {}),
    ...(hasShownAddress
      ? {
          address: {
            '@type': 'PostalAddress',
            ...(shownAddress?.street1
              ? {
                  streetAddress: [shownAddress.street1, shownAddress.street2]
                    .filter(Boolean)
                    .join(' '),
                }
              : {}),
            ...(shownAddress?.city ? { addressLocality: shownAddress.city } : {}),
            ...(shownAddress?.state ? { addressRegion: shownAddress.state } : {}),
            ...(shownAddress?.zip ? { postalCode: shownAddress.zip } : {}),
          },
        }
      : {}),
  };

  const websiteSchema: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: siteName,
    ...(url ? { url } : {}),
    ...(description ? { description } : {}),
  };

  // vivreal.io (business type `software-company`): the product itself. No
  // `offers`: prices are stated only where they are verified at write time
  // (the brand honesty floor), and this node is not that place.
  const softwareSchema: Record<string, unknown> | null = businessType?.softwareApplication
    ? {
        '@context': 'https://schema.org',
        '@type': 'SoftwareApplication',
        name: siteName,
        applicationCategory: 'BusinessApplication',
        operatingSystem: 'Web, iOS, Android',
        ...(url ? { url } : {}),
        ...(description ? { description } : {}),
        ...(organizationId ? { publisher: { '@id': organizationId } } : {}),
      }
    : null;

  return softwareSchema ? [orgBase, websiteSchema, softwareSchema] : [orgBase, websiteSchema];
}

/**
 * Build JSON-LD for a single content detail page. Discriminates on the page
 * `format` to pick the most appropriate schema.org type. Show pages have their
 * own builder (`./eventSchema.ts`), because an Event needs the site's time zone
 * and address to be valid at all.
 */
export interface DetailJsonLdInput {
  format?: string;
  title: string;
  description?: string;
  imageUrl?: string;
  url?: string;
  // Content-item specific (discovery batch 3.2): what decides BlogPosting,
  // Article or no item node for an item with no publishable price.
  /**
   * The item's long-form text, HTML as authored (`raw.body`, else its
   * description). Only whether any VISIBLE text is left decides anything; the
   * text itself is never emitted.
   */
  bodyText?: string;
  /** An `author` field on the item itself, published as a `Person`. */
  itemAuthor?: string;
  /** The site node's `@id` (`siteOrganizationId`), for `author`/`publisher`. */
  organizationId?: string;
  /** The business name, the author when there is neither of the two above. */
  organizationName?: string;
  // Product-specific
  /**
   * The authored price. `objectValue` is Mongo Mixed, so this is whatever the
   * CMS wrote: "9.00", 9, a Square-synced "8.50", an owner-typed "$9.00", or
   * free text like "From $12". What is publishable is decided by `asOfferPrice`.
   */
  price?: number | string;
  /**
   * ISO 4217 code for `price`, when the payments provider actually gave us one.
   *
   * Square sets it authoritatively from the connected merchant account and it
   * survives all the way to this repo. Stripe products never captured it, so
   * for the fleet default this is absent and the Offer falls back to
   * `DEFAULT_OFFER_CURRENCY`. See that constant for why a fallback exists here
   * at all when `availability` below gets none.
   */
  currency?: string;
  /**
   * Whether the item can be bought right now, for a product that TRACKS stock.
   *
   * `undefined` means untracked, and untracked means omit the field: an absent
   * `availability` is legal in the vocabulary and asserts nothing, while a
   * present one is a claim Google acts on. This used to be hard-coded to
   * `InStock` for every product on the fleet, so a sold-out product could ship
   * a visible "Out of stock" button and an in-stock claim in the same HTML
   * document.
   *
   * The caller computes it with the renderer's own `computeProductStockState`,
   * the function that draws that button, so the claim and the button are
   * derived from one place and cannot disagree.
   */
  inStock?: boolean;
  sku?: string;
  // Article-specific
  authorName?: string;
  datePublished?: string;
  /** R4: when the item last changed (an ISO string); Article `dateModified`. */
  dateModified?: string;
  // Recipe-specific. Ingredients and steps are the AUTHORED lines, verbatim:
  // `recipeIngredient` wants exactly "500g bread flour", not a parsed
  // {amount, unit, item} we would only have to re-join.
  recipeIngredients?: string[];
  recipeInstructions?: string[];
  /** Whole minutes. Absent or zero ⇒ the field is omitted entirely. */
  prepMinutes?: number;
  cookMinutes?: number;
  /** Rising / proving / chilling. Has no schema.org field of its own; it is
   *  part of `totalTime`, which is why bread needs it. */
  restMinutes?: number;
  /** "1 loaf", "15 pieces". */
  recipeYield?: string;
  /**
   * A STABLE, publicly fetchable URL for the same picture `imageUrl` names,
   * used for `image` when present.
   *
   * `unsignMediaUrl` (see its doc comment) makes a media URL non-expiring by
   * stripping the CloudFront signature, and is honest that on THIS
   * distribution the stripped form 403s just like an expired one: the JSON-LD
   * `image` field is unusable today "regardless of approach". That is an
   * accepted degradation for the other shapes, where the image is optional and
   * the rest of the record still indexes.
   *
   * It is not acceptable for a Recipe. Google requires an image, an
   * unfetchable one means no rich result, and "your recipes can show up in
   * Google with your photo next to them" is the entire owner-facing promise.
   * The `/og/<slug>/<itemId>` route is the URL that solves it: it is public,
   * it never expires, and it re-signs and re-fetches the item's media on every
   * request, so what a crawler pulls tomorrow is the picture she uploaded.
   *
   * The Recipe/Article decision is still made on `imageUrl`, so a recipe with
   * no photo of its own is still an Article — this field changes where the
   * picture is READ from, never whether one exists.
   */
  durableImageUrl?: string;
}

/**
 * Minutes → an ISO 8601 duration (`PT45M`, `PT1H`, `PT13H5M`).
 *
 * Returns undefined for absent, zero, or anything not a positive finite
 * number, so a caller can spread the result away rather than emit `PT0M` —
 * a recipe with no rising time must have no rising time, not a zero one.
 *
 * This is the MACHINE-readable form and is deliberately not the human one:
 * the owner-facing strip renders "13 hrs 5 mins".
 */
export function toIso8601Duration(minutes: number | undefined): string | undefined {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) {
    return undefined;
  }
  const whole = Math.floor(minutes);
  const hours = Math.floor(whole / 60);
  const mins = whole % 60;
  return `PT${hours ? `${hours}H` : ''}${mins ? `${mins}M` : ''}`;
}

/**
 * A calendar date we are willing to publish as `datePublished`.
 *
 * `objectValue` is Mongo Mixed, so the stored value is whatever the CMS wrote:
 * an ISO date, an ISO timestamp, or free text like "Autumn 2026". Emitting the
 * last one would fail validation for the whole recipe, so only a leading
 * `YYYY-MM-DD` is accepted.
 */
function asPublishDate(value: string | undefined): string | undefined {
  return value && /^\d{4}-\d{2}-\d{2}/.test(value) ? value : undefined;
}

/**
 * A price we are willing to publish inside an `Offer`.
 *
 * Same reasoning and the same shape as `asPublishDate` above: `objectValue` is
 * Mongo Mixed, so the stored price is whatever the CMS wrote. schema.org wants
 * the number alone, with no currency symbol and no thousands separator.
 *
 * The portal's collection editor stores a price as the owner typed it, so the
 * fleet's collection items read `"$9.50"` or `"$1,200.00"`, not `"9.50"`.
 * Refusing those left every collection-backed item publishing a bare `Thing`
 * while its page showed a price (v6 D10). So exactly one leading `$` and
 * correctly grouped thousands commas are accepted, and both are removed from
 * the published number. Accepting the `$` adds no currency guess: a collection
 * item never carries a currency, so it falls back to `DEFAULT_OFFER_CURRENCY`,
 * the same USD a bare `9.50` already got.
 *
 * Everything else is still REJECTED rather than repaired, the call
 * `asPublishDate` makes for "Autumn 2026": ranges and prefixes ("From $12",
 * "$9-$12"), units ("$12.75/unit", "9 USD"), words, other currency symbols, a
 * space after the `$`, and misplaced commas ("9,00" is a European decimal, not
 * nine hundred). A rejected price takes the branch a product with no price at
 * all already takes (an article, or no item node): no rich result, but a valid
 * document.
 */
export function asOfferPrice(value: number | string | undefined): string | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? String(value) : undefined;
  }
  if (typeof value !== 'string') return undefined;
  const match = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?$/.exec(value.trim());
  if (!match) return undefined;
  return `${match[1].replace(/,/g, '')}${match[2] ?? ''}`;
}

/**
 * The currency an `Offer` falls back to when the payments provider never gave
 * us one.
 *
 * This is a guess, it is named so that it reads as one, and it is kept anyway.
 * The asymmetry with `availability` is not an inconsistency, it is the
 * vocabulary: an `Offer` carrying a `price` must also carry a `priceCurrency`,
 * so there is no assert-nothing option here the way there is for availability.
 * The choices are a real value, a guess, or no `Offer` at all.
 *
 * Dropping the Offer is the honest third option and it is not this change's to
 * take. Stripe is the fleet default and never captured a currency, so removing
 * the fallback would delete the price from every Stripe product's structured
 * data across the whole fleet on the next promote-stable. That is a real SEO
 * change with its own blast radius, not a side effect of fixing a false
 * in-stock claim.
 *
 * What DID change is that a real currency now wins wherever one exists. Square
 * carries `priceCurrency` from the connected merchant account through
 * VR_CMS_API and VR_Client_API into this repo, where the allowlist in
 * `lib/api/products/transformProduct.ts` was dropping it; it is now threaded
 * through. Capturing it for Stripe is a VR_CMS_API sync change plus a backfill
 * of every existing product, which is why it is reported rather than faked.
 */
export const DEFAULT_OFFER_CURRENCY = 'USD';

/**
 * An ISO 4217 code we are willing to publish, or `undefined`.
 *
 * A Square item with a variable price stores `priceCurrency: ""` (observed in
 * prod), and an empty or malformed code in an `Offer` is worse than the
 * fallback: it fails validation instead of merely being possibly wrong.
 */
function asPriceCurrency(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && /^[A-Za-z]{3}$/.test(trimmed) ? trimmed.toUpperCase() : undefined;
}

/**
 * `availability`, or nothing at all.
 *
 * Untracked (`undefined`) omits the field. `Product.stock` is absent for most
 * of the fleet, and absence there means the merchant never opted into inventory
 * tracking, not that everything is in stock. The old hard-coded `InStock`
 * turned that absence into a claim, which is the same mistake the degraded-read
 * work in this repo exists to stop, made against a different kind of missing
 * data.
 */
function offerAvailability(inStock: boolean | undefined): Record<string, string> {
  if (inStock === undefined) return {};
  return {
    availability: inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
  };
}

/**
 * The Article shape, used both by the `default` arm and as the Recipe arm's
 * fallback when there is no image to satisfy Google's Recipe requirements.
 */
function buildArticleJsonLd(
  base: Record<string, unknown>,
  input: DetailJsonLdInput,
): Record<string, unknown> {
  return {
    ...base,
    '@type': 'Article',
    headline: input.title,
    ...(input.authorName
      ? { author: { '@type': 'Person', name: input.authorName } }
      : {}),
    ...(input.datePublished ? { datePublished: input.datePublished } : {}),
    ...(input.dateModified ? { dateModified: input.dateModified } : {}),
  };
}

/** Google truncates a longer `headline`; schema.org has no limit of its own. */
const HEADLINE_MAX = 110;

/**
 * Whether authored HTML leaves any visible text once its tags are gone. A
 * cleared editor stores `<p></p>`, and an item made of nothing but that is not
 * an article.
 */
function hasVisibleText(html: string | undefined): boolean {
  if (typeof html !== 'string') return false;
  return html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').trim().length > 0;
}

/**
 * Discovery batch 3.2: the node for an item with NO publishable price.
 *
 * It used to be `{ '@type': 'Thing' }`, which tells a search engine nothing
 * and reads as a broken product. Now: body text and a publish date give a
 * `BlogPosting`, body text alone gives an `Article`, and anything else gives no
 * item node at all (the page keeps its BreadcrumbList). `Thing` is never
 * emitted.
 *
 * The author is the item's own `author` field as a `Person`, else the business
 * by reference to the site node, else the business by name. The publisher is
 * the site node by reference, when the site has a public origin to name it by.
 */
function buildContentItemJsonLd(
  base: Record<string, unknown>,
  input: DetailJsonLdInput,
): Record<string, unknown> | null {
  if (!hasVisibleText(input.bodyText)) return null;
  const datePublished = asPublishDate(input.datePublished);
  const author = input.itemAuthor?.trim()
    ? { '@type': 'Person', name: input.itemAuthor.trim() }
    : input.organizationId
      ? { '@id': input.organizationId }
      : input.organizationName
        ? { '@type': 'Organization', name: input.organizationName }
        : undefined;
  return {
    ...base,
    '@type': datePublished ? 'BlogPosting' : 'Article',
    headline: input.title.slice(0, HEADLINE_MAX),
    ...(datePublished ? { datePublished } : {}),
    ...(input.dateModified ? { dateModified: input.dateModified } : {}),
    ...(author ? { author } : {}),
    ...(input.organizationId ? { publisher: { '@id': input.organizationId } } : {}),
    ...(input.url ? { mainEntityOfPage: input.url } : {}),
  };
}

/**
 * The detail page's own node, or `null` when the item has nothing a search
 * engine can use (see `buildContentItemJsonLd`). A `null` is not an error: the
 * page still carries its BreadcrumbList (`withDetailBreadcrumbs`).
 */
export function buildDetailJsonLd(
  input: DetailJsonLdInput
): Record<string, unknown> | null {
  // Strip CloudFront signing params from imageUrl before embedding —
  // signed URLs expire after 300s but JSON-LD is crawler-cached for days.
  // See ./unsignMediaUrl.ts for the full rationale.
  const cleanImage = unsignMediaUrl(input.imageUrl);
  const base: Record<string, unknown> = {
    '@context': 'https://schema.org',
    name: input.title,
    ...(input.description ? { description: input.description } : {}),
    ...(cleanImage ? { image: cleanImage } : {}),
    ...(input.url ? { url: input.url } : {}),
  };

  switch (input.format) {
    case 'products':
    case 'collection-list': {
      // Only emit Product schema if we have a PUBLISHABLE price, otherwise
      // it'll fail Google's Rich Results validator. Without one the item is
      // judged as content instead (`buildContentItemJsonLd`).
      //
      // The gate used to be `input.price !== undefined`, which let an authored
      // "$9.00" through into `String(...)` and emitted exactly the invalid
      // Offer this branch exists to prevent.
      //
      // ONE `Offer`, never an `AggregateOffer`, and that is a decision rather
      // than an omission. A variant-priced product reaches here with the price
      // of the variant its page actually renders (see
      // `lib/detail/productOffer.ts`), so there is a single real price to state
      // and no range to express. `AggregateOffer` would be the wrong type even
      // if there were: schema.org defines it as aggregating offers from
      // DIFFERENT MERCHANTS, Google's product guidance says "Don't use
      // AggregateOffer to describe a set of product variants", and its merchant
      // listing guidance excludes the type entirely because "the merchant has
      // to be the seller of the product in order to be eligible". `lowPrice`
      // and `highPrice` live only on that type, which is why no range appears
      // here.
      const offerPrice = asOfferPrice(input.price);
      if (offerPrice !== undefined) {
        return {
          ...base,
          '@type': 'Product',
          ...(input.sku ? { sku: input.sku } : {}),
          offers: {
            '@type': 'Offer',
            price: offerPrice,
            priceCurrency: asPriceCurrency(input.currency) ?? DEFAULT_OFFER_CURRENCY,
            ...offerAvailability(input.inStock),
          },
        };
      }
      return buildContentItemJsonLd(base, input);
    }

    case 'recipes': {
      // Google's Recipe rich results REQUIRE an image. A photo-less recipe
      // therefore falls back to Article rather than emitting a Recipe that
      // fails validation — the same guard shape the products arm above applies
      // to a missing price, for the same reason.
      if (!cleanImage) return buildArticleJsonLd(base, input);

      // Total time is DERIVED, never authored: prep + cook + rest. One less
      // number for the owner to keep in sync, and it can never contradict its
      // own parts. Bread is why `rest` is in the sum at all — a 12 hour
      // overnight ferment is most of a loaf's total time.
      const parts = [input.prepMinutes, input.cookMinutes, input.restMinutes].filter(
        (part): part is number => typeof part === 'number' && Number.isFinite(part) && part > 0,
      );
      const totalTime = toIso8601Duration(
        parts.length ? parts.reduce((sum, part) => sum + part, 0) : undefined,
      );
      const prepTime = toIso8601Duration(input.prepMinutes);
      const cookTime = toIso8601Duration(input.cookMinutes);
      const datePublished = asPublishDate(input.datePublished);

      return {
        ...base,
        '@type': 'Recipe',
        // Overrides `base.image`. See `durableImageUrl` for why a Recipe
        // cannot ship the same knowingly-unfetchable URL the other shapes do.
        ...(input.durableImageUrl ? { image: input.durableImageUrl } : {}),
        ...(input.recipeIngredients?.length
          ? { recipeIngredient: input.recipeIngredients }
          : {}),
        ...(input.recipeInstructions?.length
          ? {
              recipeInstructions: input.recipeInstructions.map((text) => ({
                '@type': 'HowToStep',
                text,
              })),
            }
          : {}),
        ...(prepTime ? { prepTime } : {}),
        ...(cookTime ? { cookTime } : {}),
        ...(totalTime ? { totalTime } : {}),
        ...(input.recipeYield ? { recipeYield: input.recipeYield } : {}),
        // Organization, not Person: the author of a bakery's recipe is the
        // bakery. Google accepts either.
        ...(input.authorName
          ? { author: { '@type': 'Organization', name: input.authorName } }
          : {}),
        ...(datePublished ? { datePublished } : {}),
      };
    }

    default:
      return buildArticleJsonLd(base, input);
  }
}
