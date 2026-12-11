/**
 * Release E, engine 1.106.0 (CONTRAST-GUARD, `design-contrast-guard.md` 6.1; the engine's CHANGELOG 1.106.0): the root
 * custom properties the engine's theme builder (`themeTokenStyle`) newly derives, computed here from the engine's OWN
 * helpers with the same arguments the builder passes them (`dist/theme/themeTokenStyle.js`), never from a copy of
 * their maths. `themeParity.test.ts` (group (vi)) and `themeVarStyle.test.ts` judge the builder's new properties
 * against this, so a property the helpers do not give, or another value, still fails both.
 *
 * - `chipTokenStyle(primary, inverse, { hover, surface, secondary, surfaceAlt })`: the hover label, the brand line,
 *   the demo frame, the brand on a dark band and the secondary as words and as a label, each only where its pair fails.
 *   The four release C chip inks it also gives are group (iv)'s (`CHIP_INK_PROPERTIES`), left out here.
 * - `brandTextTokens(...)`: the brand words on a tint and the quiet brand words (the rest are group (iv)'s).
 * - `focusRingTokens(primary)`: the two tones of the focus indicator, always.
 * - `surfaceInkTokens(theme)`: each ground's ink, muted ink and link, always.
 */
import { resolveThemeTokens } from '@hillbombcreations/site-renderer/contrast';
import { brandTextTokens, chipTokenStyle, CUTOUT_CARD_FALLBACK } from '../../node_modules/@hillbombcreations/site-renderer/dist/contrast/pairings/chips.js';
import { parseColor } from '../../node_modules/@hillbombcreations/site-renderer/dist/contrast/color.js';
import { focusRingTokens } from '../../node_modules/@hillbombcreations/site-renderer/dist/contrast/focus.js';
import { surfaceInkTokens } from '../../node_modules/@hillbombcreations/site-renderer/dist/contrast/surfaceInk.js';

/** Release C's four derived chip and price inks (group (iv) of `themeParity.test.ts`), not 1.106.0 additions. */
export const CHIP_INK_PROPERTIES = ['--inverse-readable', '--accent-on-white', '--brand-text-readable', '--brand-text-readable-alt'] as const;

type Style = Record<string, string>;

/** A stored colour as the builder takes it: a non-blank string, else absent. */
function stored(siteData: Record<string, unknown>, key: string): string | undefined {
  const value = siteData[key];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/**
 * The 1.106.0 additions for one site, from the engine's helpers, given the site's STORED colours (`primary`,
 * `text-inverse`, `hover`, `secondary`, `surface-alt`), which is what the builder hands them. Taken from the stored
 * site, never from a build under test, so a builder that changes a stored colour does not move what it is judged by.
 */
export function contrastGuardTokens(siteData: Record<string, unknown>): Style {
  const theme = resolveThemeTokens(siteData);
  const out: Style = {};
  const primary = stored(siteData, 'primary');
  if (primary !== undefined) {
    Object.assign(
      out,
      chipTokenStyle(primary, stored(siteData, 'text-inverse'), {
        hover: stored(siteData, 'hover'),
        surface: theme.surface,
        secondary: stored(siteData, 'secondary'),
        surfaceAlt: stored(siteData, 'surface-alt'),
      }),
    );
  }
  if (primary !== undefined && parseColor(primary)) {
    Object.assign(out, brandTextTokens(theme.primary, theme.surface, theme.stored['surface-alt'] ? theme.surfaceAlt : undefined, theme.text, CUTOUT_CARD_FALLBACK));
  }
  Object.assign(out, focusRingTokens(theme.primary), surfaceInkTokens(theme));
  for (const property of CHIP_INK_PROPERTIES) delete out[property];
  return out;
}
