/**
 * A control the Tab key lands on is never left behind the header that stays on the screen (WCAG 2.2, 2.4.11). Going up
 * a page, a browser stops as soon as the control is inside the window, which is under that header. So once the browser
 * has moved the focus, and before the page is painted, a control behind the header is brought out below it.
 *
 * Not `scroll-padding-top`: each jump of the page (a link to a section, "Skip to content", an address with `#`) has the
 * header's height in its target's own `scroll-margin-top`, and a padding adds to that. Only Tab is heard here, so a
 * jump, a mouse and a finger never meet it. The header is measured where it is, so one that leaves with the page, or
 * no header, counts for nothing.
 */

/** Both of the engine's headers. */
const HEADER = 'header[data-chrome]';
/** Between the header and the control: its focus ring. */
const GAP_PX = 8;
/** What has to show of a control: this much (2.5.8's least size), or half of a smaller one. */
const SHOWN_PX = 24;

/** How far up the page has to go for the control to come out of the header. 0: it shows, or something else covers it. */
function behind(header: Element, control: Element): number {
  const box = control.getBoundingClientRect();
  const edge = header.getBoundingClientRect().bottom;
  if (box.bottom <= 0) return 0; // still above the window: the browser's own smooth scroll is on its way
  if (box.bottom - edge >= Math.min(box.height / 2, SHOWN_PX)) return 0;
  const x = Math.min(Math.max(box.left + box.width / 2, 0), window.innerWidth - 1);
  const y = Math.max(Math.min(box.bottom, edge) - 1, 0);
  return header.contains(document.elementFromPoint(x, y)) ? edge + GAP_PX - box.top : 0;
}

function bringOut() {
  const header = document.querySelector(HEADER);
  const control = document.activeElement;
  if (!header || !control || control === document.body || header.contains(control)) return;
  const by = behind(header, control);
  if (by <= 0) return;
  const { scrollX, scrollY } = window;
  // Half a window at most: of a control taller than the window, its end is enough.
  window.scrollBy({ top: -Math.min(by, window.innerHeight / 2), behavior: 'instant' });
  // Fixed or stuck there: no scroll helps, and each Tab would take the page further up.
  if (behind(header, control) > 0) window.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' });
}

/** The `ref` of "Skip to content", which is on every page that has a header. */
export function keepFocusBelowHeader(link: HTMLElement | null): (() => void) | undefined {
  if (!link) return undefined;
  let frame = 0;
  const heard = (event: KeyboardEvent) => {
    if (event.key !== 'Tab' || event.ctrlKey || event.metaKey) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(bringOut);
  };
  window.addEventListener('keydown', heard, true);
  return () => {
    cancelAnimationFrame(frame);
    window.removeEventListener('keydown', heard, true);
  };
}
