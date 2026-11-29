/**
 * F658 with F743 (release D; C5-06, SV-16): one size name rule across the CMS,
 * Client, the app and Templates, held by one case file copied into each repo
 * byte for byte (`test/fixtures/size-name-cases.json`, the plan's 5.3 block,
 * 1,454 bytes, sha256 pinned here; no sibling read).
 *
 * Templates' side (C): the CMS trims a size name at its source, so every key
 * Templates reads (the stored stock key, sent at checkout as the option) is
 * already a valid name; the cart looks a size up by its stored key EXACTLY, as
 * checkout does, so a padded or differently cased key never sells; and `stock:
 * {}` reads as no tracking. Each row is read through the cart's own
 * `bagLineStock`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { bagLineStock } from "./cartStock.ts";

const FILE = new URL("../../test/fixtures/size-name-cases.json", import.meta.url);
const SHA256 = "3f680e2cefb949b09437c011f54b7ddc2f3b37d536b90227b609ff85658467be";

type Cases = {
  names: Array<{ id: string; name: string; others: string[]; valid: boolean }>;
  checkout: Array<{ id: string; requested: string; storedKeys: string[]; sells: boolean }>;
  stockTracking: Array<{ id: string; stock?: unknown; tracked: boolean }>;
};

function load(bytes?: Buffer): { bytes: Buffer; cases: Cases } {
  assert.ok(existsSync(FILE), "test/fixtures/size-name-cases.json exists");
  const b = bytes ?? readFileSync(FILE);
  return { bytes: b, cases: JSON.parse(b.toString("utf8")) as Cases };
}
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** C5-06's names rule, word for word. */
function nameValid(name: unknown, others: readonly string[]): boolean {
  return typeof name === "string" && name === name.trim() && name !== "" && !name.includes(".") && !name.includes("$") && !others.includes(name);
}

test("C5-06: the case file is the plan's block, byte for byte, with 12, 4 and 5 rows", () => {
  const { bytes, cases } = load();
  assert.equal(bytes.length, 1454);
  assert.equal(sha(bytes), SHA256);
  assert.deepEqual([cases.names.length, cases.checkout.length, cases.stockTracking.length], [12, 4, 5]);
});

test("C5-06 REFUSE: a one-byte change fails the hash; a planted 1.5 lb row marked valid fails the rule", () => {
  const { bytes } = load();
  const changed = Buffer.from(bytes);
  changed[changed.length - 2] = changed[changed.length - 2] ^ 1;
  assert.notEqual(sha(changed), SHA256);
  assert.equal(nameValid("1.5 lb", []), false, "a planted valid 1.5 lb disagrees with the rule");
});

test("SV-16 C (Templates): the rule equals valid on every names row; every valid name is already its own trim", () => {
  const { cases } = load();
  for (const row of cases.names) {
    assert.equal(nameValid(row.name, row.others), row.valid, row.id);
    if (row.valid) assert.equal(row.name.trim(), row.name, `${row.id}: a source key Templates reads carries no space`);
  }
});

const sized = (keys: readonly string[], count = 3) => ({ default_price: "price_1", stock: Object.fromEntries(keys.map((k) => [k, count])) });

test("SV-16 C (Templates): the cart sells a size exactly when checkout does (the stored key, exact)", () => {
  const { cases } = load();
  for (const row of cases.checkout) {
    const cap = bagLineStock(sized(row.storedKeys), "price_1", row.requested);
    assert.equal(cap !== null, row.sells, `${row.id}: the cart and checkout disagree on "${row.requested}"`);
  }
});

test("SV-16 REFUSE: a padded checkout key never sells, and stock {} reads as no tracking", () => {
  const { cases } = load();
  assert.equal(bagLineStock(sized(["Dozen"]), "price_1", "Dozen "), null, "padded: no such size");
  for (const row of cases.stockTracking) {
    const product = { default_price: "price_1", ...(Object.hasOwn(row, "stock") ? { stock: row.stock } : {}) };
    const cap = bagLineStock(product, "price_1", "Dozen");
    assert.equal(cap !== undefined, row.tracked, `${row.id}: tracked is ${row.tracked}`);
  }
});
