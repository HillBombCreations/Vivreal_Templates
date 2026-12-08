import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// Explicit .ts extensions: runs under `node --experimental-strip-types --test`
// (see package.json "test"), which has no tsconfig `paths` resolution.
import { readOrDegrade } from '../degradedRead.ts';
import {
  decidePageEmptiness,
  pageDataReads,
  someListReadFailed,
  type PageDataRead,
} from './pageEmptiness.ts';

/**
 * D-10: these cases pin the structural rules alone, so the renderer is told
 * the page draws nothing. `pageEmptinessDraws.test.ts` runs the real renderer.
 */
const NOTHING_DRAWS = (): boolean => false;

/**
 * A DEGRADED COLLECTION READ MUST NOT 404 A REAL PUBLISHED PAGE.
 *
 * `clientFetchCached` swallows every upstream failure and returns the caller's
 * fallback, and `getCollectionItems` passes `{ items: [], totalCount: 0 }` as
 * that fallback. So a collection read that FAILS is, from one line later on,
 * indistinguishable from a collection that is EMPTY.
 *
 * `buildPageContext` then computed `isEmpty` by counting those arrays, and
 * `renderComposedPage.tsx` turned `isEmpty` into `notFound()`. Put end to end:
 * a transient VR_Client_API wobble removed real, published pages from the site
 * and told every crawler they were gone.
 *
 * It is the same shape as the degraded SITE-data path pinned in
 * `src/lib/seo/degradedRender.test.ts` (a specific claim manufactured out of an
 * absence of data), with three differences that make it worse:
 *
 *   - it fires on HEALTHY `siteData`, so the `assertUpstreamHealthy` guard the
 *     routes run above the Suspense boundary never sees it;
 *   - it degrades from a different root, so nothing about `FALLBACK_SITE_DATA`
 *     bears on it;
 *   - it runs INSIDE the Suspense boundary, where the 200 has already been
 *     flushed, so the 404 it produced was a soft 404 that no monitoring sees.
 *
 * The suite pins BOTH directions. The emptiness 404 exists for real reasons
 * (the A Bakeshop Weddings and Tea-Time pages are named in
 * `pageEmptiness.ts`'s own docblocks), and weakening it would trade this bug
 * for blank pages served at 200.
 */

/** The shape both fetch helpers hand to `clientFetchCached` as their fallback. */
interface Envelope {
  items: Record<string, unknown>[];
  totalCount: number;
}
const emptyEnvelope = (): Envelope => ({ items: [], totalCount: 0 });

// ---------------------------------------------------------------------------
// Telling a failed read apart from an empty one
// ---------------------------------------------------------------------------

test('a swallowed upstream failure is reported as degraded', async () => {
  // Exactly what `clientFetchCached` does on any non-402 error: return the
  // fallback it was handed, with the error already captured and gone.
  const { value, degraded } = await readOrDegrade<Envelope>(
    emptyEnvelope,
    async (fallback) => fallback,
  );
  assert.equal(degraded, true);
  assert.deepEqual(value, { items: [], totalCount: 0 });
});

test('a GENUINELY EMPTY upstream response is NOT degraded', async () => {
  // The crux of the whole fix. This response is deep-equal to the fallback,
  // byte for byte, so no inspection of the value could ever tell them apart.
  // Only provenance can, which is why the check is reference identity.
  const { degraded } = await readOrDegrade<Envelope>(emptyEnvelope, async () => ({
    items: [],
    totalCount: 0,
  }));
  assert.equal(
    degraded,
    false,
    'an empty collection is a real answer and must still be allowed to 404 its page',
  );
});

test('a populated response is not degraded', async () => {
  const { value, degraded } = await readOrDegrade<Envelope>(emptyEnvelope, async () => ({
    items: [{ _id: 'a' }],
    totalCount: 1,
  }));
  assert.equal(degraded, false);
  assert.equal(value.items.length, 1);
});

test('two reads never share a sentinel, so one failing cannot mark the other', async () => {
  const seen: Envelope[] = [];
  const capture = async (fallback: Envelope) => {
    seen.push(fallback);
    return fallback;
  };
  await readOrDegrade<Envelope>(emptyEnvelope, capture);
  await readOrDegrade<Envelope>(emptyEnvelope, capture);
  assert.equal(seen.length, 2);
  assert.ok(
    seen[0] !== seen[1],
    'a shared sentinel would make two independent reads indistinguishable',
  );
});

