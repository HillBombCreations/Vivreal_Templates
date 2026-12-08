/**
 * The path the visitor sees (Release E (hosting design 6.3), R-PARK 3.3). The middleware serves a
 * site's page from `/sr/<site>/<version>/<path>`, a parked host's from `/pk/<host>`, and the edge
 * hands every request in as `/_h/<host>/<path>`; a component that reads the router's path could see
 * any of the three. `publicPathname` takes each internal prefix off, so what a component matches a
 * page against, or reports to the beacon, is the visitor's own path. Pure, so `node --test`
 * reaches it; `src/hooks/usePublicPathname.ts` is the one way a component reads the path.
 */

const INTERNAL_PREFIXES: readonly RegExp[] = [
  /^\/_h\/[^/]+(?=\/|$)/,
  /^\/sr\/[0-9a-f]{24}\/\d{1,16}(?=\/|$)/i,
  // The per-request twin of a page that carries a query (TPL-F794, gate.ts QUERY_TWIN_SEGMENT).
  /^\/~q(?=\/|$)/,
  /^\/pk\/[^/]+(?=\/|$)/,
];

export function publicPathname(pathname: string): string;
export function publicPathname(pathname: string | null): string | null;
export function publicPathname(pathname: string | null): string | null {
  if (pathname === null) return null;
  let path = pathname;
  for (const prefix of INTERNAL_PREFIXES) path = path.replace(prefix, '');
  return path === '' ? '/' : path;
}
