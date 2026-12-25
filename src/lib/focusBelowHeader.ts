/**
 * A control the Tab key lands on is never left behind the header that stays on the screen (WCAG 2.2, 2.4.11). Going up
 * a page, a browser stops as soon as the control is inside the window, which is under that header. So once the browser
 * has moved the focus, and before the page is painted, a control behind the header is brought out below it. WebKit
 * scrolls up to a tenth of a second after it has moved the focus, and some pages scroll smoothly, so it goes on looking
 * for a moment, and acts once.
 *
 * Not `scroll-padding-top`: each jump of the page (a link to a section, "Skip to content", an address with `#`) has the
 * header's height in its target's own `scroll-margin-top`, and a padding adds to that. Only Tab starts this and any
 * other input ends it, so a jump, a mouse and a finger never meet it. The header is measured where it is, so one that
 * leaves with the page, or no header, counts for nothing.
 */

/** Both of the engine's headers. */
const HEADER = 'header[data-chrome]';
/** Between the header and the control: its focus ring. */
const GAP_PX = 8;
/** What has to show of a control: this much (2.5.8's least size), or half of a smaller one. */
const SHOWN_PX = 24;
/** How long after a Tab press it looks. */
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
    // Also when it shows: a browser that scrolls late may still take it from the window's end to under the header.
    frame = requestAnimationFrame((next) => look(next, since, { control, top }));
  };
  const heard = (event: KeyboardEvent) => {
    stop();
    if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey) frame = requestAnimationFrame((now) => look(now));
  };
  const early = { capture: true, passive: true };
  window.addEventListener('keydown', heard, early);
  window.addEventListener('pointerdown', stop, early); // a mouse, a pen or a finger
  window.addEventListener('wheel', stop, early);
  return () => {
    stop();
    window.removeEventListener('keydown', heard, early);
    window.removeEventListener('pointerdown', stop, early);
    window.removeEventListener('wheel', stop, early);
  };
}
