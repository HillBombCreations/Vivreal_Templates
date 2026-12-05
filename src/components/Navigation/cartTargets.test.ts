/**
 * F813 (release D, backlog F813; design-f749-seasonal-products.md 15 F-3): the
 * cart's Remove item and its Remove from cart button are 44 px (PH-5). The cart
 * panel's Close is F772's (cardDialogs.test.ts). Read from the comment-stripped
 * source, as CartDialog.test.ts reads it (a `use client` module the runner
 * cannot load).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const code = readFileSync(new URL("./CartDialog.tsx", import.meta.url), "utf8")
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/(^|[^:])\/\/[^\n]*/g, "$1");

/** The class list of the nearest `<button` before `marker` (its aria-label, or its text). */
function buttonClass(marker: RegExp): string {
  const at = code.search(marker);
  assert.ok(at > -1, `no ${marker} in the cart`);
  const start = code.lastIndexOf("<button", at);
  assert.ok(start > -1, `no button before ${marker}`);
  const cls = /className="([^"]+)"/.exec(code.slice(start, at));
  assert.ok(cls, `the button for ${marker} has a static class list`);
  return cls[1];
}

test("F813 ALLOW: Remove item is 44 by 44 and Remove from cart 44 tall", () => {
  const remove = buttonClass(/aria-label="Remove item"/);
  assert.match(remove, /\bh-11\b/);
  assert.match(remove, /\bw-11\b/);
  assert.match(buttonClass(/\{REMOVE_UNAVAILABLE_LABEL\}/), /\bh-11\b/);
});

test("F813 REFUSE: neither is 32 px (h-8) any more", () => {
  assert.doesNotMatch(buttonClass(/aria-label="Remove item"/), /\bh-8\b|\bw-8\b/);
  assert.doesNotMatch(buttonClass(/\{REMOVE_UNAVAILABLE_LABEL\}/), /\bh-8\b/);
});