test('readOrDegrade must NOT catch: the 402 quota page depends on the throw', () => {
  // `clientFetchSafe` and `clientFetchCached` both re-throw a 402 so the page
  // can render `QuotaExceeded` instead of a fallback. That only works while
  // `readOrDegrade` lets the rejection through. Wrapping the await in a
  // try/catch would look like hardening and would silently kill the quota page,
  // so the contract is pinned rather than left to a comment.
  const quota = Object.assign(new Error('VR_Client_API 402'), { status: 402 });
  return assert.rejects(
    () =>
      readOrDegrade<Envelope>(emptyEnvelope, async () => {
        throw quota;
      }),
    (err: unknown) => err === quota,
  );
});

// ---------------------------------------------------------------------------
// The defect: a failed read must not read as "this page does not exist"
// ---------------------------------------------------------------------------

const COLLECTION_ONLY_PAGE = {
  isHome: false,
  format: 'list',
  // A real published page whose body IS its collection: a section-header block
  // plus a collection block, nothing authored inline.
  blocks: [
    { id: 'c', type: { kind: 'collection', dispatchId: 'collection' }, enabled: true },
  ],
};

test('THE DEFECT: a degraded read on a real page does NOT report empty', () => {
  const reads: PageDataRead[] = [{ sourceCount: 0, degraded: true, fromFloor: false }];
  const verdict = decidePageEmptiness({ ...COLLECTION_ONLY_PAGE, reads, drawsContent: NOTHING_DRAWS });
  assert.equal(
    verdict.isEmpty,
    false,
    'count === 0 is exactly what a FAILED read looks like, and must never 404 a page',
  );
  assert.equal(
    verdict.emptinessUnknown,
    true,
    'the caller has to be told to refuse, not merely told not to 404',
  );
});

test('a GENUINELY empty generic page still reports empty, so it still 404s', () => {
  const reads: PageDataRead[] = [{ sourceCount: 0, degraded: false, fromFloor: false }];
  const verdict = decidePageEmptiness({ ...COLLECTION_ONLY_PAGE, reads, drawsContent: NOTHING_DRAWS });
  assert.equal(verdict.isEmpty, true, 'the emptiness 404 exists for a reason and is kept');
  assert.equal(verdict.emptinessUnknown, false);
});

test('a page with items is neither empty nor unknown', () => {
  const verdict = decidePageEmptiness({
    ...COLLECTION_ONLY_PAGE,
    reads: [{ sourceCount: 3, degraded: false, fromFloor: false }],
    drawsContent: NOTHING_DRAWS,
  });
  assert.deepEqual(verdict, { isEmpty: false, emptinessUnknown: false });
});

test('one degraded read poisons the verdict even when a sibling read succeeded empty', () => {
  // Two bindings, one read failed and one legitimately returned nothing. The
  // page may or may not be empty and there is no way to find out, so the only
  // honest answer is to refuse.
  const verdict = decidePageEmptiness({
    ...COLLECTION_ONLY_PAGE,
    reads: [
      { sourceCount: 0, degraded: true, fromFloor: false },
      { sourceCount: 0, degraded: false, fromFloor: false },
    ],
    drawsContent: NOTHING_DRAWS,
  });
  assert.deepEqual(verdict, { isEmpty: false, emptinessUnknown: true });
});

test('PARTIAL DEGRADE: items in hand still render, and are NOT refused', () => {
  // The failure mode the first cut of this fix introduced, and the reason the
  // degraded flag is consulted only after the counts.
  //
  // A generic page routinely carries more than one binding: a collection
  // block's primary plus its filter collection, or a collection alongside a
  // storefront group. When the primary returns items and a sibling read fails,
  // the page has content in hand and rendered fine before this change. It must
  // keep rendering. Refusing it would trade a 404 on an absence for a hard
  // error on a page that is demonstrably not empty, and it would get MORE
  // likely the more bindings a page carries.
  const combos: PageDataRead[][] = [
    [
      { sourceCount: 12, degraded: false, fromFloor: false },
      { sourceCount: 0, degraded: true, fromFloor: false },
    ],
    [
      { sourceCount: 0, degraded: true, fromFloor: false },
      { sourceCount: 5, degraded: false, fromFloor: false },
    ],
  ];
  for (const reads of combos) {
    assert.deepEqual(
      decidePageEmptiness({ ...COLLECTION_ONLY_PAGE, reads, drawsContent: NOTHING_DRAWS }),
      { isEmpty: false, emptinessUnknown: false },
      'a page with items must render, whatever a sibling read did',
    );
  }
});

