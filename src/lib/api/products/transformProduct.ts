/**
 * Pure raw-object → `Product` mapping for integration product reads.
 *
 * Extracted from `./index.ts` (which is `server-only` and imports the fetch
 * client, so it cannot be loaded under plain Node) so this dependency-free
 * logic can be unit-tested directly with the repo's `node --test` harness —
 * the same reason `lib/api/collections/mapItem.ts` lives apart from its
 * server-only callers. `index.ts` re-imports `transformProduct` for its
 * fetchers; behaviour is unchanged.
 */
// Explicit `.ts` extension (allowed by tsconfig `allowImportingTsExtensions`)
// so this module also loads under the repo's `node --test` harness, which does
// no extensionless / .js->.ts resolution — see `transformProduct.test.ts`.
import { readSeasonOut } from "../../seasonOut.ts";
import { getSignedUrl, getSrcSet } from "../media.ts";
import { sitemapDate } from "../../seo/sitemap.ts";
import type { Product, Variantable } from "@/types/Products";

/**
 * F417 (release C, SW-C15): the stored low stock threshold as the stock rules
 * read it: a finite number, or a map of the options that carry a finite number
 * (the rest are left out). Anything else is unset, as a malformed value always
 * was here.
 *
 * A LOCAL COPY of the site engine's `readLowStockThreshold` (`dist/lib/stock.js`,
 * 1.102.0), because this module runs under plain node and the package entry
 * imports `next/link`. A copy whose whole job is to agree is a drift hazard, so
 * `transformProduct.test.ts` imports the engine's real reader by relative path
 * and asserts this one agrees with it case by case, as `productOffer.ts` does
 * for the variant resolution.
 */
export function readLowStockThreshold(value: unknown): number | Record<string, number> | undefined {
  const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  if (isFiniteNumber(value)) return value;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const map: Record<string, number> = {};
  for (const [key, v] of Object.entries(value)) {
    if (isFiniteNumber(v)) map[key] = v;
  }
  return Object.keys(map).length > 0 ? map : undefined;
}

interface ResolvedProductImages {
  /** One URL per variant (or a bare string) — backward-compatible `imageUrl`. */
  primary: Variantable<string>;
  /** Ordered gallery URLs — `string[]` (non-variant) or `{ variant: string[] }`. */
  gallery: Variantable<string[]>;
}

/** Signed URLs for an array of media descriptors (each has `currentFile.source`). */
function extractSources(arr: unknown[]): string[] {
  const out: string[] = [];
  for (const d of arr) {
    const url = getSignedUrl(d);
    if (url) out.push(url);
  }
  return out;
}

/**
 * Resolve `productImage` into a backward-compatible single URL (`primary`,
 * used as `imageUrl`) plus an ordered `gallery`. VR_Client_API sets
 * `currentFile.source` on each media descriptor. Handles every shape:
 *
 *  - single descriptor          `{ ..., currentFile }`        → primary=url,  gallery=[url]
 *  - variant→single descriptor  `{ v: { currentFile }, ... }` → primary={v:url}, gallery={v:[url]}
 *  - flat gallery array         `[ { currentFile }, ... ]`    → primary=first, gallery=[urls]
 *  - variant→gallery array      `{ v: [ {currentFile}, ...] }`→ primary={v:first}, gallery={v:[urls]}
 *
 * Single-key variant maps collapse to a bare string/array, matching the prior
 * `imageUrl` behavior so existing consumers see no change.
 */
function resolveProductImages(item: Record<string, unknown>): ResolvedProductImages {
  const empty: ResolvedProductImages = { primary: "", gallery: [] };
  const objectValue = item.objectValue as Record<string, unknown> | undefined;
  if (!objectValue) return empty;
  const productImage = objectValue.productImage;
  if (!productImage) return empty;

  // Flat gallery array (non-variant, migrated/new products).
  if (Array.isArray(productImage)) {
    const urls = extractSources(productImage);
    return { primary: urls[0] ?? "", gallery: urls };
  }

  if (typeof productImage === "object") {
    const pi = productImage as Record<string, unknown>;

    // Simple product — currentFile directly on the field (legacy single image).
    const directCf = (pi.currentFile as Record<string, string> | undefined)?.source;
    if (directCf) return { primary: directCf, gallery: [directCf] };

    // Variant product — each value is a descriptor (single) or an array (gallery).
    const primaryMap: Record<string, string> = {};
    const galleryMap: Record<string, string[]> = {};
    for (const key of Object.keys(pi)) {
      const val = pi[key];
      const urls = Array.isArray(val) ? extractSources(val) : [getSignedUrl(val)].filter(Boolean) as string[];
      if (urls.length) {
        galleryMap[key] = urls;
        primaryMap[key] = urls[0];
      }
    }
    const keys = Object.keys(primaryMap);
    if (keys.length === 0) return empty;
    // Collapse single-key maps to bare values (matches prior imageUrl logic).
    if (keys.length === 1) return { primary: primaryMap[keys[0]], gallery: galleryMap[keys[0]] };
    return { primary: primaryMap, gallery: galleryMap };
  }

  return empty;
}

