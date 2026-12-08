// TPL-F794: the per-request twin of `[slug]/page.tsx` for a request that carries a query (the gate
// rewrites it here, `QUERY_TWIN_SEGMENT` in src/lib/hosting/gate.ts). The page is the same; only the
// render differs: per request, so it reads the query (a search's `q`, a shop's filters, a schedule
// view) on every render, which an ISR render cannot (Next answers it 500).
export const dynamic = "force-dynamic";

export { default, generateMetadata } from "@/app/sr/[site]/[v]/[slug]/page";
