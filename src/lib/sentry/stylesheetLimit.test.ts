/**
 * F676 note 3 (release D; scope-part-C.md F676): the stylesheet retry's known
 * limit, kept and written down (builder's choice between a fix and a written
 * limit). ALLOW: a sheet from this site that failed before hydration (Chromium
 * keeps an empty sheet whose cssRules read throws) counts as failed and is tried
 * again. REFUSE: a sheet from another host in the same state is NOT counted (the
 * limit), and the module says so where it decides.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stylesheetFailed } from "./stylesheetLoad.ts";

const ORIGIN = "https://shop.example";
const throwingSheet = { get cssRules(): never { throw new Error("SecurityError"); } };

test("F676 ALLOW: a failed same-site sheet (empty, cssRules throwing) counts as failed", () => {
  assert.equal(stylesheetFailed({ href: `${ORIGIN}/_next/static/a.css`, sheet: throwingSheet } as never, ORIGIN), true);
});

test("F676 REFUSE (the known limit): a failed sheet from another host is not counted, and the limit is written where it is decided", () => {
  assert.equal(stylesheetFailed({ href: "https://fonts.googleapis.com/css2?family=Inter", sheet: throwingSheet } as never, ORIGIN), false);
  const src = readFileSync(new URL("./stylesheetLoad.ts", import.meta.url), "utf8");
  assert.match(src, /KNOWN LIMIT, kept on purpose \(F676, release D/);
});
