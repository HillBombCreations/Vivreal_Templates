/**
 * The pure half of `queryReadGate.ts` (review B2): given Next's two work
 * stores, may this render read the address query? See that file for why.
 * Pure, so `node --test` decides it the way the route does.
 */
export function queryReadAllowed(
  unitStore: { type?: unknown } | undefined,
  workStore: { isBuildTimePrerendering?: unknown } | undefined,
): boolean {
  if (unitStore?.type === 'request') return true;
  return workStore?.isBuildTimePrerendering === true;
}

/**
 * F648 (release D, SV-23): the page must not offer a control the server will not
 * apply. True only where the page can use the query (`pageReadsQuery`) and this
 * render may not read it (a runtime regeneration of a page the build stored).
 * Then the engine's shared shop draws no search, sort or filters, and a search
 * page no search field or prompt chips (`holdShopControls`).
 */
export function shopControlsHeld(pageReadsQuery: boolean, mayReadQuery: boolean): boolean {
  return pageReadsQuery && !mayReadQuery;
}
