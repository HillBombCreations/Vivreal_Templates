import type { Metadata } from "next";

/**
 * The app root's `not-found` boundary on the shared server (Release E (hosting design 6.3), U-SS-4).
 *
 * The HTML root layout lives under `/sr/[site]/[v]`, so this boundary sits above every site and
 * reads no site: Next renders it into every page's payload, before the site layout has bound its
 * site, and the site chrome it used to draw (Navbar, Footer: `getSiteData()`) then fell back to the
 * request headers and made every ISR page answer DYNAMIC_SERVER_USAGE (the first integrated build).
 * A missing page of a site is answered by `src/app/sr/[site]/[v]/not-found.tsx`, with the site's
 * chrome; this one answers only a path no site route matched.
 */
export const metadata: Metadata = {
  title: "404 Not Found",
  robots: { index: false, follow: false },
};

const RootNotFound = () => (
  <main style={{ padding: "6rem 1.5rem", textAlign: "center" }}>
    <h1>404</h1>
    <p>Page not found</p>
  </main>
);

export default RootNotFound;
