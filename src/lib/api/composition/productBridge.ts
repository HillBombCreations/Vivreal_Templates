import 'server-only';

import type { ContentItem } from '@hillbombcreations/site-renderer';
import { getProductsRead } from '@/lib/api/products';
import type { Product } from '@/types/Products';
import { getSafeFieldValue } from '@/lib/utils/variantUtils';
import { offerVariantKey } from '@/lib/detail/productOffer';

/**
 * Server-side `Product[]` → renderer `ContentItem[]` bridge for the products
 * page-template.
 *
 * Why a dedicated bridge (not the plain `getIntegrationItems`):
 *  - `getProducts` returns the richer `Product` shape (resolved `gallery`,
 *    variant maps, `default_price`, `stock`, …). The renderer's `ProductsPage`
 *    reads variant data straight off `item.raw`, so the WHOLE product must go
 *    into `raw`; the top-level scalars are the default-variant values.
 *  - Routing products through `getIntegrationItems` would drop the gallery /
 *    variant resolution that cards + detail rely on.
 *
 * This is the exact `Product → ContentItem` map the live `ProductsPageClient`
 * already applies (`ProductsPageClient/index.tsx:59-72`), hoisted server-side
 * so VR_Client_API performs the filter/sort/search that powers the controlled
 * query. The `siteLogo` fallback for `imageUrl` is intentionally NOT applied
 * here — the server builder has no `siteData`; the renderer card falls back to
 * `siteData.logo` at render time.
 */
/**
 * One provider product as the renderer's content item: the shop grid's map, and
 * (F771 A3) the product page's related row, so a related tile shows what the
 * shop's own card shows.
 */
export function productToContentItem(product: Product, integrationType: string) {
  // W1 (D14): the card's title and price are the first size that sells, the
  // size the renderer's quick add puts in the cart (`firstSellableVariant`,
  // which `offerVariantKey` mirrors). With no size listed: the first, as before.
  const defaultVariant = offerVariantKey(product.usingVariant, product.notForSaleVariants);
  return {
    id: String(product._id ?? ''),
    title: getSafeFieldValue(product, 'name', defaultVariant) ?? '',
    description: getSafeFieldValue(product, 'description', defaultVariant) ?? '',
    imageUrl: getSafeFieldValue(product, 'imageUrl', defaultVariant) || undefined,
    imageSrcSet: getSafeFieldValue(product, 'imageSrcSet', defaultVariant) || undefined,
    price: getSafeFieldValue(product, 'price', defaultVariant) ?? undefined,
    source: 'integration' as const,
    integrationType,
    raw: product as unknown as Record<string, unknown>,
    stock: product.stock,
    lowStockThreshold: product.lowStockThreshold,
  };
}

export async function getProductsAsContentItems(opts: {
  integrationType: string;
  filters?: Record<string, string>;
  search?: string;
  sort?: string;
}): Promise<{
  items: ContentItem[];
  degraded: boolean;
  /** Always false (product reads opt out of the floor); see `../degradedRead.ts`. */
  fromFloor: boolean;
  richTextImageUrls: Record<string, string>;
  /**
   * Rows read, before mapping. One-to-one here (the map below drops nothing),
   * so it always equals `items.length` — but `buildPageContext` feeds every
   * read into the same emptiness verdict, and that verdict reads
   * `sourceCount`. Omitting it would make this the one read whose count had to
   * be derived at the call site, which is the derivation `PageDataRead`
   * exists to remove.
   */
  sourceCount: number;
}> {
  // `getProductsRead`, not `getProducts`: the only consumer of this bridge is
  // `buildPageContext`, whose emptiness verdict can end in a 404. An empty
  // catalogue and a catalogue that could not be read are the same array here,
  // so the flag has to travel with the items or the verdict is drawn from an
  // absence. See ../degradedRead.ts.
  const { products, degraded, fromFloor, richTextImageUrls } = await getProductsRead({
    integrationType: opts.integrationType,
    filters: opts.filters,
    searchVal: opts.search,
    sortVal: opts.sort,
  });

  const items = products.map((product) => productToContentItem(product, opts.integrationType));

  return { items, degraded, fromFloor, richTextImageUrls, sourceCount: products.length };
}
