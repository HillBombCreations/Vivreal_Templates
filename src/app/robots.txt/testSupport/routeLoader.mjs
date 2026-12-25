// Node module-customization loader for `src/app/robots.txt/route.test.ts` only (registered there;
// `node --test` runs each test file in its own process). It makes the REAL route importable under
// plain Node, the approach of `src/app/api/indexnow/urls/testSupport/routeLoader.mjs`:
//   - `@/lib/api/siteData` (a `.tsx` index plain Node cannot load) resolves to a stand-in that hands
//     back whatever the test put in `globalThis.__robotsSiteData()`.
//   - every other `@/x` rewrites to `./src/x.ts`, so the policy, the text writer, the cache rule and
//     the floor marker are the real modules.
//   - a query on the importing module (`./route.ts?build=marketing`) is carried to
//     `@/lib/seo/robotsPolicy`, so one process can hold the policy as two builds inline it
//     (`VIVREAL_SITE_PATH_SITES` is read when that module loads).
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const SRC_ROOT = pathToFileURL(`${path.resolve(process.cwd(), 'src')}/`).href;
const SITE_DATA_STUB_URL = 'robotsrouteloader:siteData';

export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@/lib/api/siteData') return { url: SITE_DATA_STUB_URL, shortCircuit: true };
  if (specifier.startsWith('@/')) {
    const build = specifier === '@/lib/seo/robotsPolicy' && context.parentURL ? new URL(context.parentURL).search : '';
    return nextResolve(`${SRC_ROOT}${specifier.slice(2)}.ts${build}`, context);
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url === SITE_DATA_STUB_URL) {
    return { format: 'module', shortCircuit: true, source: 'export const getSiteData = async () => globalThis.__robotsSiteData();' };
  }
  return nextLoad(url, context);
}