test('PARITY SWEEP: whatever rendered before still renders, for every read combination', () => {
  // The refusal is only ever allowed to replace a 404, never a page. This
  // replays the old verdict (`reads.every(sourceCount === 0)`, verbatim from
  // `git show HEAD~1:buildPageContext.ts`) across the whole combination space
  // and fails if anything that used to render now does not.
  const counts = [0, 3];
  const flags = [false, true];
  for (const c1 of counts) {
    for (const d1 of flags) {
      for (const c2 of counts) {
        for (const d2 of flags) {
          // A degraded read always resolves to the empty sentinel, so
          // `degraded` with a non-zero count is not a state the system can
          // produce and is not worth asserting about.
          if ((d1 && c1 > 0) || (d2 && c2 > 0)) continue;
          const reads: PageDataRead[] = [
            { sourceCount: c1, degraded: d1, fromFloor: false },
            { sourceCount: c2, degraded: d2, fromFloor: false },
          ];
          const renderedBefore = !reads.every((r) => r.sourceCount === 0);
          const verdict = decidePageEmptiness({ ...COLLECTION_ONLY_PAGE, reads, drawsContent: NOTHING_DRAWS });
          const rendersNow = !verdict.isEmpty && !verdict.emptinessUnknown;
          if (renderedBefore) {
            assert.equal(
              rendersNow,
              true,
              `regression: ${JSON.stringify(reads)} rendered before this change and does not now`,
            );
          }
        }
      }
    }
  }
});

test('INVARIANT: isEmpty and emptinessUnknown are never both true', () => {
  const combos: PageDataRead[][] = [
    [],
    [{ sourceCount: 0, degraded: false, fromFloor: false }],
    [{ sourceCount: 0, degraded: true, fromFloor: false }],
    [{ sourceCount: 2, degraded: true, fromFloor: false }],
    [
      { sourceCount: 0, degraded: true, fromFloor: false },
      { sourceCount: 5, degraded: false, fromFloor: false },
    ],
  ];
  for (const reads of combos) {
    const verdict = decidePageEmptiness({ ...COLLECTION_ONLY_PAGE, reads, drawsContent: NOTHING_DRAWS });
    assert.ok(
      !(verdict.isEmpty && verdict.emptinessUnknown),
      `both true for ${JSON.stringify(reads)}, which would make the caller's branch order decide the answer`,
    );
  }
});

// ---------------------------------------------------------------------------
// The refusal must not spread to pages that render fine without the collection
// ---------------------------------------------------------------------------

test('WEDDINGS/TEA-TIME: an authored static page is neither empty nor unknown, degraded or not', () => {
  // These two pages are named in `pageEmptiness.ts` because they 404'd
  // mid-stream on the live site once already. Their whole body is authored
  // prose, so the collection read is irrelevant to them in BOTH directions:
  // they must not 404 when it is empty, and they must not be refused when it
  // fails. Refusing them would swap this bug for an error page on real content.
  const page = {
    isHome: false,
    format: 'standard',
    blocks: [
      {
        id: 'story',
        type: { kind: 'static', dispatchId: 'about' },
        enabled: true,
        config: { labels: { body: '<p>Congratulations, you are getting married!</p>' } },
      },
    ],
  };
  assert.deepEqual(decidePageEmptiness({ ...page, reads: [{ sourceCount: 0, degraded: false, fromFloor: false }], drawsContent: NOTHING_DRAWS }), {
    isEmpty: false,
    emptinessUnknown: false,
  });
  assert.deepEqual(decidePageEmptiness({ ...page, reads: [{ sourceCount: 0, degraded: true, fromFloor: false }], drawsContent: NOTHING_DRAWS }), {
    isEmpty: false,
    emptinessUnknown: false,
  });
});

test('a form page is neither empty nor unknown, degraded or not', () => {
  const page = {
    isHome: false,
    format: 'standard',
    blocks: [{ id: 'f', type: { kind: 'page-template', dispatchId: 'form' }, enabled: true }],
  };
  assert.deepEqual(decidePageEmptiness({ ...page, reads: [{ sourceCount: 0, degraded: false, fromFloor: false }], drawsContent: NOTHING_DRAWS }), {
    isEmpty: false,
    emptinessUnknown: false,
  });
  assert.deepEqual(decidePageEmptiness({ ...page, reads: [{ sourceCount: 0, degraded: true, fromFloor: false }], drawsContent: NOTHING_DRAWS }), {
    isEmpty: false,
    emptinessUnknown: false,
  });
});

