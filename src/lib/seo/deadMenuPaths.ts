/**
 * MENU-LINKS-NO-PAGE: the menu links into this site that open nothing, so the header and the footer
 * do not draw them. A link is named only when it is certain: anything this app cannot judge from the
 * site data in hand (another website, a phone number, an email, an anchor, a file, a page switched off,
 * an item under a page) keeps its link. The engine then hides a path in any letter case, so a path is
 * never named while a page matches it in one.
 *
 * Pure and import-light, so it runs under plain `node --test`. The server half is `getMenuHiddenPaths.ts`.
 */
import { CHECKOUT_RESULT_SLUGS } from '../pages/builtInPages.ts';
import { trimEndSlashes, trimSlashes } from '../trimSlashes.ts';

/** One menu or footer link as stored; its children are the levels under it. */
export interface MenuLink {
  href?: string | null;
  children?: readonly MenuLink[] | null;
}

/** The parts of the site data the check reads. */
export interface MenuSite {
  pageConfigs?: readonly { slug?: string | null; enabled?: boolean }[] | null;
  homePageConfig?: { slug?: string | null } | null;
  redirects?: readonly { from?: string | null }[] | null;
  navigation?: { menuItems?: readonly MenuLink[] | null } | null;
  footer?: {
    columns?: readonly { links?: readonly MenuLink[] | null }[] | null;
    legal?: { links?: readonly MenuLink[] | null } | null;
  } | null;
}

/** First path segments this app answers itself (`src/app`), with no stored page. A test reads the folders. */
const BUILT_IN_SEGMENTS: ReadonlySet<string> = new Set([
  ...CHECKOUT_RESULT_SLUGS,
  'home', 'api', 'apple-icon', 'book', 'booking', 'brand', 'domains', 'feeds', 'icon', 'img', 'mcp', 'og', 'pk', 'sitemaps', 'sr',
]);

/** `/A/b/?q#h` as `a/b`; `null` when the address cannot be read. */
function pathKey(path: string): string | null {
  try {
    return trimSlashes(decodeURIComponent(path.split(/[?#]/)[0])).toLowerCase();
  } catch {
    return null; // a malformed escape: not ours to judge
  }
}

function asList<T>(value: readonly T[] | null | undefined): readonly T[] {
  return Array.isArray(value) ? value : [];
}

/** Every link of a menu, all levels. */
function flatLinks(links: readonly MenuLink[] | null | undefined): MenuLink[] {
  return asList(links).flatMap((link) => (link ? [link, ...flatLinks(link.children)] : []));
}

/** The address a link points at (`/music`) when it opens nothing, else `null`. */
function deadPath(href: unknown, known: ReadonlySet<string>): string | null {
  if (typeof href !== 'string' || !href.startsWith('/')) return null;
  const key = pathKey(href);
  // A dot is a file (`/menu.pdf`) or another website (`//shop.com`), never a page.
  if (!key || key.includes('.')) return null;
  if (BUILT_IN_SEGMENTS.has(key.split('/', 1)[0])) return null;
  // `/shows/friday` belongs to the page `shows`: whether the item is there needs its list, so it stays.
  // Asked of each page, not of each part of the link: a link can be a very long run of slashes.
  if ([...known].some((page) => key === page || key.startsWith(`${page}/`))) return null;
  return trimEndSlashes(href.split(/[?#]/)[0]);
}

/**
 * The paths of every header and footer link that opens nothing on this site.
 * `vivrealOwnSite`: vivreal.io's address also serves the portal (`/app/login`), which this app does not
 * know, so Vivreal's own sites name nothing.
 */
export function deadMenuPaths(site: MenuSite, vivrealOwnSite: boolean): string[] {
  if (vivrealOwnSite) return [];
  const known = new Set<string>();
  const add = (path: string | null | undefined): void => {
    const key = typeof path === 'string' ? pathKey(path) : null;
    if (key) known.add(key);
  };
  for (const page of asList(site.pageConfigs)) add(page?.slug);
  add(site.homePageConfig?.slug);
  for (const redirect of asList(site.redirects)) add(redirect?.from);

  const links = [
    ...flatLinks(site.navigation?.menuItems),
    ...asList(site.footer?.columns).flatMap((column) => flatLinks(column?.links)),
    ...flatLinks(site.footer?.legal?.links),
  ];
  return [...new Set(links.flatMap((link) => deadPath(link.href, known) ?? []))];
}

const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Whether a link points at one of `keys` (addresses as `pathKey` writes them). */
function pointsAt(href: string, keys: ReadonlySet<string | null>): boolean {
  return !HAS_SCHEME.test(href) && keys.has(pathKey(href));
}

/**
 * The owner's menu with the address taken off each heading whose own page is missing but that holds a
 * link that opens something: the engine drops a hidden link together with everything under it, and
 * draws "#" as a heading that only opens its list. The same array when there is no such heading.
 */
export function keepLiveHeadings<T extends MenuLink>(menuItems: T[] | null | undefined, deadPaths: readonly string[]): T[] | null {
  if (!menuItems?.length || deadPaths.length === 0) return menuItems ?? null;
  const dead = new Set(deadPaths.map((path) => pathKey(path)));
  const opensSomething = ({ href, children }: MenuLink): boolean =>
    (!!href && href !== '#' && !pointsAt(href, dead)) || !!children?.some(opensSomething);
  let changed = false;
  const kept = <L extends MenuLink>(link: L): L => {
    if (!link.children?.some(opensSomething)) return link;
    const children = link.children.map(kept);
    if (!link.href || !pointsAt(link.href, dead)) return { ...link, children };
    changed = true;
    return { ...link, href: '#', children };
  };
  const items = menuItems.map(kept);
  return changed ? items : menuItems;
}

/**
 * The owner's menu, or `null` (the header then lists the site's pages) when hiding `hiddenPaths` leaves
 * it with nothing: an empty one would keep a phone's menu button that opens on nothing. A menu the
 * owner emptied stays empty.
 */
export function menuWithALink<T extends MenuLink>(menuItems: T[] | null | undefined, hiddenPaths: readonly string[]): T[] | null {
  if (!menuItems?.length || hiddenPaths.length === 0) return menuItems ?? null;
  const hidden = new Set(hiddenPaths.map((path) => pathKey(path)));
  // As the engine drops them: a hidden link goes with its children, a heading goes with its last child.
  const isDrawn = ({ href, children }: MenuLink): boolean => {
    if (!href || href === '#') return !children?.length || children.some(isDrawn);
    return !pointsAt(href, hidden);
  };
  return menuItems.some(isDrawn) ? menuItems : null;
}
