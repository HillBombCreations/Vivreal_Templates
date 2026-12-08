/**
 * Hosting boundaries (release E, hosting design 6.3 and 6.6). One server serves many sites, so these
 * shapes, each correct on a one-site app, would serve one site's data or keys to another:
 *
 *  - `process.env.SITE_ID`, `API_KEY`, `INTERNAL_METER_KEY` or `INTERNAL_METER_GROUP_ID` (dot or
 *    bracket): a site's id and keys come from the request (src/lib/site/currentSite.ts). Allowed only
 *    in src/lib/hosting/fixedSite.ts, the front-door builds' one reader (design 6.3, boundary 5).
 *
 * Every report names the check, so a reader of the lint output knows which boundary it guards.
 */

const SITE_ENV_NAMES = new Set(['SITE_ID', 'API_KEY', 'INTERNAL_METER_KEY', 'INTERNAL_METER_GROUP_ID']);
const FIXED_SITE_MODULE = /[\\/]src[\\/]lib[\\/]hosting[\\/]fixedSite\.ts$/;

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
        "process.env.{{name}}: a site's id and keys come from the request (src/lib/site/currentSite.ts); only src/lib/hosting/fixedSite.ts reads them.",
    },
  },
  create(context) {
    const filename = context.filename ?? context.getFilename();
    const fixedSiteModule = FIXED_SITE_MODULE.test(filename);
    return {
      MemberExpression(node) {
        if (fixedSiteModule || !isProcessEnv(node.object)) return;
        const name = propertyName(node);
        if (name && SITE_ENV_NAMES.has(name)) context.report({ node, messageId: 'siteEnv', data: { name } });
      },
    };
  },
};