// ---------------------------------------------------------------------------
// Byte-parity with the expression this replaced, on healthy data
// ---------------------------------------------------------------------------

test('PARITY: a page with no bindings at all is still empty', () => {
  // The old expression ended in `.every((a) => a.length === 0)` over two empty
  // maps, and `[].every(...)` is `true`. A page that binds nothing has nothing
  // to render, and that verdict is unchanged.
  assert.equal(decidePageEmptiness({ ...COLLECTION_ONLY_PAGE, reads: [], drawsContent: NOTHING_DRAWS }).isEmpty, true);
});

test('PARITY: home, static and the two checkout formats are never empty', () => {
  const reads: PageDataRead[] = [{ sourceCount: 0, degraded: false, fromFloor: false }];
  assert.equal(
    decidePageEmptiness({ isHome: true, format: 'list', blocks: [], reads, drawsContent: NOTHING_DRAWS }).isEmpty,
    false,
  );
  for (const format of ['static', 'checkout-success', 'checkout-cancel']) {
    assert.equal(
      decidePageEmptiness({ isHome: false, format, blocks: [], reads, drawsContent: NOTHING_DRAWS }).isEmpty,
      false,
      `${format} must never be reported empty`,
    );
  }
});

// ---------------------------------------------------------------------------
// A SOCIAL READ MUST NOT BE ABLE TO 404 A PAGE
// ---------------------------------------------------------------------------
//
// The second shape of the same defect, and it is NOT a failed read. The social
// post mapper drops any row with no re-hosted picture or no outbound address
// (`../collections/socialPost.ts`), so a feed that came back with six posts
// can legitimately map to zero displayable items. Counted after the mapper,
// that read is byte-identical to an integration holding nothing, and on a page
// whose only body is the band the verdict above turns it into `notFound()`.
//
// A 404 on a live, published URL is a deindexing instruction. A feed with
// nothing to show is an empty section: the renderer already drops an
// integration-bound section with no items outright
// (`dropHiddenIntegrationSections`), so the page renders as itself minus the
// band. That is a degrade an owner can see and fix. The 404 is not.

/**
 * A social read as `getIntegrationItems` returns it when the mapper kept
 * nothing: six rows in, zero items out.
 *
 * Bound to a `const` rather than written inline at the call site on purpose.
 * As a fresh object literal TypeScript's excess-property check would reject
 * the `items` field, and dropping `items` would make the fixture stop showing
 * the very gap it exists to describe.
 */
const SOCIAL_READ_ALL_DROPPED = { items: [], sourceCount: 6, degraded: false, fromFloor: false };

/** The same page's read when the integration genuinely holds nothing. */
const SOCIAL_READ_NOTHING_UPSTREAM = { items: [], sourceCount: 0, degraded: false, fromFloor: false };

test('a social band whose every post was dropped renders an empty section, NOT a 404', () => {
  const verdict = decidePageEmptiness({
    ...COLLECTION_ONLY_PAGE,
    reads: pageDataReads([SOCIAL_READ_ALL_DROPPED]),
    drawsContent: NOTHING_DRAWS,
  });
  assert.equal(
    verdict.isEmpty,
    false,
    'six rows came back; the mapper dropping all six is not a page that does not exist',
  );
  assert.equal(
    verdict.emptinessUnknown,
    false,
    'the read SUCCEEDED, so the verdict is knowable and the caller must not refuse either',
  );
});

test('CONTROL: a page that is genuinely empty for non-social reasons still 404s', () => {
  // The half that makes the test above mean something. Without it, "a social
  // band never 404s" is also satisfied by an emptiness verdict that has simply
  // stopped working, and the A Bakeshop Weddings and Tea-Time 404s that
  // `pageEmptiness.ts` exists to get RIGHT would go unnoticed.
  const verdict = decidePageEmptiness({
    ...COLLECTION_ONLY_PAGE,
    reads: pageDataReads([SOCIAL_READ_NOTHING_UPSTREAM]),
    drawsContent: NOTHING_DRAWS,
  });
  assert.equal(verdict.isEmpty, true, 'nothing upstream and nothing authored is still an empty page');
  assert.equal(verdict.emptinessUnknown, false);

  // And the degraded case keeps behaving as it did: a read that FAILED is
  // still unknowable rather than empty, whatever the source count says.
  const degraded = decidePageEmptiness({
    ...COLLECTION_ONLY_PAGE,
    reads: pageDataReads([{ sourceCount: 0, degraded: true, fromFloor: false }]),
    drawsContent: NOTHING_DRAWS,
  });
  assert.equal(degraded.isEmpty, false);
  assert.equal(degraded.emptinessUnknown, true);
});

