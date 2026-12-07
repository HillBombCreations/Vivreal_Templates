// Node module-customization loader for `src/middleware.spike.test.ts` (R-SPIKE-SERVER T4), the
// spike counterpart of ./middlewareLoader.mjs:
//   - `next/server` maps to a stand-in carrying what the spike middleware calls (`new
//     NextResponse`, `next`, `rewrite` and `redirect`, each keeping the request headers it was
//     handed, so a test reads exactly what a route would receive).
//   - `server-only` (a Next build alias, not an installed package) maps to an empty module.
//   - `@/x` rewrites to `./src/x.ts`, so every other module is the REAL code: the gate, the
//     resolver in fixture mode, the edge site map and today's guards.
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const SRC_ROOT = pathToFileURL(`${path.resolve(process.cwd(), 'src')}/`).href;
const NEXT_SERVER_STUB_URL = 'spikemiddlewaretestloader:next/server';
const EMPTY_URL = 'spikemiddlewaretestloader:empty';

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'next/server') return { url: NEXT_SERVER_STUB_URL, shortCircuit: true };
  if (specifier === 'server-only') return { url: EMPTY_URL, shortCircuit: true };
  if (specifier.startsWith('@/')) return nextResolve(`${SRC_ROOT}${specifier.slice(2)}.ts`, context);
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url === EMPTY_URL) return { format: 'module', shortCircuit: true, source: 'export {};' };
  if (url === NEXT_SERVER_STUB_URL) {
    return {
      format: 'module',
      shortCircuit: true,
      source: `
        export class NextRequest {}
        export class NextResponse {
          constructor(body, init) {
            this.kind = 'response';
            this.body = body ?? null;
            this.status = (init && init.status) || 200;
            this.headers = new Headers((init && init.headers) || {});
            this.requestHeaders = null;
            this.rewrite = null;
          }
          static next(init) {
            const response = new NextResponse(null, { status: 200 });
            response.kind = 'next';
            response.requestHeaders = (init && init.request && init.request.headers) || null;
            return response;
          }
          static rewrite(url, init) {
            const response = new NextResponse(null, { status: 200 });
            response.kind = 'rewrite';
            response.rewrite = new URL(String(url));
            response.requestHeaders = (init && init.request && init.request.headers) || null;
            return response;
          }
          static redirect(url, status) {
            const response = new NextResponse(null, { status: status || 307 });
            response.kind = 'redirect';
            response.headers.set('location', String(url));
            return response;
          }
        }
      `,
    };
  }
  return nextLoad(url, context);
}
