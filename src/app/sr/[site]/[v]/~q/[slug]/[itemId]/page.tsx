// TPL-F794: the per-request twin of `[slug]/[itemId]/page.tsx` for a request that carries a query
// (a nested search page, F793), as `../page.tsx` is for `[slug]`.
export const dynamic = "force-dynamic";

export { default, generateMetadata } from "@/app/sr/[site]/[v]/[slug]/[itemId]/page";
