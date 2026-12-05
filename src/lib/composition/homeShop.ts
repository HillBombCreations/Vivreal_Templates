/**
 * F784 (release D, design-small-rows-D.md section 3, option A, DS26-OQ (3)): a
 * shop added to Home shows its products with working Add buttons, and no search,
 * sort or filters, and Home stays cached (it never reads the address).
 *
 * The home route composes with no component overrides, so a shop there drew the
 * engine's bare arm, which has no cart. When the home page holds a shop, its
 * compose options gain the live shop overrides, built by `makeComponents` (the
 * route passes `liveProductsOverrides(parseProductQuery({}), { holdShopControls:
 * true })`; JSX, so it cannot load here). A home page with no shop gets its input
 * back unchanged, the same object, byte for byte as before.
 */
import { pageHasShop, type QueryPageLike } from '../pages/pageReadsQuery.ts';

export function homeComposeInput<I extends { options?: object }>(
  input: I,
  homePage: QueryPageLike | null | undefined,
  makeComponents: () => unknown,
): I {
  if (!pageHasShop(homePage)) return input;
  return { ...input, options: { ...(input.options ?? {}), components: makeComponents() } };
}
