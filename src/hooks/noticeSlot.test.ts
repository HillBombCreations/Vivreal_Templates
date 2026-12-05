/**
 * F771 L2 (release D, design-f771-resale-product-page.md 5, 13; T-4 and T-7):
 * a notice is solid, sits in one of two slots per width, never over the header
 * and never over the button that raised it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as useToast from "./use-toast.ts";

const TOAST = readFileSync(new URL("../components/ui/toast.tsx", import.meta.url), "utf8");
const GLOBALS = readFileSync(new URL("../styles/globals.css", import.meta.url), "utf8");

// Phone 390: header to 89, notice 94 tall: the first (top) slot is 97 to 191.
const PHONE_FIRST = { top: 97, bottom: 191, left: 8, right: 382 };
// Computer 1440 by 900: bottom right.
const COMPUTER_FIRST = { top: 790, bottom: 884, left: 1036, right: 1424 };
const box = (top: number, bottom: number, left = 40, right = 340) => ({ top, bottom, left, right });

test("T-7 ALLOW: a pressed button that crosses the first slot sends the notice to the other", () => {
  assert.equal(typeof useToast.noticeSlot, "function", "noticeSlot is exported");
  assert.equal(useToast.noticeSlot(box(97, 145), PHONE_FIRST), "other", "Buy now just under the header: bottom slot");
  assert.equal(useToast.noticeSlot(box(600, 648), PHONE_FIRST), "first", "Buy now low on the screen: top slot");
  assert.equal(useToast.noticeSlot(box(820, 868, 1100, 1300), COMPUTER_FIRST), "other", "computer: top right");
});

test("T-7 REFUSE: no crossing, no move; no pressed button stays first", () => {
  assert.equal(typeof useToast.noticeSlot, "function", "noticeSlot is exported");
  assert.equal(useToast.noticeSlot(box(192, 240), PHONE_FIRST), "first", "just below the top slot");
  assert.equal(useToast.noticeSlot(box(1, 48), PHONE_FIRST), "first", "wholly under the header");
  assert.equal(useToast.noticeSlot(null, PHONE_FIRST), "first");
  assert.equal(useToast.noticeSlot(box(820, 868, 100, 300), COMPUTER_FIRST), "first", "beside the slot, not under it");
});

test("T-4 ALLOW: below 640 the list starts at the header's height, from 640 bottom right; the close is 44 and always shown", () => {
  assert.match(TOAST, /first: "top-\[var\(--vr-header-h,0px\)\] sm:top-auto sm:bottom-0 sm:right-0"/);
  assert.match(TOAST, /other: "bottom-\[var\(--vr-bottom-bar,0px\)\] sm:bottom-auto sm:top-0 sm:right-0"/);
  assert.match(TOAST, /bg-\[var\(--surface,#fff\)\] text-\[var\(--text-primary,#0b1220\)\]/, "a solid ground and ink");
  assert.match(TOAST, /grid h-11 w-11 place-items-center/, "close 44 by 44");
  assert.doesNotMatch(TOAST, /opacity-0/, "the close is never hidden until hover");
  assert.doesNotMatch(TOAST, /"fixed top-0 /, "the notice never sits over the header");
});

/** Colour utilities whose name Tailwind 4 knows only from an `@theme` block in globals.css. */
function themelessGrounds(src: string): string[] {
  const themed = new Set([...GLOBALS.matchAll(/--color-([a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  const names = [...src.matchAll(/(?<![\w-])(?:bg|text|border)-([a-z]+(?:-[a-z]+)*)(?=[\s"'`])/g)].map((m) => m[1]);
  const builtIn = /^(black|white|transparent|current|inherit|red|green|blue|gray|slate|zinc|neutral|stone|amber|yellow|orange|emerald|teal|cyan|sky|indigo|violet|purple|fuchsia|pink|rose|lime)(-\d+)?$|^(l|r|t|b|x|y|s|e|\d+|solid|dashed|none|left|right|center|xs|sm|base|lg|xl|\dxl)$/;
  return names.filter((n) => !builtIn.test(n) && !themed.has(n));
}

test("T-4 ALLOW: every colour class on the notice draws CSS (no class that needs a theme this site lacks)", () => {
  assert.deepEqual(themelessGrounds(TOAST), [], "a notice class names a colour no @theme defines (see-through)");
});

test("T-4 REFUSE: a planted bg-destructive, which no @theme defines here, fails the guard", () => {
  assert.deepEqual(themelessGrounds('className="border bg-destructive text-destructive-foreground"'), ["destructive", "destructive-foreground"]);
  assert.deepEqual(themelessGrounds('className="bg-background"'), ["background"]);
});

test("13 (1.4.11): the alert ink is picked against the ground", () => {
  assert.equal(typeof useToast.alertInkFor, "function", "alertInkFor is exported");
  assert.equal(useToast.alertInkFor("#FFFCF5"), "#b42318");
  assert.equal(useToast.alertInkFor(" #0C0F1A"), "#f97066");
  assert.equal(useToast.alertInkFor("rgb(12, 15, 26)"), "#f97066");
  assert.equal(useToast.alertInkFor(""), "#b42318");
});
