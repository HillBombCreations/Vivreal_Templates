/**
 * The collections whose items a storefront sells, which the floor must never
 * hold (owner decision 2, 2026-10-23: products and prices stay OUT of the
 * floor). vivreal-hq docs/bugs/site-first-read-fallback/plan.md, row 7.
 *
 * Provider products never reach the floor: their reads opt out
 * (`../products/index.ts`) and a payments type is ineligible
 * (`./eligibility.ts`). The case this module exists for is the resale shop: a
 * `products` page bound to a COLLECTION (`../../detail/storefrontSources.ts`,
 * D1), whose sellable items and prices are read through `collectionObjects`,
 * which the path alone cannot tell apart from any other collection.
 *
 * The build-time snapshot dropped those ids at build. The shared site server
 * has no build, so the decision moves to the caller (release E, F-TPL-5, main
 * thread call TPL-FLOOR-STOREFRONT-OPTOUT): every collection read names its
 * floor (`getCollectionItems`, `getAllCollectionItems`), and the caller derives
 * it here from the site's pages it already holds, so a storefront's collection
 * is read with `{ floor: false }` on every page that reads it, not only on the
 * shop's own page.
 *
 * WHICH PAGES. A storefront page is one whose item sources include the
 * payments provider (a `products` page, or any page bound to a payments
 * provider). Of those, the ones that also serve COLLECTION detail sell that
 * collection, and its id is a storefront collection. A collection-list page
 * that sells nothing (a blog, a menu) is not a storefront and stays on the
 * floor.
 *
 * Plain module, so `node --test` drives it. The page's binding targets are
 * passed in because the reader that resolves legacy bindings
 * (`../composition/bindings.ts`) imports `server-only`; `./storefrontRead.ts`
 * is the server wrapper that supplies it.
 */
import { storefrontItemSources } from '../../detail/storefrontSources.ts';
import { pageDetailCollectionId, type DetailPageLike } from '../../detail/detailCollection.ts';
import { isPaymentsProvider } from '../../payments.ts';

export interface StorefrontPageLike extends DetailPageLike {
  format?: string;
  detailPage?: { itemCollectionId?: string } | null;
}

/** Whether one collection read may be kept on, and answered from, the floor. */
export interface CollectionFloor {
  readonly floor: boolean;
}

export function storefrontCollectionIds<P extends StorefrontPageLike>(
  pages: readonly P[],
  integrationTypesOf: (page: P) => readonly string[],
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const page of pages) {
    if (!page) continue;
    const paymentsProvider = integrationTypesOf(page).find((type) => isPaymentsProvider(type));
    const sources = storefrontItemSources(page, paymentsProvider);
    if (!sources.includes('provider') || !sources.includes('collection')) continue;
    const id = page.detailPage?.itemCollectionId || pageDetailCollectionId(page);
    if (id) ids.add(id);
  }
  return ids;
}

/** A storefront's collection is never floored; every other collection read is. */
export function collectionFloor(storefront: ReadonlySet<string>, collectionId: string): CollectionFloor {
  return { floor: !storefront.has(collectionId) };
}
