export type Variantable<T> = T | Record<string, T>;

export interface Product {
    _id: string;
    /** The record's own last change, ISO (discovery batch 3.3, the sitemap date). */
    updatedAt?: string;
    name: Variantable<string>;
    price: Variantable<string>;
    description: Variantable<string>;
    imageUrl: Variantable<string>;
    /** Responsive srcset of the PRIMARY image's resized variants (when the CMS
     *  has generated derivatives). Mirrors `imageUrl`'s variant shape. */
    imageSrcSet?: Variantable<string>;
    /**
     * Ordered product gallery image URLs — `string[]` for non-variant products,
     * `{ variant: string[] }` for variant products. Empty/absent ⇒ the detail
     * hero falls back to the single `imageUrl` (legacy behavior).
     */
    gallery?: Variantable<string[]>;
    /**
     * Per-gallery-image responsive srcset, index-aligned to a FLAT `gallery`
     * (string[]). Only populated for non-variant products — variant galleries
     * carry no flat srcset (the renderer detects the variant shape and skips).
     * Absent ⇒ gallery images fall back to their single source.
     */
    gallerySrcSet?: string[];
    link?: string;
    productType?: string;
    buttonLabel?: string;
    "filter-type"?: string;
    usingVariant?: {
        name: string;
        values: string[];
    };
    default_price?: Variantable<string>;
    /**
     * Provider-agnostic checkout identifier for the `products[].price` wire
     * slot (Stripe price id / Square variationId — VR_Client_API resolves the
     * provider server-side). Consumers resolve `checkoutIdentifier ??
     * default_price` so legacy Stripe products, which only carry
     * `default_price`, behave identically.
     */
    checkoutIdentifier?: Variantable<string>;
    quantityOptions?: number[];
    /** Unit label beside the quantity picker — scalar, or a per-variant map (matches `price`'s keys). */
    quantityUnit?: Variantable<string>;
    /**
     * ISO 4217 currency for `price`, when the payments provider gave us one.
     *
     * Square sets it authoritatively from the connected merchant account (its
     * own sync refuses to accept a user-supplied value), so it is real data
     * rather than a default. Stripe products never captured it, so this is
     * absent for the fleet default. Absent means UNKNOWN, never "USD": the one
     * consumer that has to publish a currency anyway is the `Offer` in
     * `components/JsonLd/schema.ts`, and it names its fallback rather than
     * hiding it here.
     */
    priceCurrency?: string;
    /** Inventory count — scalar (single-price) or a map keyed by variant value. */
    stock?: Variantable<number>;
    /**
     * Low-stock trigger: one number for the product, or (renderer 1.102.0,
     * SW-C15, F417) a map keyed by option value so each size is judged by its
     * own trigger. The renderer falls back to its global default.
     */
    lowStockThreshold?: number | Record<string, number>;
    /**
     * Public-sale DISPLAY fields (plan §5). Scalar or `Variantable<number>`
     * (per-variant sales, OQ3). Absent ⇒ not on sale. The renderer shows the
     * struck/sale price; Stripe applies the authoritative discount at checkout.
     *   - `salePercent`  whole-number percent (10 == 10% off)
     *   - `saleAmount`   fixed amount off, in CENTS
     *   - `saleStart` / `saleEnd`  ISO date strings bounding the active window
     */
    salePercent?: Variantable<number>;
    saleAmount?: Variantable<number>;
    saleStart?: string;
    saleEnd?: string;
    /** The owner's sale name ("Spring sale"). Absent when unnamed (contract C7). */
    saleName?: string;
    /**
     * W1 (D10): `false` when the item cannot be bought right now (archived in
     * Stripe); the renderer draws "Not for sale right now" in place of the buy
     * button. Computed by VR_Client_API, never stored. Absent means buyable.
     */
    purchasable?: false;
    /**
     * W1 (D14): the `usingVariant.values` that cannot be bought right now; only
     * those sizes show "Not for sale right now". Present only when non-empty.
     */
    notForSaleVariants?: string[];
    /**
     * F749 (SV-25 S2): out of season and shown, always beside `purchasable: false`;
     * the engine draws "Back on Sep 1", "Coming Dec 20" or "Season over" where Add was.
     */
    seasonOut?: { kind: 'back' | 'coming'; day: string } | { kind: 'over' };
}

export type ProductVariantKey = "name" | "price" | "description" | "imageUrl" | "imageSrcSet";

export interface Filter {
    title: string;
    filters: string[];
    key: string;
    type?: string;
}

export interface SortOption {
    key: string;
    label: string;
}

export interface Image {
    name: string;
    key: string;
    type: string;
}
