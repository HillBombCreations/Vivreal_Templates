// Node module-customization loader for `src/app/api/indexnow/urls/route.test.ts` only (registered
// there; `node --test` runs each test file in its own process). It makes the REAL route importable
// under plain Node, the approach of `src/app/api/contact/testSupport/routeLoader.mjs`:
//   - `@/lib/api/siteData` (a `.tsx` index plain Node cannot load) and `@/lib/seo/loadSitemapEntries`
//     resolve to stand-ins: a live site with no IndexNow key, so a request the route lets through is
//     answered 200 `{ eligible: false, reason: 'no_key' }` and reads no page list. The data read is
//     not what these specs prove; the signature check in front of it is, and that is the real code.
//   - `server-only` is an empty module (the shared server's resolver carries it).
//   - every other `@/x` rewrites to `./src/x.ts`, so the route, the two verifiers, the site mode, the
//     site headers and the resolver's credential slot are the real modules.
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const SRC_ROOT = pathToFileURL(`${path.resolve(process.cwd(), 'src')}/`).href;
const SITE_DATA_STUB_URL = 'indexnowrouteloader:siteData';
const SITEMAP_STUB_URL = 'indexnowrouteloader:loadSitemapEntries';
const SERVER_ONLY_STUB_URL = 'indexnowrouteloader:server-only';

export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@/lib/api/siteData') return { url: SITE_DATA_STUB_URL, shortCircuit: true };
  if (specifier === '@/lib/seo/loadSitemapEntries') return { url: SITEMAP_STUB_URL, shortCircuit: true };
  if (specifier === 'server-only') return { url: SERVER_ONLY_STUB_URL, shortCircuit: true };
  if (specifier.startsWith('@/')) return nextResolve(`${SRC_ROOT}${specifier.slice(2)}.ts`, context);
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url === SERVER_ONLY_STUB_URL) return { format: 'module', shortCircuit: true, source: 'export {};' };
  if (url === SITE_DATA_STUB_URL) {
    return {
      format: 'module',
      shortCircuit: true,
      source: `export async function getSiteData() { return { lifecycleState: 'live', domainName: 'shop.example.com' }; }`,
    };
  }
  if (url === SITEMAP_STUB_URL) {
    return {
      format: 'module',
      shortCircuit: true,
      source: `export async function loadSitemapEntries() { throw new Error('the page list is not read for a site with no key'); }`,
    };
  }
  return nextLoad(url, context);
}
