/**
 * The price shapes the cart's parser is held to. Shared by
 * `cartPrice.parity.test.ts` (the cart against the renderer) and
 * `cartUtils/addedCard.test.ts` (the "Added to your cart" card against the
 * cart line, F769), so the card and the cart are judged on one table.
 */
export const CART_PRICE_CASES: unknown[] = [
  // The H34 shapes.
  "$24.99", "$18", "$1,299.00", "24.99 USD", "USD 40", " $7.50 ", "$0.99", "12.00/lb",
  // Plain.
  "18", "18.00", "0", "-5", 42, 0, -5, 0.1,
  // Nothing parseable.
  "", "   ", "Free", "Call for pricing", "$", "-", ".", "$-", "--",
  // Numeric soup.
  "18-20", "1.2.3", "1,2,3",
  // Non-strings.
  null, undefined, {}, [], true, false, NaN, Infinity, -Infinity,
  // Separators and symbols from other locales.
  "£18.50", "€24.99", "¥1800", "18,50",
];

