/**
 * Tells the loading bar (`components/Navigation/RouteProgress.tsx`) when a visitor sets off for another
 * page. A move that stays on the page loads nothing, so nothing would ever take the bar down again.
 */

/** A page is its path and its query. What follows `#` is a place on it. */
export const pageOf = (url: { pathname: string; search: string }): string => `${url.pathname}${url.search}`;

/** `shown` is the page on screen, which the address runs ahead of while Back or Forward loads. */
export function watchPageLeaves(shown: () => string, start: () => void, finish: () => void): () => void {
  const onClick = (event: MouseEvent): void => {
    // Anything the browser will not treat as a same-tab navigation: a
    // modified click opens a tab, and a handled click may do something else
    // entirely.
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    const anchor = (event.target as Element | null)?.closest?.('a');
    if (!anchor) return;
    if (anchor.hasAttribute('download') || (anchor.getAttribute('target') || '') === '_blank') return;

    const raw = anchor.getAttribute('href');
    if (!raw || raw.startsWith('#')) return;

    let url: URL;
    try {
      url = new URL((anchor as HTMLAnchorElement).href, window.location.href);
    } catch {
      return;
    }
    // Cross-origin leaves the app; the browser shows its own indicator.
    if (url.origin !== window.location.origin) return;
    // Same page, or a pure hash jump: nothing loads, so nothing to report.
    if (url.pathname === window.location.pathname && url.search === window.location.search) return;

    start();
  };

  // Capture phase: React's own handlers (and `router.push`) may run first and
  // would otherwise swallow the event before it reaches the document.
  document.addEventListener('click', onClick, true);
  // Back/forward is a navigation too, and it can be just as slow. A browser fires `popstate` for a
  // pressed `#` link as well.
  const onPopState = (): void => (pageOf(window.location) === shown() ? finish() : start());
  // A page kept whole by the browser comes back as it was left: with the bar of the link that left it.
  const onPageShow = (event: PageTransitionEvent): void => {
    if (event.persisted) finish();
  };
  window.addEventListener('popstate', onPopState);
  window.addEventListener('pageshow', onPageShow);
  return () => {
    document.removeEventListener('click', onClick, true);
    window.removeEventListener('popstate', onPopState);
    window.removeEventListener('pageshow', onPageShow);
  };
}
