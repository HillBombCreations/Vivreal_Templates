'use client';

import type { MouseEvent } from 'react';
import { keepFocusBelowHeader } from '@/lib/focusBelowHeader';
import { focusMain } from '@/lib/focusMain';

/**
 * "Skip to content": the keyboard's first stop on every page with a header, drawn by the site layout and
 * out of sight until it has the focus (`.skip-link` in globals.css).
 *
 * The browser's own jump is held back because it would add a step to the Back button. Before the scripts
 * load, it is what the link does.
 *
 * While it is on the page, a control the Tab key or a press's own script goes to is not left behind the header
 * (`keepFocusBelowHeader`).
 */
export default function SkipLink() {
  const skip = (event: Pick<MouseEvent, 'preventDefault'>) => {
    const main = focusMain();
    if (!main) return;
    event.preventDefault();
    main.scrollIntoView();
  };
  return (
    <a ref={keepFocusBelowHeader} href="#main-content" className="skip-link" onClick={skip}>
      Skip to content
    </a>
  );
}
