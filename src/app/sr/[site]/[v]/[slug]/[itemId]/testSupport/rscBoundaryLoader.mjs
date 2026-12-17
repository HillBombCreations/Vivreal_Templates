// Node module-customization loader for `../serverEngineCalls.test.ts` ONLY
// (D-W2-15). It draws the React Server Components client line the way Next's
// server bundle does: an ES module whose first statement is the `'use client'`
// directive is never evaluated on the server; each of its exports becomes a
// client reference from React's own `createClientModuleProxy` (Next's compiled
// `react-server-dom-webpack/server.node`), which throws "Attempted to call
// X() from the server but X is on the client" when a server module calls it.
// The process runs with `--conditions=react-server`, which React's server
// build requires, so `react` resolves as it does in Next's server graph.
//
// Every other module, the engine's own server-safe ones included, is the real
// file. Export names come from the compiled module text (tsc's ESM output);
// an export form this reader does not know fails the load loudly rather than
// dropping an export.
import { fileURLToPath } from 'node:url';

const PROXY_PROVIDER = 'next/dist/compiled/react-server-dom-webpack/server.node.js';

/** The source with leading comments and blank lines removed. */
function leadingCode(source) {
  let rest = source.replace(/^﻿/, '');
  for (;;) {
    const trimmed = rest.replace(/^\s+/, '');
    if (trimmed.startsWith('//')) rest = trimmed.slice(trimmed.indexOf('\n') + 1 || trimmed.length);
    else if (trimmed.startsWith('/*')) rest = trimmed.slice(trimmed.indexOf('*/') + 2);
    else return trimmed;
  }
}

function isClientModule(source) {
  return /^(['"])use client\1\s*;?/.test(leadingCode(source));
}

/** Every name the module exports, from tsc's ESM forms. */
export function exportNames(source, url) {
  const names = new Set();
  for (const m of source.matchAll(/^export\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  if (/^export\s+default\b/m.test(source)) names.add('default');
  for (const m of source.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const part of m[1].split(',')) {
      const spec = part.trim();
      if (!spec) continue;
      const alias = spec.split(/\s+as\s+/).pop().trim();
      names.add(alias);
    }
  }
  if (/^export\s*\*/m.test(source)) throw new Error(`rscBoundaryLoader: 'export *' in a client module is not read: ${url}`);
  const unread = source.match(/^export\s+(?!(?:async\s+)?(?:function|class|const|let|var|default)\b|\{|\*|type\b|interface\b)\S+/m);
  if (unread) throw new Error(`rscBoundaryLoader: unknown export form "${unread[0]}" in ${url}`);
  return [...names];
}

export async function load(url, context, nextLoad) {
  const loaded = await nextLoad(url, context);
  if (loaded.format !== 'module' || !url.startsWith('file:')) return loaded;
  const source = typeof loaded.source === 'string' ? loaded.source : Buffer.from(loaded.source).toString('utf8');
  if (!isClientModule(source)) return loaded;
  const names = exportNames(source, url);
  const lines = [
    `import { createRequire } from 'node:module';`,
    `const { createClientModuleProxy } = createRequire(${JSON.stringify(fileURLToPath(url))})(${JSON.stringify(PROXY_PROVIDER)});`,
    `const proxy = createClientModuleProxy(${JSON.stringify(url)});`,
  ];
  for (const name of names) {
    lines.push(name === 'default' ? `export default proxy.default;` : `export const ${name} = proxy[${JSON.stringify(name)}];`);
  }
  return { format: 'module', source: lines.join('\n'), shortCircuit: true };
}