test('CONTROL: the verdict reads the SOURCE count, so a mapped count cannot be substituted', () => {
  // `pageDataReads` is the one conversion point, and its parameter names the
  // field. Handing it the same read counted AFTER the mapper is what the
  // defect was, and it produces the opposite verdict on identical data.
  const asSourced = decidePageEmptiness({
    ...COLLECTION_ONLY_PAGE,
    reads: pageDataReads([SOCIAL_READ_ALL_DROPPED]),
    drawsContent: NOTHING_DRAWS,
  });
  const asMapped = decidePageEmptiness({
    ...COLLECTION_ONLY_PAGE,
    reads: pageDataReads([
      { sourceCount: SOCIAL_READ_ALL_DROPPED.items.length, degraded: false, fromFloor: false },
    ]),
    drawsContent: NOTHING_DRAWS,
  });
  assert.equal(asSourced.isEmpty, false);
  assert.equal(asMapped.isEmpty, true, 'sanity: counting the mapped items IS the 404, as it was');
});

test('SOURCE PIN: buildPageContext counts the rows read, never the items mapped', () => {
  const code = source('./buildPageContext.ts');
  assert.ok(
    code.includes('pageDataReads([...collectionEntries, ...integrationEntries])'),
    'the emptiness input must come from the one conversion point in ./pageEmptiness.ts',
  );
  assert.ok(
    !/count: items\.length/.test(code),
    'counting the mapped items is the defect: a dropped social feed reads as an absent page',
  );
});

test('SOURCE PIN: every fetcher reports a source count the mapper cannot have touched', () => {
  const code = source('../collections/index.ts');
  for (const fn of ['getCollectionItems', 'getIntegrationItems']) {
    const start = code.indexOf('export async function ' + fn + '(');
    assert.ok(start > 0, 'sanity: ' + fn + ' not found, this assertion read nothing');
    const nextExport = code.indexOf('\nexport ', start + 1);
    const body = code.slice(start, nextExport === -1 ? undefined : nextExport);
    assert.ok(
      body.includes('sourceCount: items.length'),
      fn + ' must count the UNWRAPPED rows, which is the one count no mapper has seen',
    );
  }
  // `items` inside those bodies is the raw array from `unwrap()`; the mapped
  // array is built inline in the return. Asserted so the line above cannot be
  // read as counting the mapped items under a different name.
  assert.ok(
    code.includes('const { items, totalCount, richTextImageUrls } = unwrap(raw);'),
    'sanity: `items` must still be the raw, unmapped rows at the point it is counted',
  );
});

// ---------------------------------------------------------------------------
// Source pins for the call sites a plain-Node test cannot execute
// ---------------------------------------------------------------------------
//
// Same convention, and the same motivation, as `degradedRender.test.ts`:
// mutation testing has already proved once in this codebase that deleting an
// SEO gate leaves the whole suite green (review-templates-106.md B2). Every
// module below imports `server-only` or carries JSX, so this suite cannot call
// it.

const source = (relative: string): string =>
  readFileSync(new URL(relative, import.meta.url), 'utf8');

test('SOURCE PIN: buildPageContext no longer infers emptiness from raw array lengths', () => {
  const code = source('./buildPageContext.ts');
  assert.ok(
    !code.includes('.every((a) => a.length === 0)'),
    'the inline count over the item maps is the defect: it cannot see a failed read',
  );
  assert.ok(
    code.includes('decidePageEmptiness('),
    'the verdict must come from the pure, tested decision in ./pageEmptiness.ts',
  );
  assert.ok(
    code.includes('emptinessUnknown'),
    'buildPageContext must report an unknowable verdict, not just suppress the empty one',
  );
});

test('SOURCE PIN: both collection reads report whether the read happened', () => {
  const code = source('../collections/index.ts');
  assert.ok(code.includes('readOrDegrade'), 'the swallowed failure has to be caught where it is still visible');
  // Both fetchers feed the emptiness verdict, so fixing only one leaves half the
  // bug shipping. Asserted per FUNCTION rather than as a whole-file occurrence
  // count: a count breaks the moment a legitimate third fetcher is added, which
  // is a false alarm, and it would also count mentions in comments.
  for (const fn of ['getCollectionItems', 'getIntegrationItems']) {
    const start = code.indexOf('export async function ' + fn + '(');
    assert.ok(start > 0, 'sanity: ' + fn + ' not found, this assertion read nothing');
    const nextExport = code.indexOf('\nexport ', start + 1);
    const body = code.slice(start, nextExport === -1 ? undefined : nextExport);
    assert.ok(
      body.includes('readOrDegrade'),
      fn + ' must report a failed read rather than swallow it into an empty list',
    );
    assert.ok(body.includes('degraded,'), fn + ' must return the flag it obtained');
  }
  assert.ok(
    code.includes('degraded: boolean'),
    'the flag is non-optional so an un-updated caller cannot silently read false',
  );
});

