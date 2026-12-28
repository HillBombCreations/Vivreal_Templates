/**
 * A control the Tab key lands on is never left behind the header that stays on the screen (WCAG 2.2, 2.4.11). Going up
 * a page, a browser stops as soon as the control is inside the window, which is under that header. So once the browser
 * has moved the focus, and before the page is painted, a control behind the header is brought out below it. WebKit
 * scrolls up to a tenth of a second after it has moved the focus, and some pages scroll smoothly, so it goes on looking
 * for a moment, and acts once.
 *
 * The same for a press whose own script moves the focus and scrolls there: a form to its first wrong field, "Choose
 * options" to the choices. Both ask for the middle of the window, which in a short one with the cookie notice open is
 * under a tall header.
 *
 * Since the engine's 1.112.0 the page keeps the pinned header's height free itself (`scroll-padding-top`, its
 * content-grid.css), and a browser counts that in for both. This is the second guard: it measures the header where it
 * is and acts only on a control that is still behind it, so with that room it has nothing to do. Never add the header's
 * height to a target or to the page here: it would count twice. Nothing but those two starts this and any other input
 * ends it, so a jump and a visitor who scrolls never meet it. A header that leaves with the page, or none, counts for
 * nothing.
 */

/** Both of the engine's headers. */
const HEADER = 'header[data-chrome]';
/** Between the header and the control: its focus ring. */
const GAP_PX = 8;
/** What has to show of a control: this much (2.5.8's least size), or half of a smaller one. */
const SHOWN_PX = 24;
/** How long it looks: after the press, or after the control last moved (a long smooth scroll takes more). */
const LOOK_MS = 500;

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

function bringOut(header: Element, control: Element, by: number) {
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
  const stop = () => cancelAnimationFrame(frame);
  /** One look a frame. `was` is the look before: the first does not wait, a later one acts on a control that stands still. */
  const look = (now: number, since = now, was?: { control: Element; top: number }) => {
    const header = document.querySelector(HEADER);
    const control = document.activeElement;
    if (!header || !control || control === document.body || header.contains(control)) return;
    if (was && (control !== was.control || now - since > LOOK_MS)) return;
    const { top } = control.getBoundingClientRect();
    const by = behind(header, control);
    if (by > 0 && (!was || top === was.top)) return bringOut(header, control, by);
    const from = was && top !== was.top ? now : since;
    // Also when it shows: a browser that scrolls late may still take it from the window's end to under the header.
    frame = requestAnimationFrame((next) => look(next, from, { control, top }));
  };
  const heard = (event: KeyboardEvent) => {
    stop();
    if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey) frame = requestAnimationFrame((now) => look(now));
  };
  const pressed = () => {
    stop();
    const before = document.activeElement;
    frame = requestAnimationFrame((now) => {
      const control = document.activeElement as HTMLElement | null;
      // Not what Tab cannot reach: the main area once the notice is answered, a heading.
      if (control && control !== before && control.tabIndex >= 0) look(now);
    });
  };
  const early = { capture: true, passive: true };
  window.addEventListener('keydown', heard, early);
  window.addEventListener('click', pressed, early); // also Enter or Space on a button
  window.addEventListener('pointerdown', stop, early); // a mouse, a pen or a finger
  window.addEventListener('wheel', stop, early);
  return () => {
    stop();
    window.removeEventListener('keydown', heard, early);
    window.removeEventListener('click', pressed, early);
    window.removeEventListener('pointerdown', stop, early);
    window.removeEventListener('wheel', stop, early);
  };
}
