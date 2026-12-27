/**
 * T-765-4 (release D, design-small-rows-D.md section 1; SV-D26-2): the engine's
 * `/links` rule (1.103.0), which the app, Secure and the Insights scan use to
 * decide whether a menu or footer link reaches a page, is held to what
 * Templates actually serves.
 *
 * ALLOW: every served address of a route file under `src/app` (outside the
 * machine routes named below, each with its reason) is a page route or one of
 * the engine's `FIXED_ROUTES`; the engine's `CHECKOUT_RESULT_SLUGS` equal
 * Templates'; and for a table of stored redirects the engine forwards a link
 * exactly when Templates' `resolveRedirect` does. REFUSE: a planted route file
 * in neither list fails, at the top or nested; a `from` of `/shop` never
 * forwards `/shop/bridge-street` (exact, one hop).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CHECKOUT_RESULT_SLUGS } from "./builtInPages.ts";
import { resolveRedirect } from "../redirects.ts";
import { deadMenuPaths } from "../seo/deadMenuPaths.ts";

/**
 * The engine's `/links` subpath (1.103.0). On an engine without it (the base,
 * 1.102.1) the stand-in is the rule as it stood before: the app's three fixed
 * routes (`Vivreal_Portal_Mobile src/lib/sites/menuTree.ts:16`) and no checkout
 * list, so the red proof fails on its assertions, not on a load error.
 */
type Links = {
  FIXED_ROUTES: readonly string[];
  CHECKOUT_RESULT_SLUGS?: readonly string[];
  linkDestination?: (href: string, pages: unknown, redirects?: unknown) => { kind: string; to?: string };
};
const links: Links = await import("@hillbombcreations/site-renderer/links").then(
  (m) => m as unknown as Links,
  () => ({ FIXED_ROUTES: ["/book", "/booking/manage", "/domains"] }),
);

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "app");
/** A site's pages live under /sr/[site]/[v] (release E, hosting design 6.3) and are served at the root, so they are walked as root addresses. */
const SITE_PAGES = path.join(APP, "sr", "[site]", "[v]");

/** Machine routes, never a menu link's destination, each with its reason. */
const MACHINE: Readonly<Record<string, string>> = Object.freeze({
  api: "server routes the site's own code calls",
  img: "picture addresses inside pages",
  og: "share card images",
  mcp: "the AI connection's endpoint",
  sitemaps: "sitemap shards a crawler reads from /sitemap.xml",
  ".well-known": "machine discovery files",
  "favicon.ico": "the browser's icon request",
  // Release E internal rewrites (hosting design 6.3), never an address a visitor or a menu names:
  pk: "the parked holding page, the gate's rewrite of a parked host's own root (A9, PARK-TPL)",
  "~q": "the per-request twin of /, /[slug] and /[slug]/[itemId] (A13, TPL-F794, TPL-ISR-LIST-500), same public addresses",
});
const MACHINE_FILES = new Set(["icon.tsx", "apple-icon.tsx", "error.tsx", "global-error.tsx", "not-found.tsx", "layout.tsx", "loading.tsx"]);
const ROUTE_FILE = /^(page\.tsx|route\.tsx?)$/;
const PAGE_ROUTES = new Set(["/", "/[slug]", "/[slug]/[itemId]", "/[...segments]"]);

/** Every served address under `dir`, as `/a/b`, from the route files Templates holds. */
function servedAddresses(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (prefix === "" && (Object.hasOwn(MACHINE, entry.name) || entry.name === "sr")) continue;
      out.push(...servedAddresses(path.join(dir, entry.name), `${prefix}/${entry.name}`));
    } else if (!MACHINE_FILES.has(entry.name) && ROUTE_FILE.test(entry.name)) {
      out.push(prefix || "/");
    }
  }
  return out;
}

function unexplained(addresses: readonly string[], fixed: readonly string[]): string[] {
  return addresses.filter((a) => !PAGE_ROUTES.has(a) && !fixed.includes(a));
}

test("T-765-4 ALLOW: every served address is a page route or one of the engine's FIXED_ROUTES", () => {
  const served = [...servedAddresses(APP), ...servedAddresses(SITE_PAGES)];
  assert.ok(served.includes("/book") && served.includes("/sitemap.xml"), "control: the walk sees known routes");
  assert.deepEqual(unexplained(served, links.FIXED_ROUTES), []);
  assert.equal(links.FIXED_ROUTES.length, 8);
});

test("T-765-4 ALLOW: the engine's checkout result slugs equal Templates'", () => {
  assert.ok(Array.isArray(links.CHECKOUT_RESULT_SLUGS), "the engine exports CHECKOUT_RESULT_SLUGS");
  assert.deepEqual([...links.CHECKOUT_RESULT_SLUGS].sort(), [...CHECKOUT_RESULT_SLUGS].sort());
});

const pages = [{ slug: "menu" }, { slug: "about" }, { slug: "shop" }];
const redirects = [{ from: "/old-menu", to: "/menu" }, { from: "/shop", to: "/about" }, { from: "/Visit/", to: "/about" }];

test("T-765-4 ALLOW: the engine forwards a link exactly when Templates' resolveRedirect does", () => {
  assert.equal(typeof links.linkDestination, "function", "the engine exports linkDestination");
  for (const href of ["/old-menu", "/old-menu/", "/old-menu?x=1", "/Visit"]) {
    const to = resolveRedirect(redirects, href);
    const d = links.linkDestination!(href, pages, redirects);
    if (to) assert.deepEqual(d.kind === "forwarded" ? d.to : null, to, href);
  }
});

test("T-765-4 REFUSE: a planted route file in neither list fails, top or nested; /shop never forwards /shop/bridge-street", () => {
  assert.deepEqual(unexplained(["/gift-cards", "/book/extra"], links.FIXED_ROUTES), ["/gift-cards", "/book/extra"]);
  assert.equal(resolveRedirect(redirects, "/shop/bridge-street"), undefined);
  assert.equal(typeof links.linkDestination, "function", "the engine exports linkDestination");
  const d = links.linkDestination!("/shop/bridge-street", pages, redirects);
  assert.notEqual(d.kind, "forwarded", "exact, one hop");
});

test("REFUSE: the header and the footer never drop a link the engine says still opens something", () => {
  assert.equal(typeof links.linkDestination, "function", "the engine exports linkDestination");
  const own = [...pages, { slug: "tour", enabled: false }];
  const hrefs = [
    "/menu", "/Menu/", "/menu/lunch", "/tour", "/old-menu", "/visit", "/book", "/domains", "/checkoutsuccess", "/", "/?a=1", "#x", "", "mailto:a@example.com",
    "https://example.com/gone", ...links.FIXED_ROUTES, "/gone", "/gone/", "/Gone-2?tab=1#top", "/gone/deep", "/old-menu/deep",
  ];
  const named = deadMenuPaths({ pageConfigs: own, redirects, navigation: { menuItems: hrefs.map((href) => ({ href })) } }, false);
  assert.deepEqual(named, ["/gone", "/Gone-2", "/gone/deep"], "the control: it does name the dead ones");
  for (const path of named) assert.equal(links.linkDestination!(path, own, redirects).kind, "gone", path);
});