test('SOURCE PIN: the products bridge carries the flag too', () => {
  // A storefront group composes onto ordinary `grid` and `list` pages under the
  // universal page model, so a degraded PRODUCTS read reaches the same 404 that
  // a degraded collection read does.
  //
  // Anchored to CODE, not to prose. An earlier version of this test asserted
  // only that the strings `getProductsRead` and `degraded` appeared in the
  // file, and both appear in that file's own comments: reverting the call to
  // `getProducts` and dropping the flag would have left it green.
  const code = source('./productBridge.ts');
  assert.ok(
    code.includes('await getProductsRead({'),
    'the bridge must CALL the read that reports degradation, not merely mention it',
  );
  assert.ok(
    // site-first-read-fallback widened it by `fromFloor` (always false here:
    // product reads opt out of the floor), re-pointed in the same change.
    code.includes('return { items, degraded, fromFloor, richTextImageUrls, sourceCount: products.length };'),
    'and it must actually return the flag to buildPageContext',
  );
  // H177 widened this return by one field and the social pass widened it by a
  // second. The pin was updated rather than loosened: matching the WHOLE
  // literal is what stops a future edit dropping `degraded` back out while
  // leaving the word in a comment, which is the vacuity this test was
  // rewritten to close in the first place. `sourceCount` is pinned to
  // `products.length` and not to `items.length` for the same reason it exists
  // at all — see `pageEmptiness.ts`.
});

test('SOURCE PIN: the LIVE generic-format guard refuses BEFORE it can notFound(), ABOVE the Suspense boundary', () => {
  // `src/lib/renderComposedPage.tsx` is where standard/list/grid actually land:
  // `[slug]/page.tsx` returns early into it for every generic format.
  //
  // QA-G1-2 moved the guard out of ComposedPageBody and into the un-suspended
  // parent, so a 404 is a real status and a refusal a real 5xx. Sliced to the
  // parent's body up to its <ComposedPageBody (its <Suspense> until F323 removed
  // the box), the same discipline the [slug] pin below
  // uses: over whole-file text one comment mentioning either call makes this
  // pass or fail for no reason, and this file's comments are dense.
  const whole = source('../../renderComposedPage.tsx');
  const parentAt = whole.indexOf('export async function renderComposedPage(');
  const boundaryAt = whole.indexOf('<ComposedPageBody', parentAt);
  assert.ok(parentAt > 0 && boundaryAt > parentAt, 'sanity: this test read nothing');
  const code = whole.slice(parentAt, boundaryAt);
  const refusalAt = code.indexOf('refuseUnknownEmptiness(');
  const notFoundAt = code.indexOf('notFound()');
  assert.ok(refusalAt > 0, 'the guard must refuse a degraded read rather than 404 it');
  assert.ok(notFoundAt > 0, 'the genuine-empty 404 must run above the boundary, or its status is already 200');
  assert.ok(
    refusalAt < notFoundAt,
    'refuse first, or an unknowable verdict falls through to the 404 this fix exists to prevent',
  );
  assert.ok(
    code.includes('if (emptinessIsDecidable(composedPage, productQuery))'),
    'the early read stays scoped to pages that could be empty, and skips a shopper-narrowed query',
  );
  assert.ok(
    source('./pageEmptiness.ts').includes("GENERIC_FORMATS.has(page.format ?? '') &&"),
    'the refusal stays scoped to the same formats the 404 was scoped to',
  );

  // And nothing below the boundary can call notFound() any more: from there it
  // would only swap the body under an already-committed 200.
  const bodyAt = whole.indexOf('async function ComposedPageBody');
  assert.ok(bodyAt > boundaryAt, 'sanity: the body was found');
  const body = whole.slice(bodyAt);
  assert.ok(!body.includes('notFound()'), 'ComposedPageBody must not 404 after the shell flushed');
  assert.ok(body.includes('context ??'), 'the body renders the context the parent already read');
});

