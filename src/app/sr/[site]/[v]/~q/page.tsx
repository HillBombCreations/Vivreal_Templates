// TPL-ISR-LIST-500: the per-request twin of the home page. No visitor's query reaches it; the server's own second
// render does (`RENDER_AGAIN_KEY` in src/lib/hosting/gate.ts), when a list on the stored home page could not load.
export const dynamic = "force-dynamic";

export { default, generateMetadata } from "@/app/sr/[site]/[v]/page";
