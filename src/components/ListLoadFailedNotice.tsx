import { bailOutOfCachingDegradedRender } from '@/lib/renderGate';
import { countFailedList } from '@/lib/listFailed';

/**
 * RW4-6: shown on a page that has its own content when one of its list reads
 * failed, and the reason that render is never cached.
 *
 * WHAT IT FIXES
 * .............
 * With the Client API down and a list read uncached, a page with authored copy
 * plus a list (an FAQ, a menu) answered 200 with the list silently gone, so the
 * shopper saw a page that looked complete and was not. On an ISR site the home
 * page is page-cached, and that incomplete render was STORED: measured against
 * `next start`, it served `s-maxage=60` and `x-nextjs-cache: HIT` with the list
 * still missing on every read after the upstream recovered.
 *
 * WHY THE PAGE STILL RENDERS, NOT A 500
 * ......................................
 * A page whose only content is its lists already refuses with a 500
 * (`refuseUnknownEmptiness`). This page has something else worth showing (the
 * hours, the address, the written intro), and on these routes the 200 shell
 * has already been sent before the list reads finish, so the status could only
 * become 500 by holding back every page that has a list until its reads land.
 * That would slow the healthy case on every request to improve the outage case.
 *
 * WHY THE CACHE BAIL LIVES IN HERE
 * ................................
 * So the note and the bail cannot be separated: anything that renders the note
 * also takes the render off the caches. What the bail does is documented on
 * `optOutOfCachingDegradedRender` in `src/lib/renderMode.ts`, and was measured
 * here too:
 *   - a per-request route (the `~q` twin of a page, for an address with a
 *     query) is already `private, no-cache, no-store`, so the bail is inert and
 *     the shopper sees this note;
 *   - an ISR page (home, and every `[slug]` page) never stores the render: Next
 *     keeps the last good copy if it has one, otherwise answers a bare 500 with
 *     nothing stored, and the first request after recovery renders the list.
 *     On the shared site server the shopper reads that bare 500 only when a
 *     second try fails too or takes over 10 seconds (TPL-ISR-LIST-500): the
 *     count below tells `scripts/origin-serve.cjs`, which renders the page once
 *     more on its per-request twin and sends that: with this note as an
 *     uncached 503, or whole, as a 200, when the list loaded this time.
 * The Data Cache never holds the failure either: `clientFetchCached` returns
 * its fallback OUTSIDE `unstable_cache`, so the next read goes upstream.
 *
 * It replaces nothing in the renderer: the renderer has no slot for "this list
 * could not load", so the note sits above the composed body.
 */
export default async function ListLoadFailedNotice() {
  countFailedList();
  await bailOutOfCachingDegradedRender();
  return (
    // FQ-3: `content-grid` is a grid, so the sentence must sit in a CHILD
    // (which the grid places in its content track). Put directly on the text
    // element, the bare text became a grid item in the first, gutter-width
    // track: 61px wide, one word per line, at 390 and 1440 alike.
    <div role="status" data-list-load-failed="" className="content-grid py-6">
      <p className="text-center text-base" style={{ color: 'var(--text-secondary, #555)' }}>
        Part of this page could not load. Please try again in a moment.
      </p>
    </div>
  );
}