/**
 * Resolve the PRIMARY image's responsive `srcset`, mirroring
 * `resolveProductImages`'s primary-selection logic (same shapes + single-key
 * collapse). Returns the srcset of the first descriptor that has one as a
 * `Variantable<string>`; '' when no derivatives exist (renderer then falls back
 * to `imageUrl`).
 */
function resolvePrimarySrcSet(item: Record<string, unknown>): Variantable<string> {
  const objectValue = item.objectValue as Record<string, unknown> | undefined;
  const productImage = objectValue?.productImage;
  if (!productImage) return "";

  // Flat gallery array → first descriptor that has a signed source.
  if (Array.isArray(productImage)) {
    for (const d of productImage) {
      if (getSignedUrl(d)) return getSrcSet(d);
    }
    return "";
  }

  if (typeof productImage === "object") {
    const pi = productImage as Record<string, unknown>;
    // Simple product — currentFile directly on the field.
    if ((pi.currentFile as Record<string, string> | undefined)?.source) return getSrcSet(pi);

    // Variant product — first sourced descriptor per variant key (mirrors the
    // primaryMap built in resolveProductImages).
    const map: Record<string, string> = {};
    for (const key of Object.keys(pi)) {
      const val = pi[key];
      const arr = Array.isArray(val) ? val : [val];
      for (const d of arr) {
        if (getSignedUrl(d)) { map[key] = getSrcSet(d); break; }
      }
    }
    const keys = Object.keys(map);
    if (keys.length === 0) return "";
    if (keys.length === 1) return map[keys[0]];
    return map;
  }

  return "";
}

/**
 * Resolve the gallery's per-image srcset, INDEX-ALIGNED to a FLAT gallery — the
 * only shape `DetailProductData.gallerySrcSet` (string[]) supports. The push
 * condition mirrors {@link extractSources} exactly (`getSignedUrl(d)` truthy),
 * so position i here pairs with position i of `gallery`. Empty string fills a
 * sourced-but-derivative-less descriptor, preserving alignment. Variant
 * galleries return undefined — the renderer detects the variant shape and skips
 * srcset there.
 */
function resolveGallerySrcSet(item: Record<string, unknown>): string[] | undefined {
  const objectValue = item.objectValue as Record<string, unknown> | undefined;
  const productImage = objectValue?.productImage;
  if (!productImage) return undefined;

  // Flat gallery array — align to extractSources (sourced descriptors only).
  if (Array.isArray(productImage)) {
    const out: string[] = [];
    for (const d of productImage) {
      if (getSignedUrl(d)) out.push(getSrcSet(d) || "");
    }
    return out.length ? out : undefined;
  }

  // Simple single-image product — currentFile directly on the field
  // (gallery === [directCf], so a single-element srcset aligns).
  if (typeof productImage === "object") {
    const pi = productImage as Record<string, unknown>;
    if ((pi.currentFile as Record<string, string> | undefined)?.source) {
      return [getSrcSet(pi) || ""];
    }
  }

  // Variant products → no flat gallerySrcSet.
  return undefined;
}

/**
 * W1 (D14): the size names VR_Client_API lists as not for sale, or `undefined`.
 * A non-empty array of strings only; any other entry makes the whole field
 * absent, the renderer's own reading (`shapeDetailProduct`'s
 * `readNotForSaleVariants`), so the two can never disagree on a malformed list.
 */
function readNotForSaleVariants(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  return value.every((entry) => typeof entry === "string") ? (value as string[]) : undefined;
}

