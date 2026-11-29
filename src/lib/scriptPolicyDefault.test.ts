/**
 * F707 with F532, and F766 (release D; SV-20, SV-28; design-f752-script-policy-
 * remainder.md 4.2): unset blocks, `report-only` watches only when set,
 * Plausible and Fathom are out of the loader and the policy, and the setting's
 * values are one pinned list.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as policy from "./scriptPolicy.ts";

const literals = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

test("F707 ALLOW: an unset setting reads enforce", () => {
  assert.equal(policy.scriptPolicyMode(undefined), "enforce");
  assert.equal(policy.scriptPolicyMode(" Enforce "), "enforce");
});

test("F707 REFUSE: report-only watches only when set; a blank or misspelt value fails the build", () => {
  assert.equal(policy.scriptPolicyMode("report-only"), "watch");
  assert.equal(policy.scriptPolicyMode(" REPORT-ONLY "), "watch");
  for (const bad of ["", "  ", "off", "watch", "enforced"]) assert.throws(() => policy.scriptPolicyMode(bad), /VIVREAL_SCRIPT_POLICY/, JSON.stringify(bad));
});

test("F532 REFUSE: no Plausible or Fathom host in the policy, and the loader loads neither", () => {
  const src = literals("./scriptPolicy.ts");
  assert.doesNotMatch(src, /plausible\.io|usefathom\.com/);
  const loader = literals("../components/SiteAnalytics/index.tsx");
  assert.doesNotMatch(loader, /plausible\.io|usefathom\.com/, "no third-party loader for them");
  assert.match(loader, /if \(provider !== 'google_analytics' \|\| !id\) return null;/, "a stored plausible or fathom loads nothing");
  // The scan sees a planted host.
  assert.match("https://plausible.io", /plausible\.io|usefathom\.com/);
});

test("F766 (SV-28): the setting's values are exactly enforce and report-only, and the parser takes no other", () => {
  assert.ok(Array.isArray(policy.SCRIPT_POLICY_VALUES), "SCRIPT_POLICY_VALUES is exported");
  assert.deepEqual([...policy.SCRIPT_POLICY_VALUES], ["enforce", "report-only"]);
  assert.ok(Object.isFrozen(policy.SCRIPT_POLICY_VALUES));
  assert.equal(policy.SCRIPT_POLICY_SETTING, "VIVREAL_SCRIPT_POLICY");
  for (const value of policy.SCRIPT_POLICY_VALUES) assert.doesNotThrow(() => policy.scriptPolicyMode(value), value);
  assert.throws(() => policy.scriptPolicyMode("off"), /VIVREAL_SCRIPT_POLICY/, "off is the portal's word only (4.2 rule 2)");
});
