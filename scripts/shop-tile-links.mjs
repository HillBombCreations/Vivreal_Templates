#!/usr/bin/env node
/**
 * shop-tile-links: D-116's end-to-end tile test (release D walk fix plan
 * revision 9). NOT in `npm test`: it reads a RUNNING site (a `next start` of a
 * real build); its pure parts are in `scripts/shopTileLinks.test.mjs`.
 *
 *   node scripts/shop-tile-links.mjs <origin> <shopPath>=<on|off> [...]
 *   e.g. node scripts/shop-tile-links.mjs http://127.0.0.1:3993 /shop=off
 *
 * For each shop page (`on`: its Detail pages are on; `off`: off, or a Home or
 * opted-out shop), it reads the page, takes every item link a tile draws
 * (`<shopPath>/<id>` inside a tile), reads each link, and judges:
 *  - REFUSE: any tile link that answers 404 fails (QA scratch-2's `/shop` drew
 *    nine, each a 404, live, D-116);
 *  - ALLOW (`on`): at least one tile link, and every one answers 200 (the
 *    product page opens);
 *  - ALLOW (`off`): no tile link at all, and no tile opens anything (engine
 *    1.104.0, release E row 269 DETAIL-PAGES-OFF-NO-CLICK: 1.103.2's in-page
 *    opener, the tile itself focusable as a link or button or an element marked
 *    `data-vivreal-tile-open` inside it, now FAILS, since its Quick view added
 *    to the cart from a product view the owner turned off).
 * Exit 0 PASS, 1 FAIL. Pressing that opener in a browser is the re-walk's (and
 * the affected-sites diff's `tile-click.mjs`), not this reader's.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** A tile's opening tag in every storefront the engine draws: the standard card ("product"), Vitrine ("offer-tile"), the looks ("look-tile"). */
const TILE_OPEN = /<(?:div|article|li)\b[^>]*data-vivreal-role="(?:product|offer-tile|look-tile)"[^>]*>/g;

/** Where the element opened at `at` (a `<div>`, `<article>` or `<li>`) closes, counting its own nesting; the end of `text` when it never does. */
function elementEnd(text, at, name) {
  const tags = new RegExp(`<(/?)${name}\\b[^>]*>`, 'g');
  tags.lastIndex = at;
  let depth = 0;
  for (let m = tags.exec(text); m; m = tags.exec(text)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return m.index + m[0].length;
  }
  return text.length;
}

/** Each tile's markup, from its opening tag to its own closing tag. */
function tileChunks(html) {
  const text = String(html);
  return [...text.matchAll(TILE_OPEN)].map((m) => {
    const name = /^<(\w+)/.exec(m[0])[1];
    return { tag: m[0], body: text.slice(m.index, elementEnd(text, m.index, name)) };
  });
}

/**
 * The item links the page's tiles draw: every `href` of the form
 * `<shopPath>/<one segment>` inside a tile's markup, in order, without repeats.
 */
export function tileLinks(html, shopPath) {
  const prefix = shopPath.replace(/\/$/, '');
  const out = [];
  for (const { body } of tileChunks(html)) {
    for (const m of body.matchAll(/href="([^"]+)"/g)) {
      const href = m[1].replace(/[?#].*$/, '');
      if (href.startsWith(`${prefix}/`) && !href.slice(prefix.length + 1).includes('/') && !out.includes(href)) out.push(href);
    }
  }
  return out;
}

/** Whether a tile opens the in-page view without a link: focusable itself as a link or button, or carrying the engine's opener. */
function opensInPage({ tag, body }) {
  if (/\brole="(?:link|button)"/.test(tag) && /\btabindex="0"/.test(tag)) return true;
  return body.includes('data-vivreal-tile-open=""');
}

/** How many tiles the page draws, and how many of them open the in-page view without a link. */
export function tileCounts(html) {
  const chunks = tileChunks(html);
  return { tiles: chunks.length, openers: chunks.filter(opensInPage).length };
}

/** The verdict for one shop: `mode` 'on' or 'off', its page's status, its counts and every link's answer. */
export function shopVerdict({ shopPath, mode, pageStatus, counts, links }) {
  const failures = [];
  if (pageStatus !== 200) return [`${shopPath} answered ${pageStatus}, so its tiles were not read`];
  if (counts.tiles === 0) failures.push(`${shopPath} draws no tile, so the check cannot see one (control)`);
  for (const link of links) if (link.status === 404) failures.push(`${shopPath}: a tile links to ${link.href}, which answers 404`);
  if (mode === 'on') {
    if (links.length === 0) failures.push(`${shopPath} (Detail pages on) draws no tile link`);
    for (const link of links) if (link.status !== 200 && link.status !== 404) failures.push(`${shopPath}: ${link.href} answers ${link.status}, not its product page`);
  } else {
    if (links.length > 0) failures.push(`${shopPath} (Detail pages off) still draws ${links.length} tile link(s)`);
    if (counts.openers > 0) failures.push(`${shopPath} (Detail pages off): ${counts.openers} of ${counts.tiles} tiles still open the in-page view`);
  }
  return failures;
}

async function read(origin, p) {
  try {
    const res = await fetch(origin + p, { redirect: 'manual', signal: AbortSignal.timeout(60_000) });
    return { status: res.status, body: await res.text() };
  } catch (err) {
    return { status: -1, body: '', error: String(err?.message ?? err) };
  }
}

async function main() {
  const [origin, ...specs] = process.argv.slice(2);
  if (!origin || specs.length === 0) {
    console.log('usage: node scripts/shop-tile-links.mjs <origin> <shopPath>=<on|off> [...]');
    process.exitCode = 1;
    return;
  }
  const failures = [];
  for (const spec of specs) {
    const [shopPath, mode] = spec.split('=');
    if (mode !== 'on' && mode !== 'off') {
      failures.push(`${spec}: say =on or =off`);
      continue;
    }
    const page = await read(origin, shopPath);
    const counts = tileCounts(page.body);
    const links = [];
    for (const href of tileLinks(page.body, shopPath)) links.push({ href, status: (await read(origin, href)).status });
    const verdict = shopVerdict({ shopPath, mode, pageStatus: page.status, counts, links });
    console.log(`${shopPath} (${mode}): page ${page.status}, tiles ${counts.tiles}, open in page ${counts.openers}, tile links ${links.length}${links.length ? ` (${links.map((l) => `${l.href} ${l.status}`).join(', ')})` : ''}: ${verdict.length ? 'FAIL' : 'PASS'}`);
    failures.push(...verdict);
  }
  for (const f of failures) console.log(`FAIL ${f}`);
  console.log(failures.length ? 'shop-tile-links: FAIL' : 'shop-tile-links: PASS');
  process.exitCode = failures.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