test('SOURCE PIN: both guards refuse through the SAME helper, so they cannot drift', () => {
  // The two copies of this guard have drifted before on this exact boundary:
  // the transitional title band was hand-mirrored between these same two files
  // under a "cannot drift" comment and drifted anyway. Routing both through one
  // function makes agreement structural; this pin is what stops a future edit
  // from inlining one of them again and taking the Sentry capture with it.
  for (const relative of ['../../renderComposedPage.tsx', '../../../app/sr/[site]/[v]/[slug]/page.tsx']) {
    const code = source(relative);
    assert.ok(
      code.includes('refuseUnknownEmptiness(') &&
        code.includes('@/lib/degradedPageRefusal'),
      `${relative} must refuse through the shared helper, not a local throw`,
    );
  }
});

test('SOURCE PIN: the refusal is CAPTURED, because a throw reaches Sentry from nowhere here', () => {
  // `src/instrumentation.ts` exports no `onRequestError` hook, so a server
  // component's throw reaches Sentry only through `error.tsx` on the client,
  // where Next has already replaced the message with a digest. Without the
  // explicit capture the refusal is invisible, and "fail visibly" is the entire
  // argument for preferring it to a silent 404.
  const helper = source('../../degradedPageRefusal.ts');
  assert.ok(
    helper.includes('Sentry.captureException('),
    'the refusal must be captured explicitly or it cannot be counted',
  );
  assert.ok(
    helper.includes('buildDegradedRefusalCapture('),
    'and it must use the shared capture shape, so it is one alertable Issue fleet-wide',
  );
  const instrumentation = source('../../../instrumentation.ts');
  assert.ok(
    !instrumentation.includes('onRequestError'),
    'if an onRequestError hook is ever added, revisit whether this capture is still needed',
  );
});

test('SOURCE PIN: the [slug] mirror of the guard refuses first as well', () => {
  // Kept in lockstep by this file's own "Mirrors the guard" contract. It is
  // currently unreachable for standard/list/grid (they return early into
  // renderComposedPage), which is exactly why a test has to hold it correct:
  // nothing else exercises it, and the transitional title band already drifted
  // once under the same conditions.
  const whole = source('../../../app/sr/[site]/[v]/[slug]/page.tsx');
  const bodyAt = whole.indexOf('async function ComposedFormatBody');
  assert.ok(bodyAt > 0, 'sanity: this test read nothing');
  const body = whole.slice(bodyAt);

  const refusalAt = body.indexOf('refuseUnknownEmptiness(');
  const notFoundAt = body.indexOf('return notFound()');
  assert.ok(refusalAt > 0, 'the mirrored guard must refuse a degraded read too');
  assert.ok(notFoundAt > 0, 'sanity: the genuine-empty 404 is still here');
  assert.ok(refusalAt < notFoundAt, 'refuse first, same order as the live copy');
});

// ---------------------------------------------------------------------------
// RW4-6: a failed list read on a page that HAS other content
// ---------------------------------------------------------------------------
//
// The emptiness verdict above never fires for such a page (`pageCouldBeEmpty`
// rules it out), so before RW4-6 it rendered a complete-looking 200 with the
// list gone, and on an ISR home page that render was stored and kept being
// served after recovery. `someListReadFailed` is the flag the routes read.

test('RW4-6 REFUSE: one failed read among healthy ones is reported, whatever the page holds', () => {
  const reads: PageDataRead[] = [
    { sourceCount: 3, degraded: false, fromFloor: false },
    { sourceCount: 0, degraded: true, fromFloor: false },
  ];
  assert.equal(someListReadFailed(reads), true);
  // The case RW4-6 is about: the emptiness verdict says "not empty, not
  // unknown" for a page with a written hero, so nothing else would notice.
  const verdict = decidePageEmptiness({
    isHome: false,
    format: 'standard',
    blocks: [{ id: 'h', type: { kind: 'home-section', dispatchId: 'hero' }, enabled: true }],
    hero: { title: 'Questions we hear' },
    reads,
    drawsContent: NOTHING_DRAWS,
  });
  assert.deepEqual(verdict, { isEmpty: false, emptinessUnknown: false });
});

test('RW4-6 REFUSE: a home page with a failed read is reported too', () => {
  // Home is the route ISR page-caches, so it is the one where a missed flag
  // was stored rather than just served.
  assert.equal(someListReadFailed(pageDataReads([{ sourceCount: 0, degraded: true, fromFloor: false }])), true);
});

