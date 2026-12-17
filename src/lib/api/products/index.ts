import "server-only";
import { clientFetchCached, SITE_CACHE_TTL_SECONDS, readBotVerdict } from "../client";
import { BOT_VERDICT_HEADER } from "../../botVerdict";
// A failed read and an empty catalogue are the same value once the fetch helper
// has swallowed the error, so any caller that concludes something from
// emptiness has to be told which one it got. See ../degradedRead.ts.
import { readOrDegrade } from "../degradedRead";
import { readRichTextImageUrls } from "../richTextImageUrls.ts";
// Pure raw → Product mapping lives in its own module so it can be unit-tested
// under plain Node (`node --test`) — this file is `server-only` and cannot be
// loaded there. Same split as `../collections/mapItem.ts`.
import { transformProduct } from "./transformProduct.ts";
// Same split, same reason: the query builder is pure so `node --test` can pin
// the fetch window. See that module's docblock for why the limit is explicit.
import { buildProductsQuery, PRODUCTS_FETCH_LIMIT } from "./productsQuery.ts";
import { filterKey } from "./filterKey.ts";
import { readAllPages } from "../readAllPages";
import { currentSiteId } from "../../site/currentSite";
import type { Product, Filter } from "@/types/Products";


/**
 * Cache tags for a product read. Products come from an integration object
 * (`integrationObjects?type=<type>`), so the read carries `integration:<type>`
 * (a sync/edit of that integration invalidates exactly it) plus `site:<id>` so a
 * site-wide invalidation clears it too. (Release E: the revalidate webhook is gone;
 * a save bumps the site version, which every content read carries as `v=`.)
 */
function productTags(siteId: string, type: string): string[] {
  const tags: string[] = [];
  if (siteId) tags.push(`site:${siteId}`);
  if (type) tags.push(`integration:${type}`);
  return tags;
}

/** Cache tags for a filter read (a collection's objects). */
function filterTags(siteId: string, collectionId: string): string[] {
  const tags: string[] = [];
  if (siteId) tags.push(`site:${siteId}`);
  if (collectionId) tags.push(`collection:${collectionId}`);
  return tags;
}

interface PaginatedResponse {
  items: Record<string, unknown>[];
  totalCount: number;
  /** H177 - inline rich-text image map for these items. See ./collections. */
  richTextImageUrls?: Record<string, string>;
}

function unwrapItems(raw: PaginatedResponse | Record<string, unknown>[]): Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw;
  return (raw as PaginatedResponse)?.items ?? [];
}

/**
 * H177 - the inline rich-text image map off a products read.
 *
 * Separate from `unwrapItems` rather than folded into it because that helper
 * has six callers that want items and nothing else; widening its return type
 * would churn all of them to thread a value only this path reads. A product
 * description is rich text like any other, so a storefront page needs this map
 * for the same reason a collection page does.
 */
function unwrapRichTextImageUrls(
  raw: PaginatedResponse | Record<string, unknown>[],
): Record<string, string> {
  return readRichTextImageUrls(raw);
}

export interface ProductsOpts {
  filters?: Record<string, string>;
  searchVal?: string;
  sortVal?: string;
  integrationType?: string;
  /** Rows to skip: a later page of `getAllProductsRead`. */
  skip?: number;
}

/**
 * The products read, WITH whether it actually happened.
 *
 * `getProducts` below is the value-only view of this, for the callers that have
 * no verdict to draw from an empty result. Anything that could turn "no
 * products" into a claim (the generic-format 404 in
 * `../composition/pageEmptiness.ts`, reached through the products bridge) must
 * use this one: a storefront group composes onto ordinary `grid` and `list`
 * pages, so a degraded products read can reach that 404 exactly as a degraded
 * collection read can.
 */
export async function getProductsRead(
  opts?: ProductsOpts,
): Promise<{ products: Product[]; totalCount: number; degraded: boolean; fromFloor: boolean; richTextImageUrls: Record<string, string> }> {
  const params = buildProductsQuery(opts);

  const type = opts?.integrationType || "stripe";
  // Task 14 item 3 (dashboard-insights-phase-3-capture/plan.md, D7) --
  // relay the edge-computed bot verdict on this read. A bot request served
  // from the Next.js data cache or CloudFront never reaches VR_Client_API
  // at all (both sit in front of this call), so the header only affects a
  // CACHE MISS -- which is the correct and sufficient scope: a repeat/
  // cached bot hit was never going to be captured a second time anyway.
  const botVerdict = await readBotVerdict();
  // T1: the current site, from the one site context.
  const siteId = await currentSiteId();
  const { value: raw, degraded, fromFloor } = await readOrDegrade<PaginatedResponse>(
    () => ({ items: [], totalCount: 0 }),
    (fallback) =>
      clientFetchCached<PaginatedResponse>(
        `/tenant/integrationObjects?${params}`,
        fallback,
        SITE_CACHE_TTL_SECONDS,
        { headers: { [BOT_VERDICT_HEADER]: botVerdict } },
        productTags(siteId, type),
        // Owner decision 2 (site-first-read-fallback): products and prices
        // never come from the build-time floor. A failed product read keeps
        // today's "could not load" notice.
        { floor: false }
      )
  );
  const rows = unwrapItems(raw);
  return {
    products: rows.map(transformProduct),
    totalCount: Array.isArray(raw) ? rows.length : (raw?.totalCount ?? rows.length),
    degraded,
    // Always false today (this read opts out of the floor); carried so the
    // detail route's item-miss verdict reads one flag from every source.
    fromFloor,
    richTextImageUrls: unwrapRichTextImageUrls(raw),
  };
}

