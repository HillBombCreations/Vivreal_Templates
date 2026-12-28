/**
 * W25 review C2 (owner decision, 2026-10-12): a page whose body is ENTIRELY
 * kit seed (a kit's privacy, terms or accessibility page whose every section
 * is "Placeholder policy text. Replace with your own before you go live.") is
 * not served. Its route answers a real 404, its links leave the Navbar and the
 * Footer (`hiddenPaths`), and the page list stops naming it, until the owner
 * writes real text.
 *
 * The verdict is the renderer's (`mayBeSeedOnlyPage`, `isSeedOnlyPage`, from
 * 1.85.8), injected here so this module stays import-free and runs under plain
 * `node --test` (the renderer's entry point cannot load there, see
 * `seedCopy.ts`). The server wrapper is `getSeedOnlyPaths.ts`.
 *
 * Cost: the renderer's pre-check needs no list data, so lists are read only
 * for the pages that pass it. On production data that is 9 of 465 pages
 * fleet-wide and at most 4 list reads on one site; most sites read none.
 *
 * Fail-closed towards SERVING the page: a page whose list read failed, or
 * whose emptiness is unknown, is never counted, so an upstream wobble can
 * never 404 a page or drop its links. The renderer already treats an empty
 * list as real content.
 */
import type { PageConfig } from '@/types/SiteData';
import { trimEndSlashes } from '../trimSlashes.ts';

/**
 * F815-P (release D, DS-27 4.2; SV-D27-1, SV-D27-3): the two options Templates
 * passes to the engine's seed-only verdict (engine 1.103.0, each absent by
 * default there). `listsRead: 'complete'`: Templates read every list for real,
 * so a list of 0 rows adds nothing and a page binding at least one list, every
 * list empty, with no real words, is seed-only (a page with no list keeps the old
 * rule). `heroDress: 'ignore'`: a closed list of hero decoration keys (a photo,
 * a slideshow, its one button, its colours) is not read as the page's own words.
 * A failed or floor read is refused before the verdict (`findSeedOnlyPaths`).
 */
export const SEED_ONLY_OPTIONS = Object.freeze({ listsRead: 'complete', heroDress: 'ignore' } as const);
export type SeedOnlyOptions = typeof SEED_ONLY_OPTIONS;

/** The renderer's two seed-only checks, in the shape this module calls them. */
export interface SeedOnlyRules {
  mayBeSeedOnlyPage: (page: PageConfig, opts?: SeedOnlyOptions) => boolean;
  isSeedOnlyPage: (page: PageConfig, data: { getItems: (collectionId: string) => unknown[] }, opts?: SeedOnlyOptions) => boolean;
}

/** What one page's list reads came back with (`buildPageContext`, narrowed). */
export interface SeedOnlyPageRead {
  getItems: (collectionId: string) => unknown[];
  listReadFailed: boolean;
  emptinessUnknown: boolean;
  /** A list answered from the build-time floor: empty at build is not empty now (F815). */
  listReadFromFloor?: boolean;
}

/** A site path for comparison: leading slash, no trailing slash, lower case. */
export function seedOnlyPathKey(path: string): string {
  const trimmed = path.length > 1 ? trimEndSlashes(path) : path;
  return (trimmed.startsWith('/') ? trimmed : `/${trimmed}`).toLowerCase();
}

/** Called with what threw when a check fails open; the caller logs it. */
export type SeedOnlyErrorReport = (err: unknown, slug: string | undefined) => void;

/**
 * The `/<slug>` path of every page in `pages` that is seed-only. Lists are
 * read (through `readPage`) only for pages the pre-check cannot rule out, all
 * in parallel.
 *
 * Never throws. Every caller (the header, the footer, the page list, every
 * page route) would otherwise fail with it, so a throw from a list read or
 * from the renderer's rule fails OPEN: that page is not seed-only, and a throw
 * outside the per-page check hides nothing at all. Each failure is reported
 * through `onError`.
 */
