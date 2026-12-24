import { correctInk, labelInkOnFill } from '@hillbombcreations/site-renderer/contrast';

/** The holding page's ground, `--page` in `parked.css`. */
export const PARKED_GROUND = '#fbfaf8';

/** The owner's colour as it is, the shade of it the business name is drawn in (large words, 3 to 1), and the words that sit on it. */
export function parkedAccent(accent: string | null): Record<string, string> {
  if (!accent) return {};
  return {
    '--accent': accent,
    '--accent-words': correctInk(accent, PARKED_GROUND, { threshold: 3 }) ?? accent,
    '--on-accent': labelInkOnFill(accent),
  };
}
