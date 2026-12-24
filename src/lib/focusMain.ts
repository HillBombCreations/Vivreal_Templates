/**
 * Puts the focus in the page's one main area (`PageMain`) and leaves the page where it is scrolled: where
 * "Skip to content" goes, and where the focus goes when the control that had it is taken away with nothing
 * in its place.
 *
 * The area can take the focus only for this call. A standing tabindex would hand it every press on the page
 * (in Safari, a press on a button too), and a dialog giving the focus back would move the page.
 */
export function focusMain(): HTMLElement | null {
  const main = document.getElementById('main-content');
  if (!main) return null;
  main.tabIndex = -1;
  main.addEventListener('blur', () => main.removeAttribute('tabindex'), { once: true });
  main.focus({ preventScroll: true });
  return main;
}