export function transformProduct(raw: Record<string, unknown>): Product {
  const objectValue = (raw.objectValue ?? {}) as Record<string, unknown>;
  const usingVariant = raw.usingVariant as Product["usingVariant"] | undefined;
  const { primary, gallery } = resolveProductImages(raw);
  const imageSrcSet = resolvePrimarySrcSet(raw);
  const gallerySrcSet = resolveGallerySrcSet(raw);

  const updatedAt = sitemapDate(raw.updatedAt);
  const notForSaleVariants = readNotForSaleVariants(raw.notForSaleVariants);
  return {
    _id: String(raw._id ?? ""),
    // Discovery batch 3.3: the sitemap lists each product with its own last
    // change. Spread so an undated record adds no key (U2, settled 10-23:
    // product dates do not churn on sync, so the date is kept).
    ...(updatedAt ? { updatedAt } : {}),
    name: (objectValue.name as Product["name"]) ?? "",
    price: (objectValue.price as Product["price"]) ?? "",
    description: (objectValue.description as Product["description"]) ?? "",
    imageUrl: primary || ((objectValue.imageUrl as Product["imageUrl"]) ?? "") as Product["imageUrl"],
    imageSrcSet,
    gallery,
    gallerySrcSet,
    link: (objectValue.link as string) ?? undefined,
    productType: (objectValue.productType as string) ?? undefined,
    buttonLabel: (objectValue.buttonLabel as string) ?? undefined,
    "filter-type": (objectValue["filter-type"] as string) ?? undefined,
    usingVariant,
    default_price: (objectValue.default_price as Product["default_price"]) ?? undefined,
    // Provider-agnostic checkout identifier (Square wiring): an authored value
    // wins, else mirror default_price (Stripe), else Square's scalar
    // variationId (Square products are single-variation — never a variant map).
    checkoutIdentifier:
      (objectValue.checkoutIdentifier as Product["checkoutIdentifier"]) ??
      (objectValue.default_price as Product["checkoutIdentifier"]) ??
      (typeof objectValue.variationId === "string" ? objectValue.variationId : undefined),
    quantityOptions: Array.isArray(objectValue.quantityOptions) ? objectValue.quantityOptions as number[] : undefined,
    quantityUnit: (objectValue.quantityUnit as Product["quantityUnit"]) ?? undefined,
    // Square writes this from the connected merchant account and it reaches
    // this repo intact (VR_Client_API projects the whole `objectValue`); this
    // allowlist was the only thing dropping it, which is why every product on
    // the fleet claimed USD in its JSON-LD. Stripe products carry no currency
    // at all, so absent stays absent: the Offer builder owns the fallback and
    // names it. A variable-price Square item stores "", which is not a currency
    // and must not read as one.
    priceCurrency:
      typeof objectValue.priceCurrency === "string" && objectValue.priceCurrency.trim()
        ? objectValue.priceCurrency.trim()
        : undefined,
    stock: (objectValue.stock as Product["stock"]) ?? undefined,
    // F417 (release C, SW-C15): one number for the product, or a map with each
    // size's own number, so the product page judges each size as the shop cards
    // do. It used to keep a number only, and a per-size map was dropped here.
    lowStockThreshold: readLowStockThreshold(objectValue.lowStockThreshold),
    // Public-sale DISPLAY fields (plan §5). Passed through verbatim — the
    // renderer's lib/sale.ts validates window/shape defensively. Display only;
    // Stripe applies the authoritative discount at checkout.
    salePercent: (objectValue.salePercent as Product["salePercent"]) ?? undefined,
    saleAmount: (objectValue.saleAmount as Product["saleAmount"]) ?? undefined,
    saleStart: typeof objectValue.saleStart === "string" ? objectValue.saleStart : undefined,
    saleEnd: typeof objectValue.saleEnd === "string" ? objectValue.saleEnd : undefined,
    // Contract C7: the owner's sale name, which every sale mark shows when set.
    // This allowlist is the only thing between it and the renderer (cards and
    // the home showcase read the Product as `raw`). Spread so an unnamed sale
    // adds no key at all; the renderer trims and caps it (`readSaleName`).
    ...(typeof objectValue.saleName === "string" && objectValue.saleName.trim()
      ? { saleName: objectValue.saleName }
      : {}),
    // W1 (D10, D14): whether it can be bought, computed by VR_Client_API from
    // the same rule checkout refuses on and put BESIDE `objectValue`. Spread so
    // a buyable item (the API sends `purchasable: true`) and an item from an
    // API without W1 both keep today's keys byte for byte; the renderer reads
    // absent as buyable. `saleState` never arrives and is never read.
    ...(raw.purchasable === false ? { purchasable: false as const } : {}),
    // F749 (SV-25 S2): a product out of season but shown (VR_Client_API #146),
    // always beside `purchasable: false`; the engine draws "Back on Sep 1" where
    // Add was. Only well formed, only on an unbuyable item; else no key at all.
    ...(raw.purchasable === false && readSeasonOut(raw.seasonOut) ? { seasonOut: readSeasonOut(raw.seasonOut) } : {}),
    ...(notForSaleVariants ? { notForSaleVariants } : {}),
  };
}
