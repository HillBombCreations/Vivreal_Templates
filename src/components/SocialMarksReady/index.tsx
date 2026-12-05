'use client';

import { use, type ReactNode } from 'react';
import { preloadSocialMarks } from '@hillbombcreations/site-renderer';

/**
 * F649 (release D): the engine draws each social brand mark inside
 * `<Suspense fallback={<MarkBox/>}>` around `use(loadSocialMark(id))`, so on a
 * streamed render the mark arrives in a later segment and a reader with no
 * scripts sees an empty box. A mark preloaded with `preloadSocialMarks` renders
 * at once (the engine's own docblock).
 *
 * WHY HERE, IN A CLIENT COMPONENT. The marks are drawn by the engine's client
 * chrome (Footer, the band header's rail, the Link page), which the server
 * renders in its client (SSR) module graph, a different module instance from
 * the server components'. A preload awaited in the root layout fills the
 * server-component copy of the mark cache and the chrome never sees it (proved
 * by the no-script read before this was built). This wrapper runs in the SAME
 * graph as the chrome: on the server it suspends, outside any Suspense box,
 * until this site's marks are loaded, so the shell React sends already holds
 * each mark's `<path>`. In the browser it only starts the same loads and never
 * suspends, so hydration keeps the server's markup.
 *
 * One promise per platform list, kept for the process, so React sees the same
 * resolved promise on every render.
 */
const preloads = new Map<string, Promise<void>>();

function preloadFor(platforms: readonly string[]): Promise<void> {
  const key = platforms.join('\n');
  let promise = preloads.get(key);
  if (!promise) {
    // A failed mark load is the engine's own business (it draws the fallback
    // glyph and retries); it must never take the page down.
    promise = preloadSocialMarks([...platforms]).then(
      () => undefined,
      () => undefined,
    );
    preloads.set(key, promise);
  }
  return promise;
}

export default function SocialMarksReady({ platforms, children }: { platforms: readonly string[]; children: ReactNode }) {
  if (platforms.length > 0) {
    const ready = preloadFor(platforms);
    if (typeof window === 'undefined') use(ready);
  }
  return <>{children}</>;
}
