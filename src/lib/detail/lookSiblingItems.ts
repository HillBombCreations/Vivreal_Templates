/**
 * Release E, F916: a collection item's product page handed the client component
 * the WHOLE unscoped collection (`collectionItems`), serialized into every such
 * page. Only a storefront look's own product page reads the sibling items (a
 * venue's seasons, Butter & Bloom's other bakes); the standard product page
 * never does. So the list crosses to the browser only when a look draws the
 * page, decided on the server with the engine's own answer
 * (`hasLookProductPage(shell)`, the server-safe form of the
 * `resolveProductPageShell(shell) !== null` check the renderer wrapper uses
 * for `lookShell`; the engine keys that resolver by the same id list). Pure.
 */
export function lookSiblingItems<T>(lookDrawsThePage: boolean, items: T[]): T[] | undefined {
  return lookDrawsThePage ? items : undefined;
}
