import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCartPrice } from "./cartPrice.ts";
import { CART_PRICE_CASES } from "./cartPrice.cases.ts";
// The renderer's compiled parser, imported by PATH: the package's exports map
// publishes only the barrel, and the barrel pulls `next/link`, which plain Node
// cannot resolve (the storefrontConfig.parity.test.ts precedent). `sale.js` has
// no imports of its own, so it loads standalone.
import { parsePrice } from "../../node_modules/@hillbombcreations/site-renderer/dist/lib/sale.js";

/**
 * H34 closed by MIRRORING the renderer's `parsePrice` rather than importing it.
 * A mirror is only safe while it agrees, so this runs both over one table. If
 * the renderer's parser changes, this goes red here instead of splitting the
 * price a product card shows from the price the bag totals.
 */
const CASES: unknown[] = CART_PRICE_CASES;

test("the bag's price parser agrees with the renderer's, case for case", () => {
  assert.ok(CASES.length >= 40, "built the table");
  for (const input of CASES) {
    assert.equal(
      parseCartPrice(input),
      parsePrice(input),
      `disagreed on ${JSON.stringify(input)}`,
    );
  }
});

test("the parity is not vacuous: most cases parse to a real number", () => {
  const parsed = CASES.filter((c) => parsePrice(c) !== undefined);
  assert.ok(
    parsed.length >= 15,
    `only ${parsed.length} cases produced a number, so agreement proves little`,
  );
});

test("the parity check can actually fail", () => {
  // A deliberately wrong parser must be caught by the same comparison, so a
  // green parity run means agreement rather than a comparison that never runs.
  const wrong = (v: unknown) => (typeof v === "string" ? Number(v) : parsePrice(v));
  const disagreements = CASES.filter((c) => {
    const a = wrong(c);
    const b = parsePrice(c);
    return !(Object.is(a, b) || (a === undefined && b === undefined));
  });
  assert.ok(disagreements.length > 0, "the comparison cannot detect a wrong parser");
});
