/**
 * Hosting boundaries (release E, hosting design 6.3 and 6.6). One server serves many sites, so these
 * shapes, each correct on a one-site app, would serve one site's data or keys to another:
 *
 *  - `process.env.SITE_ID`, `API_KEY`, `INTERNAL_METER_KEY`, `INTERNAL_METER_GROUP_ID`,
 *    `NEXT_PUBLIC_SITE_URL` or `SITE_LIFECYCLE` (dot or bracket): a site's id, keys, origin and
 *    lifecycle come from the request and its site record (src/lib/site/currentSite.ts). Allowed only
 *    in src/lib/hosting/fixedSite.ts, the front-door builds' one reader (design 6.3, boundary 5),
 *    which reads no SITE_LIFECYCLE at all.
 *  - `export const revalidate` or `export const dynamic = 'force-static'` in a route outside `/sr/`
 *    (and the parked page's `/pk/`): Next caches those by PATH alone, so one site's icon, robots rules
 *    or calendar would be served to every other site (design 6.3 "Root routes are never cached by
 *    path", boundary 8). Every root route is dynamic and reads through the site-keyed data cache.
 *  - `usePathname` from `next/navigation` outside src/hooks/usePublicPathname.ts: under a rewrite a
 *    render can see `/sr/<site>/<version>`, `/_h/<host>` or `/pk/<host>`, so a component reads the
 *    visitor's path through that hook, which takes them off (design 6.3, review B9).
 *  - `process.env.VIVREAL_TEST_FORCE_500_FILE` (dot or bracket) outside src/lib/hosting/forced500.ts:
 *    the walk's one armed 500 (TPL-FORCED-500) is taken in one place, shared mode only, and production
 *    never sets the variable; a second reader could answer 500 without that module's one-shot.
 *
 * Every report names the check, so a reader of the lint output knows which boundary it guards.
 */

const SITE_ENV_NAMES = new Set([
  'SITE_ID',
  'API_KEY',
  'INTERNAL_METER_KEY',
  'INTERNAL_METER_GROUP_ID',
  'NEXT_PUBLIC_SITE_URL',
  'SITE_LIFECYCLE',
]);
const FIXED_SITE_MODULE = /[\\/]src[\\/]lib[\\/]hosting[\\/]fixedSite\.ts$/;
const FORCE_500_ENV_NAME = 'VIVREAL_TEST_FORCE_500_FILE';
const FORCED_500_MODULE = /[\\/]src[\\/]lib[\\/]hosting[\\/]forced500\.ts$/;
const PATHNAME_HOOK = /[\\/]src[\\/]hooks[\\/]usePublicPathname\.ts$/;
const APP_ROUTE = /[\\/]src[\\/]app[\\/]/;
const PAGE_CACHE_ALLOWED = /[\\/]src[\\/]app[\\/](sr|pk)[\\/]/;

/** The property name of `obj.name` or `obj['name']`, or null. */
function propertyName(node) {
  if (!node.computed && node.property.type === 'Identifier') return node.property.name;
  if (node.computed && node.property.type === 'Literal' && typeof node.property.value === 'string') return node.property.value;
  return null;
}

function isProcessEnv(node) {
  return (
    node.type === 'MemberExpression' &&
    node.object.type === 'Identifier' &&
    node.object.name === 'process' &&
    propertyName(node) === 'env'
  );
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Hosting boundaries: a shared server never reads one site from the process (release E, hosting design 6.3).' },
    schema: [],
    messages: {
      siteEnv:
        "process.env.{{name}}: a site's id, keys, origin and lifecycle come from the request and its site record (src/lib/site/currentSite.ts); only src/lib/hosting/fixedSite.ts reads the front-door values.",
      barePathname:
        "usePathname from next/navigation: a render under a rewrite sees the internal path; read the visitor's path with usePublicPathname (src/hooks/usePublicPathname.ts).",
      pathCache:
        "{{what}} outside /sr/ and /pk/: Next would cache this route by path alone and serve one site's answer to every other site; root routes stay dynamic.",
      forced500Env:
        'process.env.VIVREAL_TEST_FORCE_500_FILE: the walk\'s one armed 500 is taken only by src/lib/hosting/forced500.ts (takeForced500, shared mode, one-shot); production never sets it.',
    },
  },
  create(context) {
    const filename = context.filename ?? context.getFilename();
    const fixedSiteModule = FIXED_SITE_MODULE.test(filename);
    const forced500Module = FORCED_500_MODULE.test(filename);
    const rootRoute = APP_ROUTE.test(filename) && !PAGE_CACHE_ALLOWED.test(filename);
    const pathnameHook = PATHNAME_HOOK.test(filename);
    return {
      ImportDeclaration(node) {
        if (pathnameHook || node.source.value !== 'next/navigation') return;
        for (const spec of node.specifiers) {
          if (spec.type === 'ImportSpecifier' && (spec.imported.name ?? spec.imported.value) === 'usePathname') {
            context.report({ node: spec, messageId: 'barePathname' });
          }
        }
      },
      'ExportNamedDeclaration > VariableDeclaration > VariableDeclarator'(node) {
        if (!rootRoute || node.id.type !== 'Identifier') return;
        if (node.id.name === 'revalidate') {
          context.report({ node, messageId: 'pathCache', data: { what: 'export const revalidate' } });
        } else if (node.id.name === 'dynamic' && node.init?.type === 'Literal' && node.init.value === 'force-static') {
          context.report({ node, messageId: 'pathCache', data: { what: "export const dynamic = 'force-static'" } });
        }
      },
      MemberExpression(node) {
        if (!isProcessEnv(node.object)) return;
        const name = propertyName(node);
        if (name === FORCE_500_ENV_NAME && !forced500Module) context.report({ node, messageId: 'forced500Env' });
        if (fixedSiteModule) return;
        if (name && SITE_ENV_NAMES.has(name)) context.report({ node, messageId: 'siteEnv', data: { name } });
      },
    };
  },
};
