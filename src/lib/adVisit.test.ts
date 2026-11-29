/**
 * F535 (release D, SV-22, QB-3 (1); scope-part-B.md F535 D3): the beacon keeps
 * the ad mark for the visit, so an ad visitor's second page counts as from the
 * ad (the rollup already counts a flagged page as paid). A plain visit is never
 * flagged. Namespace import, export asserted first.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as siteEvents from "./siteEvents.ts";

function memoryStore() {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), map };
}
const view = (search: string, adVisit: boolean) =>
  siteEvents.buildPageViewPayload({ siteId: "s", hostname: "h", path: "/p", referrer: "", width: 390, search, adVisit });

test("F535 ALLOW: an ad landing and its second page are both flagged", () => {
  assert.equal(typeof siteEvents.adVisitMarked, "function", "adVisitMarked is exported");
  const store = memoryStore();
  const landing = siteEvents.adVisitMarked("?gclid=abc123", store);
  assert.equal(landing, true);
  assert.equal(view("?gclid=abc123", landing).a, 1);
  const second = siteEvents.adVisitMarked("", store);
  assert.equal(second, true, "page 2 of the visit, no click id in its address");
  assert.equal(view("", second).a, 1);
  assert.deepEqual([...store.map.entries()], [["vr_ad_visit", "1"]], "only the yes is kept, never the click id");
});

test("F535 REFUSE: a plain visit is never flagged and stores nothing; locked storage keeps today's address rule", () => {
  assert.equal(typeof siteEvents.adVisitMarked, "function", "adVisitMarked is exported");
  const store = memoryStore();
  assert.equal(siteEvents.adVisitMarked("?utm_source=news", store), false);
  assert.equal(siteEvents.adVisitMarked("", store), false);
  assert.equal(store.map.size, 0);
  assert.equal("a" in view("", false), false, "a plain page view's payload has no a");
  const locked = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("SecurityError"); } };
  assert.equal(siteEvents.adVisitMarked("?gclid=x", locked), true, "the landing is still flagged by its address");
  assert.equal(siteEvents.adVisitMarked("", locked), false);
  assert.equal(siteEvents.adVisitMarked("", null), false);
});