test('RW4-6 ALLOW: healthy reads, including genuinely empty ones, are not a failure', () => {
  assert.equal(someListReadFailed([]), false, 'a page with no lists has nothing that failed');
  assert.equal(
    someListReadFailed([
      { sourceCount: 0, degraded: false, fromFloor: false },
      { sourceCount: 5, degraded: false, fromFloor: false },
    ]),
    false,
    'an empty collection that answered is an answer, not a failure',
  );
});

test('RW4-6 ALLOW/REFUSE end to end through readOrDegrade', async () => {
  const empty = () => ({ items: [] as unknown[], totalCount: 0 });
  const answeredEmpty = await readOrDegrade(empty, async () => ({ items: [], totalCount: 0 }));
  const failed = await readOrDegrade(empty, async (fallback) => fallback);
  const toRead = (o: typeof answeredEmpty) => ({ sourceCount: o.value.items.length, degraded: o.degraded, fromFloor: false });
  assert.equal(someListReadFailed(pageDataReads([toRead(answeredEmpty)])), false);
  assert.equal(someListReadFailed(pageDataReads([toRead(answeredEmpty), toRead(failed)])), true);
});

test('SOURCE PIN (RW4-6): buildPageContext reports the flag from the tested predicate', () => {
  const code = source('./buildPageContext.ts');
  assert.ok(
    code.includes('listReadFailed: someListReadFailed(reads)'),
    'the flag must come from the same reads the emptiness verdict uses',
  );
});

test('SOURCE PIN (RW4-6): the notice takes the render off the caches before it renders', () => {
  const code = source('../../../components/ListLoadFailedNotice.tsx');
  const fnAt = code.indexOf('export default async function ListLoadFailedNotice(');
  assert.ok(fnAt > 0, 'sanity: this test read nothing');
  const body = code.slice(fnAt);
  const bailAt = body.indexOf('await bailOutOfCachingDegradedRender();');
  const returnAt = body.indexOf('return (');
  assert.ok(bailAt > 0, 'without the bail an ISR page stores the incomplete render');
  assert.ok(bailAt < returnAt, 'bail first, so no path renders the note without it');
});

test('SOURCE PIN (FQ-3): the notice text is a child of the content-grid, not a grid item', () => {
  // `.content-grid` is `display: grid` and places only its CHILD ELEMENTS in
  // the content track. Bare text on the grid element itself lands in the first
  // gutter-width track, which rendered the note 61px wide, one word per line.
  const code = source('../../../components/ListLoadFailedNotice.tsx');
  const body = code.slice(code.indexOf('export default async function ListLoadFailedNotice('));
  const sentence = 'Part of this page could not load.';
  const gridAt = body.indexOf('className="content-grid');
  const textAt = body.indexOf(sentence);
  assert.ok(gridAt > 0 && textAt > 0, 'sanity: this test read nothing');
  const gridTagEnd = body.indexOf('>', gridAt);
  assert.ok(gridTagEnd > gridAt && gridTagEnd < textAt, 'sanity: the grid tag closes before the text');
  const directContent = body.slice(gridTagEnd + 1, body.indexOf('<', gridTagEnd + 1));
  assert.equal(directContent.trim(), '', 'the content-grid element must not hold the text directly');
  const childOpen = body.lastIndexOf('<', textAt);
  assert.ok(childOpen > gridTagEnd, 'the text must sit inside a child element of the grid');
  assert.ok(
    !body.slice(childOpen, textAt).includes('content-grid'),
    'the child holding the text must not itself be a content-grid',
  );
});

test('SOURCE PIN (RW4-6): every composed body renders the notice on a failed read', () => {
  // The three places a page body is composed from buildPageContext. Each is
  // sliced to its own function so a mention elsewhere in the file cannot pass.
  const sites: [string, string][] = [
    ['../../renderComposedPage.tsx', 'async function ComposedPageBody('],
    ['../../../app/sr/[site]/[v]/[slug]/page.tsx', 'async function ComposedFormatBody('],
    ['../../../app/sr/[site]/[v]/page.tsx', 'async function Resolved('],
  ];
  for (const [file, fn] of sites) {
    const whole = source(file);
    const at = whole.indexOf(fn);
    assert.ok(at > 0, 'sanity: ' + fn + ' not found in ' + file);
    const next = whole.indexOf('\nexport ', at + 1);
    const body = whole.slice(at, next === -1 ? undefined : next);
    assert.ok(body.includes('listReadFailed'), fn + ' must read the flag');
    assert.ok(
      body.includes('{listReadFailed && <ListLoadFailedNotice />}'),
      fn + ' must render the notice (and with it the cache bail) on a failed read',
    );
  }
});
