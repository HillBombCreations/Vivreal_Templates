/**
 * F649 (release D; scope-part-C.md F649): the social platforms this site lists,
 * for `SocialMarksReady`, which preloads exactly their brand marks in the server
 * render so a reader with no scripts gets each mark drawn, not an empty box.
 *
 * The lists the chrome draws from: the site's `socialLinks` (the band header's
 * rail, and the footer when it has no list of its own) and the footer's own
 * `socialLinks` override. Each raw platform name as stored, trimmed, once, in a
 * stable order; the engine's `findSocialPlatform` maps it to a mark (or none).
 *
 * Pure, so `node --test` reads it.
 */

type Row = { type?: unknown; platform?: unknown } | null | undefined;

function names(rows: unknown, field: 'type' | 'platform'): string[] {
  if (!Array.isArray(rows)) return [];
  return (rows as Row[]).flatMap((row) => {
    const value = row?.[field];
    return typeof value === 'string' && value.trim() ? [value.trim()] : [];
  });
}

export function siteSocialPlatforms(siteData: { socialLinks?: unknown; footer?: { socialLinks?: unknown } | null } | null | undefined): string[] {
  const all = [...names(siteData?.socialLinks, 'type'), ...names(siteData?.footer?.socialLinks, 'platform')];
  return [...new Set(all)].sort();
}
