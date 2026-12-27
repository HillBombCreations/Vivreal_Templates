/**
 * One `Location` on every redirect (OLD-ITEM-LINKS-DOUBLED). `Location` holds one address, so a second one is never
 * added to an answer that has it: the last one written stands.
 *
 * Next 16 sends it twice for a redirect a PAGE makes (`redirect`, `permanentRedirect`) on the request that renders
 * the page: its renderer sets the header on the response and also records it with the page (`app-render.js`, the
 * redirect arm), and the page runtime then appends every recorded header to the same response
 * (`app-page-runtime.js`, `res.appendHeader`). The stored copy of that page sends one, and so does a middleware
 * redirect. API Gateway joins the two into `[/shows/x, /shows/x]`, which is no address, and the edge keeps that
 * answer, so an old link to an item led nowhere.
 *
 * Installed from `register()` (src/instrumentation.ts), before the server renders a page, on the shared server and
 * on the two front doors alike. Pass the prototype; pure of any app import, for `node --test`.
 */
import type { ServerResponse } from 'node:http';

const INSTALLED = Symbol.for('vivreal.oneLocation');

type ResponsePrototype = Pick<ServerResponse, 'appendHeader' | 'setHeader'> & { [INSTALLED]?: true };

/** Make a repeated `Location` replace the one before it, on this response prototype, once. */
export function sendOneLocation(proto: ResponsePrototype): void {
  if (proto[INSTALLED]) return;
  const append = proto.appendHeader;
  proto.appendHeader = function appendHeader(this: ServerResponse, name: string, value: string | readonly string[]) {
    if (String(name).toLowerCase() !== 'location') return append.call(this, name, value);
    return this.setHeader(name, typeof value === 'string' ? value : value[value.length - 1]);
  };
  proto[INSTALLED] = true;
}
