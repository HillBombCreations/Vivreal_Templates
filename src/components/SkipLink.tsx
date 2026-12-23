'use client';

import type { MouseEvent } from 'react';

/**
 * "Skip to content": the keyboard's first stop on every page with a header, drawn by the site layout and
 * out of sight until it has the focus (`.skip-link` in globals.css).
 *
 * The main area can take the focus only for this press. A standing tabindex would hand it every press on
 * the page (in Safari, a press on a button too), and a dialog giving the focus back would move the page.
 * The browser's own jump is held back because it would add a step to the Back button. Before the scripts
 * load, it is what the link does.
 */
export default function SkipLink() {
  const skip = (event: Pick<MouseEvent, 'preventDefault'>) => {
    const main = document.getElementById('main-content');
    if (!main) return;
    event.preventDefault();
    main.tabIndex = -1;
    main.addEventListener('blur', () => main.removeAttribute('tabindex'), { once: true });
    main.focus({ preventScroll: true });
    main.scrollIntoView();
  };
  return (
    <a href="#main-content" className="skip-link" onClick={skip}>
      Skip to content
    </a>
  );
}
