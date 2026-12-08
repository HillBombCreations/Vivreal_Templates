import 'server-only';
import { collectBindingTargets } from '@/lib/api/composition/bindings';
import type { PageConfig } from '@/types/SiteData';
import { collectionFloor, storefrontCollectionIds, type CollectionFloor } from './storefrontCollections';

/**
 * The server half of `./storefrontCollections.ts`: the site's storefront
 * collections, with each page's binding targets read by the one binding
 * reader. Owner decision 2 (products and prices stay out of the floor).
 */
export function storefrontCollectionsOf(pages: readonly PageConfig[] | null | undefined): ReadonlySet<string> {
  return storefrontCollectionIds(pages ?? [], (page) => collectBindingTargets(page).integrationTypes);
}

/** The floor decision for one collection read, from the site's pages. */
export function collectionFloorFor(
  pages: readonly PageConfig[] | null | undefined,
  collectionId: string,
): CollectionFloor {
  return collectionFloor(storefrontCollectionsOf(pages), collectionId);
}