export async function findSeedOnlyPaths(
  pages: readonly PageConfig[],
  rules: SeedOnlyRules,
  readPage: (page: PageConfig) => Promise<SeedOnlyPageRead>,
  onError: SeedOnlyErrorReport,
): Promise<string[]> {
  try {
    const candidates = pages.filter((page) => {
      if (typeof page?.slug !== 'string' || page.slug === '') return false;
      try {
        return rules.mayBeSeedOnlyPage(page, SEED_ONLY_OPTIONS);
      } catch (err) {
        onError(err, page.slug);
        return false;
      }
    });
    if (candidates.length === 0) return [];
    const verdicts = await Promise.all(
      candidates.map(async (page) => {
        try {
          const read = await readPage(page);
          // Refused first: with `listsRead: 'complete'` a 0-row list counts as nothing,
          // so a list that was not truly read must never reach the verdict.
          if (read.listReadFailed || read.emptinessUnknown || read.listReadFromFloor) return false;
          return rules.isSeedOnlyPage(page, { getItems: read.getItems }, SEED_ONLY_OPTIONS);
        } catch (err) {
          onError(err, page.slug);
          return false;
        }
      }),
    );
    return candidates.filter((_, i) => verdicts[i]).map((page) => seedOnlyPathKey(`/${page.slug}`));
  } catch (err) {
    onError(err, undefined);
    return [];
  }
}

/** True when `slug` (a route's own slug, or a nested `a/b`) is one of `seedOnlyPaths`. */
export function isSeedOnlySlug(seedOnlyPaths: readonly string[], slug: string): boolean {
  return seedOnlyPaths.length > 0 && seedOnlyPaths.includes(seedOnlyPathKey(`/${slug}`));
}

/**
 * `entries` without any whose address is a seed-only page. The same array
 * when there are none, so every site with no seed-only page lists exactly as
 * before. An entry whose `url` does not parse is kept.
 */
export function withoutSeedOnlyEntries<T extends { url: string }>(entries: T[], seedOnlyPaths: readonly string[]): T[] {
  if (seedOnlyPaths.length === 0) return entries;
  const hidden = new Set(seedOnlyPaths.map(seedOnlyPathKey));
  return entries.filter((entry) => {
    let pathname: string;
    try {
      pathname = new URL(entry.url).pathname;
    } catch {
      // Not an absolute address, so it cannot name one of this site's pages: keep it as listed.
      return true;
    }
    return !hidden.has(seedOnlyPathKey(pathname));
  });
}

/** F815 OQ-3 (SV-D27-2): at most this many candidate pages are read for emptiness per request. */
export const HIDDEN_CANDIDATE_CAP = 8;

/** One candidate page's verdict, as `buildPageContext` returns it (narrowed). */
export interface EmptyPageRead {
  isEmpty: boolean;
  listReadFailed: boolean;
  emptinessUnknown: boolean;
  listReadFromFloor?: boolean;
}

/**
 * F815 OQ-3 (release D, DS-27 6, SV-D27-2): the `/<slug>` path of every own page
 * that answers the empty 404 (every list read 0 rows, none failed or from the
 * floor, the engine draws nothing), so its link leaves the Navbar, the Footer,
 * the sitemap and the privacy link. Only pages `isCandidate` admits are read
 * (`pageMustDecideEmptiness`: generic formats with no authored copy); a page
 * with copy is never read. At most `cap` candidates are read, in page order;
 * the rest keep their links and `onCapped` is told how many. A failed, floor
 * or unknown read keeps the link, and a throw hides nothing.
 */
export async function findEmptyPagePaths(
  pages: readonly PageConfig[],
  isCandidate: (page: PageConfig) => boolean,
  readPage: (page: PageConfig) => Promise<EmptyPageRead>,
  onError: SeedOnlyErrorReport,
  onCapped: (skipped: number) => void,
  cap: number = HIDDEN_CANDIDATE_CAP,
): Promise<string[]> {
  try {
    const candidates = pages.filter((page) => {
      if (typeof page?.slug !== 'string' || page.slug === '') return false;
      try {
        return isCandidate(page);
      } catch (err) {
        onError(err, page.slug);
        return false;
      }
    });
    if (candidates.length > cap) onCapped(candidates.length - cap);
    const read = candidates.slice(0, cap);
    const verdicts = await Promise.all(
      read.map(async (page) => {
        try {
          const r = await readPage(page);
          if (r.listReadFailed || r.emptinessUnknown || r.listReadFromFloor) return false;
          return r.isEmpty === true;
        } catch (err) {
          onError(err, page.slug);
          return false;
        }
      }),
    );
    return read.filter((_, i) => verdicts[i]).map((page) => seedOnlyPathKey(`/${page.slug}`));
  } catch (err) {
    onError(err, undefined);
    return [];
  }
}

/** The seed-only paths and the empty pages' paths, once each. */
export function combineHiddenPaths(seedOnly: readonly string[], empty: readonly string[]): string[] {
  return [...new Set([...seedOnly, ...empty])];
}