/**
 * Products only. The value-only view of `getProductsRead`, kept so the callers
 * that only render what came back do not have to unwrap a flag they ignore.
 *
 * `getProductById` is NOT such a caller, and saying so would be wrong. It is a
 * client-side `.find()` over this list, so a degraded read makes it return
 * `null`, and `[slug]/[itemId]/page.tsx` turned that into `redirectOrNotFound()`
 * on every product detail URL on the site. That was the same manufactured 404
 * this change set exists to remove, on a different route, and it is why
 * `getProductByIdRead` below exists.
 */
export async function getProducts(opts?: ProductsOpts): Promise<Product[]> {
  return (await getProductsRead(opts)).products;
}

/**
 * Every product of the provider, paged past VR_Client_API's 100-row read (v5
 * search R4). The detail route and the page list both read through this, so a
 * shop's 101st product has a detail page and a line in the page list. Each
 * page is the same cached read the shop listing makes (the first page's key
 * is byte-identical to it). See `../readAllPages.ts`.
 */
export async function getAllProductsRead(
  integrationType?: string,
): Promise<{ products: Product[]; degraded: boolean; fromFloor: boolean; truncated: boolean; richTextImageUrls: Record<string, string> }> {
  const richTextImageUrls: Record<string, string> = {};
  let fromFloor = false;
  const all = await readAllPages<Product>(async (skip) => {
    const page = await getProductsRead({ integrationType, ...(skip ? { skip } : {}) });
    Object.assign(richTextImageUrls, page.richTextImageUrls);
    fromFloor ||= page.fromFloor;
    return { items: page.products, totalCount: page.totalCount, degraded: page.degraded };
  }, { pageSize: PRODUCTS_FETCH_LIMIT });
  return { products: all.items, degraded: all.degraded, fromFloor, truncated: all.truncated, richTextImageUrls };
}

/**
 * One product, WITH whether the list it was looked up in was actually read.
 *
 * The detail route's product arm is the caller that has a verdict to draw: on a
 * `products`-format page a miss is terminal and used to 404, and on any other
 * page carrying a storefront binding a miss falls THROUGH to the collection and
 * menu arms, which means this flag has to survive into them. Both are why it is
 * returned rather than dropped here.
 */
export async function getProductByIdRead(
  productId: string,
  integrationType?: string,
): Promise<{ product: Product | null; products: Product[]; degraded: boolean; fromFloor: boolean; richTextImageUrls: Record<string, string> }> {
  // Omitted integrationType falls back to stripe inside getProductsRead, the
  // legacy default for callers that don't know the page's payments provider.
  //
  // There is no by-id read on VR_Client_API, so this detail page can only find
  // a product inside the window `getProductsRead` asks for. That window used to
  // be the server's 20-row default, which meant a merchant's 21st product had
  // no detail page, its card linked to a 404 with no error anywhere. Then it
  // was PRODUCTS_FETCH_LIMIT (100, the server ceiling), and the 101st had the
  // same 404. v5 (search R4) reads every page instead: `getAllProductsRead`.
  const { products, degraded, fromFloor, richTextImageUrls } = await getAllProductsRead(integrationType);
  return {
    product: products.find((p) => p._id === productId) ?? null,
    // F771 A3: the shop's whole list, already read, for the product page's related row.
    products,
    degraded,
    fromFloor,
    richTextImageUrls,
  };
}

/**
 * The product only. No caller in this repo today: the detail route, which was
 * the sole one, now takes the read above because it draws a verdict from a
 * miss. Kept rather than deleted because `productsQuery.ts` documents the
 * 100-row window in terms of this function by name, and because a caller that
 * genuinely only renders what came back should not have to unwrap a flag it
 * ignores. Anything that turns `null` into "this does not exist" must not use
 * it.
 */
export async function getProductById(productId: string, integrationType?: string): Promise<Product | null> {
  return (await getProductByIdRead(productId, integrationType)).product;
}

export async function getFilters(collectionId: string): Promise<Filter[]> {
  if (!collectionId) return [];
  // T1: the current site, from the one site context.
  const siteId = await currentSiteId();
  const raw = await clientFetchCached<PaginatedResponse>(
    `/tenant/collectionObjects?collectionId=${collectionId}`,
    { items: [], totalCount: 0 },
    SITE_CACHE_TTL_SECONDS,
    undefined,
    filterTags(siteId, collectionId),
    // The storefront's filter chips. Opted out of the floor with the products
    // they filter (a storefront page is never floored for prices).
    { floor: false }
  );
  return unwrapItems(raw).map((item) => {
    const obj = (item.objectValue ?? item) as Record<string, unknown>;
    return {
      title: String(obj.title ?? ""),
      key: filterKey(obj),
      filters: Array.isArray(obj.filters) ? obj.filters.map(String) : [],
      type: obj.type ? String(obj.type) : undefined,
    };
  });
}
