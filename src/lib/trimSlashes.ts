/**
 * An address without the slashes at its end, or at both ends. Read from the ends, one character at a time:
 * the expression that says the same (`/\/+$/`) starts again at every slash of a run that does not end the
 * text, so a long run held the server for seconds (MENU-LINK-SLASHES).
 */
export function trimEndSlashes(path: string): string {
  let end = path.length;
  while (end > 0 && path[end - 1] === '/') end -= 1;
  return path.slice(0, end);
}

export function trimSlashes(path: string): string {
  let start = 0;
  while (path[start] === '/') start += 1;
  return trimEndSlashes(path.slice(start));
}
