/**
 * The room the page keeps while the cookie notice is open, so the keyboard focus is never wholly behind it (WCAG 2.2,
 * 2.4.11). `keepNoticeRoom` is the `ref` of the notice's fixed box: it writes the box's measured height to
 * `--cookie-notice-room` on `<html>`, before the notice is first painted and again whenever the box changes size (a
 * turned phone, larger text). `globals.css` holds what reads it. React-free, so `node --test` can run it.
 */

const ROOM = '--cookie-notice-room';
/** Between a focused control and the notice: its focus ring. */
const GAP_PX = 8;

/** Drops what the last notice left on the page. */
let dropRest = () => {};

export function keepNoticeRoom(notice: HTMLElement | null): (() => void) | undefined {
  if (!notice) return undefined;
  dropRest();
  const root = document.documentElement;
  let room = 0;
  const measure = () => {
    const next = Math.ceil(notice.getBoundingClientRect().height + (parseFloat(getComputedStyle(notice).bottom) || 0)) + GAP_PX;
    if (next === room) return;
    room = next;
    root.style.setProperty(ROOM, `${room}px`);
  };
  measure();
  const sizes = new ResizeObserver(measure);
  sizes.observe(notice);
  return () => {
    sizes.disconnect();
    release(root, room);
  };
}

/**
 * The notice has closed. A visitor at the page's end (the notice is the last keyboard stop, so most keyboard visitors)
 * is looking at the room itself, and taking it all would slide the page down under them. So the part on the screen
 * stays, and goes as they scroll up. Anywhere else the whole room goes at once, and so it does where that part is more
 * than half the window: they would be left looking at an empty screen.
 */
function release(root: HTMLElement, room: number) {
  let left = room;
  dropRest = () => {
    window.removeEventListener('scroll', trim);
    root.style.removeProperty(ROOM);
    dropRest = () => {};
  };
  function trim() {
    const contentEnd = root.scrollHeight - left;
    const onScreen = root.scrollTop > 0 ? Math.ceil(root.scrollTop + root.clientHeight - contentEnd) : 0;
    left = Math.min(left, onScreen);
    if (left > 0) root.style.setProperty(ROOM, `${left}px`);
    else dropRest();
  }
  window.addEventListener('scroll', trim, { passive: true });
  trim();
  if (left > root.clientHeight / 2) dropRest();
}
