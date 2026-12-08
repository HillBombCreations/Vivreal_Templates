/**
 * F793 (release D, design-small-rows-D.md section 4; T-793-1, T-793-2): a search
 * page nested under another page passes its query, as the top-level arm does
 * (F648's hold retired with the per-request twin, TPL-F794). The nested arm is a route (JSX the runner cannot load), so
 * its options are read from its comment-stripped source; the query reader is
 * called.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readLookupQuery } from "./lookupQuery.ts";

const ROUTE = readFileSync(new URL("../../app/sr/[site]/[v]/[slug]/[itemId]/page.tsx", import.meta.url), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/(^|[^:])\/\/[^\n]*/g, "$1");

/** The nested arm's renderComposedPage call: the one composing `nestedPage`. */
function nestedCall(): string {
  const m = /return renderComposedPage\(\{\s*siteData,\s*composedPage: nestedPage,([\s\S]*?)\}\);/.exec(ROUTE);
  assert.ok(m, "the nested arm composes nestedPage through renderComposedPage");
  return m[1];
}

const nestedSearch = {
  slug: "help-centre/search",
  format: "lookup",
  blocks: [{ config: { bindings: [{ sectionConfig: { queryFields: ["title"] } }] } }],
};

test("T-793-1 ALLOW: the nested arm passes lookupQuery, and a nested lookup page reads ?q=bread", () => {
  assert.match(nestedCall(), /lookupQuery: readLookupQuery\(sp, nestedPage\)/);
  assert.equal(readLookupQuery({ q: "bread" }, nestedSearch), "bread");
});

test("T-793-1 REFUSE: a nested standard page's query is undefined, so its options carry no lookupQuery", () => {
  assert.equal(readLookupQuery({ q: "bread" }, { ...nestedSearch, format: "standard" }), undefined);
});

test("T-793-2 (TPL-F794): a nested search page never holds its field; a query reaches its per-request twin", () => {
  assert.match(nestedCall(), /components: liveProductsOverrides\(productQuery, \{ holdShopControls: false \}\),/);
  assert.doesNotMatch(nestedCall(), /holdShopControls,|holdShopControls: true/);
});
