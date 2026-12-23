// Node module loader for `../pageLandmarks.test.ts` only: it loads the REAL page routes, with the real
// readers, header, footer and engine, and replaces only what plain node cannot run or must not reach:
//   - `src/lib/api/client.ts`: the one door to VR_Client_API. The test's fake answers each request path.
//   - `server-only` and stylesheets: empty modules.
//   - `next/headers` and `next/server`'s `connection`: no request here, so no draft and nothing to wait for.
//   - `@sentry/nextjs`: does nothing, so a render in a test reports nothing.
//   - `next/font`: Next's compiler fills these calls in; here they give a class name.
//   - `next/image`: the real one, unwrapped from the CommonJS module node hands over.
//   - `ViewTransition`: Next's own copy of React has it, the installed React does not. It draws no box.
// TypeScript is compiled with the repo's own `typescript`, because node's type stripper reads no JSX.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const SRC = path.resolve(process.cwd(), 'src');
const CLIENT = path.join(SRC, 'lib', 'api', 'client.ts');
const CORE = pathToFileURL(path.join(SRC, 'lib', 'api', 'clientFetchCore.ts')).href;
const installed = (name) => JSON.stringify(pathToFileURL(createRequire(import.meta.url).resolve(name)).href);
const REACT = installed('react');

const STUBS = {
  'stub:empty': 'export {};',
  'stub:headers': `
    export const headers = async () => new Headers();
    export const cookies = async () => ({ get: () => undefined });
    export const draftMode = async () => ({ isEnabled: false });`,
  'stub:server': 'export const connection = async () => {};',
  'stub:font': `
    const font = () => ({ className: 'font', variable: 'font', style: {} });
    export const Geist = font;
    export default font;`,
  'stub:image': `
    import image from ${installed('next/image.js')};
    export default image.default;`,
  'stub:react': `
    export * from ${REACT};
    export { default } from ${REACT};
    export const ViewTransition = ({ children }) => children;`,
  'stub:sentry': `
    export const captureException = () => '';
    export const captureMessage = () => '';
    export const flush = async () => true;
    export const withScope = () => {};
    export const logger = { info() {}, warn() {}, error() {} };`,
  'stub:client': `
    export { ApiError, isQuotaError } from ${JSON.stringify(CORE)};
    export const SITE_CACHE_TTL_SECONDS = 60;
    const read = (path) => globalThis.__pageRouteApi(path);
    export const clientFetch = async (path) => read(path);
    export const clientFetchSafe = async (path, fallback) => read(path) ?? fallback;
    export const clientFetchCached = async (path, fallback) => read(path) ?? fallback;
    export const floorAnswerFor = async () => undefined;
    export const fetchSiteVersion = async () => null;
    export const isPreviewRender = async () => false;
    export const readBotVerdict = async () => '0';`,
};
const BARE = {
  'server-only': 'stub:empty',
  'next/headers': 'stub:headers',
  'next/server': 'stub:server',
  '@sentry/nextjs': 'stub:sentry',
  'next/font/google': 'stub:font',
  'next/font/local': 'stub:font',
  'next/image': 'stub:image',
};

/** The source file `base` names, with the extension and `index` the bundler would add. */
function sourceFile(base) {
  const tries = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')];
  return tries.find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.endsWith('.css')) return { url: 'stub:empty', shortCircuit: true };
  if (BARE[specifier]) return { url: BARE[specifier], shortCircuit: true };
  const parent = context.parentURL?.startsWith('file:') ? fileURLToPath(context.parentURL) : '';
  if (specifier === 'react' && parent.startsWith(SRC)) return { url: 'stub:react', shortCircuit: true };
  const base = specifier.startsWith('@/')
    ? path.join(SRC, specifier.slice(2))
    : parent.startsWith(SRC) && specifier.startsWith('.')
      ? path.resolve(path.dirname(parent), specifier)
      : null;
  if (base) {
    const file = sourceFile(base);
    if (!file) throw new Error(`pageRouteLoader: cannot find ${specifier} from ${parent}`);
    return { url: file === CLIENT ? 'stub:client' : pathToFileURL(file).href, shortCircuit: true };
  }
  // Next has no exports map, so a bare `next/link` needs the extension under node.
  if (/^next\/[a-z-]+$|^next\/dist\/.*(?<!\.js)$/.test(specifier)) return nextResolve(`${specifier}.js`, context);
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (STUBS[url]) return { format: 'module', shortCircuit: true, source: STUBS[url] };
  if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return nextLoad(url, context);
  const file = fileURLToPath(url);
  const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  return { format: 'module', shortCircuit: true, source: outputText };
}
