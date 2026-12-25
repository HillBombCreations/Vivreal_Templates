/**
 * Cache-invalidation profile the Studio-edit webhook (`POST /api/revalidate`)
 * used. Release E removed that webhook: a save bumps the site version, which every content read carries as `v=`.
 *
 * Next 16's `revalidateTag(tag, profile)` takes either a named `cacheLife`
 * profile or an inline `{ expire }` object, and the two behave very
 * differently against the tag manifest:
 *
 *   'max'         -> writes { stale: now, expired: now + 365d }. The read-side
 *                    predicate `areTagsExpired()` requires `expired <= now`, so
 *                    the entry is NEVER dropped: it is served stale one more
 *                    time and repaired by a best-effort background refetch.
 *   { expire: 0 } -> writes { stale: now, expired: now }, which DOES satisfy
 *                    `areTagsExpired()`. The entry is dropped and the very next
 *                    render refetches.
 *
 * A customer who just saved an edit must not be served the pre-edit bytes even
 * once, so this site uses the hard form.
 *
 * This lives in its own module, rather than inline in the route, so the
 * behaviour can be proven by CALLING Next's real revalidation path in
 * cacheInvalidation.test.ts. `route.ts` imports `next/server` and cannot be
 * loaded by `node --experimental-strip-types`, and a source-regex assertion on
 * the literal `{ expire: 0 }` would prove nothing about what Next does with it.
 *
 * SCOPE: this repairs the invalidation on the Amplify compute instance that
 * receives the webhook. It cannot reach the OTHER instances serving the same
 * site, because the tag manifest is a per-process Map. For the site shell that
 * window is now closed by the site version fence below (F41), which every
 * shell reader goes through; other reads are still bounded by
 * SITE_CACHE_TTL_SECONDS. A NEW instance never sees a webhook at all; since
 * F698 (release D) the build dates every stored page at its build
 * (`scripts/build-seed-dates.mjs`, `routeCacheLastModified`), so the 300 s
 * window holds on a new instance too: a build copy older than it renders on
 * that instance's first request instead of answering as fresh.
 */
export const HARD_INVALIDATION = { expire: 0 } as const;

/**
 * The site version fence (F41, owner decision OD-01, 2026-11-05), as ONE read
 * state machine for every shell reader (RW-4). The design, with its
 * invariants I1 to I9, its transitions table and its mutation map, is vivreal-hq
 * docs/projects/release-plan-open-backlog/design-t2-fence-state.md (revision 3).
 * This comment names the parts; the design is the spec.
 *
 * WHY. A Studio save reaches ONE compute instance (the revalidate webhook).
 * Every other instance kept its copy of the shell for up to the cache TTL, and
 * the edge copy at client.vivreal.io lives 60 s. The fence asks VR_Client_API
 * `GET /tenant/siteVersion` (CL7) for the site's `updatedAt` and reads the
 * shell keyed by it (`&v=<updatedAt>`), so a save is a new data-cache key and a
 * new edge key everywhere. Its state lives for the life of the instance, while
 * the content it names lives in layers with other lifetimes. So when a layer
 * misses, the machine decides, never the reader.
 *
 * STATE (one per process, `../api/siteData/siteVersionFence.ts`):
 *  - `K`, the newest version known; only moves forward.
 *  - `NV`, the site answered "no `updatedAt`" while nothing was known.
 *  - `L`, the newest public live shell served; only moves forward, kept as a
 *    clone and served as a clone.
 *  - the probe slot: at most one probe per `SITE_VERSION_INTERVAL_MS`.
 *
 * READERS (`readerClassFor`): FULL (an ordinary page, a share image, a
 * sitemap, the IndexNow list, each rendered per request) probes and may read
 * fresh; KNOWN (home, any regeneration, every other route) reads `K` with no
 * probe and no uncached call; PLAIN (the build, a preview, no site id) reads
 * as before the fence and learns nothing.
 *
 * ONE RESOLUTION (`resolve`): plan a target (V = the version `K`, F = fresh,
 * Pl = plain), follow the chain V, F, Pl on a non-live answer inside a time
 * budget, choose the newest of the live answers and `L`, mark the answer stale
 * when it may be older than the stored site, or when `L` answers with no live
 * read in the resolution (TPL-10; a stale shell refuses every negative claim),
 * learn, and log one line when the answer is not the target.
 */

/** At most one probe per this many milliseconds per instance (OD-01). */
export const SITE_VERSION_INTERVAL_MS = 5_000;

/**
 * The probe step's wait, in awake time. A warm Client answers in under 0.9 s
 * (7 days of Client logs: p99 742 ms, slowest `siteDetails` 881 ms); a cold one
 * takes seconds and is a failed probe, which the reads below absorb.
 */
export const SITE_VERSION_TIMEOUT_MS = 1_500;

/** The reads budget after the probe step, awake time, while this instance has served a shell (`L`). */
export const SHELL_READS_BUDGET_MS = 3_000;

/**
 * The reads budget before any shell was served: one cold Client (Init max 4.13 s plus 0.88 s, 5.01 s)
 * and 0.5 s over it was 5,500; site-server capacity T7 (S15 cold) moves it to 6,100, the cold
 * Client API figure the resolver's cold host read shares, inside the S16 chain
 * (`deadlineChain.test.ts`).
 */
export const SHELL_READS_BUDGET_COLD_MS = 6_100;

/**
 * One read's deadline while `L` exists. SW-C28 (release C, decisions.md:1163;
 * research-overnight-2026-11-21.md 2): 2,500, above the cold key checker the
 * read can meet even on a busy instance (VR_Client_Auth Init 1,495 and 1,518
 * ms plus about 380 ms of work, 1,898 ms, the 15:29:48Z home page snapshot)
 * with this file's 0.5 s margin; it also clears the slowest warm handler
 * (881 ms). It was 1,500, which cut that read and served the snapshot.
 */
export const SHELL_READ_DEADLINE_MS = 2_500;

/**
 * One read's deadline before any shell was served: a cold Client still answers.
 * It was 0.5 s over its measured 5.01 s worst case (5,500); site-server capacity T7 (S15 cold)
 * moves it to 6,100 with the budget above. A deadline is never cut below the callee's worst case
 * to make a budget figure true (design step 3, review pass 7 B1).
 */
export const SHELL_READ_DEADLINE_COLD_MS = 6_100;

/**
 * T-268 (F268): after this much WALL-CLOCK time with no live shell answer,
 * the instance's next resolution reads with the cold deadline and budget even
 * though it holds `L`.
 *
 * Why: the warm limits assume a warm path, and a quiet instance does not have
 * one. Amplify freezes the process between requests, so after a quiet spell
 * the first read opens a new connection (its pooled one is dead) through
 * CloudFront and API Gateway, and the Client's Lambda may be cold too. On
 * 2026-11-13 vivreal.io's first `siteDetails` read after hours of quiet was
 * cut at its 1,515 ms limit while VR_Client_API answered it in 386 ms with no
 * cold start, so the time went before the Lambda; at 10:45 that day the
 * neighbouring Client calls showed 2.7 s cold starts. The page was served
 * from the snapshot and Sentry took an error (TEMPLATES-6) and a warning
 * (TEMPLATES-G) for a read that was merely slow to start.
 *
 * `deps.now()` is wall clock, which counts frozen time, so it measures the
 * quiet spell itself. Every resolution until a live answer arrives gets the
 * cold limits, so concurrent first requests share them. Five minutes is the
 * shell's data-cache window at the provisioned TTL (300 s), the gap past which
 * a read goes upstream rather than to the data cache; a busier instance keeps
 * the warm limits, and with them the fast answer from `L` when a read is slow.
 */
export const QUIET_SPELL_MS = 300_000;

/** CL7's own path, built in one place. */
export function siteVersionPath(siteId: string): string {
  return `/tenant/siteVersion?siteId=${encodeURIComponent(siteId)}`;
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/**
 * The version in a CL7 answer (the envelope's `data`), or null when it is not
 * this site's or not an ISO instant. A site stored without `updatedAt`
 * answers null, which reads as "no version" (`answersNoVersion`).
 */
export function readSiteVersion(data: unknown, siteId: string): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const { siteId: answered, updatedAt } = data as { siteId?: unknown; updatedAt?: unknown }; // both read as unknown and checked here
  if (answered !== siteId) return null;
  return typeof updatedAt === 'string' && ISO_INSTANT.test(updatedAt) ? updatedAt : null;
}

/**
 * Whether a CL7 answer is this site's, stored with no `updatedAt`: a real
 * "this site has no version", unlike another site's id or a value that is not
 * an instant, which are failures.
 */
function answersNoVersion(data: unknown, siteId: string): boolean {
  if (typeof data !== 'object' || data === null) return false;
  const { siteId: answered, updatedAt } = data as { siteId?: unknown; updatedAt?: unknown }; // both read as unknown and checked here
  return answered === siteId && (updatedAt === null || updatedAt === undefined);
}

/** The shell read's path with the version on it, or the path as given when there is none. */
export function versionedPath(path: string, version: string | null): string {
  if (!version) return path;
  return `${path}${path.includes('?') ? '&' : '?'}v=${encodeURIComponent(version)}`;
}

/** Whether `a` is a later instant than `b` (both pass `ISO_INSTANT`). */
function isLater(a: string, b: string): boolean {
  return Date.parse(a) > Date.parse(b);
}

/**
 * A shell's own version (R5 `updatedAt`, the instant CL7 answers): `nv` when the
 * site has none, `u` when it is an ISO instant, neither when it is malformed.
 */
function shellVersion(value: unknown): { u: string | null; nv: boolean } {
  if (typeof value !== 'object' || value === null) return { u: null, nv: false };
  const raw = (value as { updatedAt?: unknown }).updatedAt; // read as unknown and checked here
  if (raw === null || raw === undefined) return { u: null, nv: true };
  return { u: typeof raw === 'string' && ISO_INSTANT.test(raw) ? raw : null, nv: false };
}

/** FULL, KNOWN or PLAIN (design section 6). PLAIN is decided by the caller (build, preview, no site id). */
export type ReaderClass = 'full' | 'known' | 'plain';

/**
 * The readers that probe and may read fresh, by the name Next gives the render
 * (`workStore.page`), only in a request render (`type === 'request'`; a
 * regeneration and a build prerender are other types). Design section 6:
 * OD-01's ordinary pages (`/book` and `/booking/manage` were FULL at the
 * approved base under the "every page but home" rule and stay FULL), and the
 * share image, sitemap and IndexNow routes, which must never lag the page.
 * Each is rendered per request, so a probe or an uncached read there cannot
 * turn a cached response dynamic.
 */
// A site's pages render under /sr/[site]/[v] (release E, hosting design 6.3), so Next names them there.
export const FULL_READERS: ReadonlySet<string> = new Set([
  '/sr/[site]/[v]/[slug]/page',
  '/sr/[site]/[v]/[slug]/[itemId]/page',
  '/sr/[site]/[v]/[...segments]/page',
  '/sr/[site]/[v]/book/page',
  '/sr/[site]/[v]/booking/manage/page',
  '/og/[slug]/route',
  '/og/[slug]/[itemId]/route',
  '/sitemap.xml/route',
  '/sitemaps/[file]/route',
  '/api/indexnow/urls/route',
]);

/**
 * The shell readers under `src/app` that are KNOWN by design (section 6): home
 * and `domains` (cached pages, where a probe or an uncached read would turn
 * the cached response dynamic), the metadata routes, the brand and item
 * images, and the IndexNow key file. Each adds no Client call and is never
 * older than `L`. `readerClassFor` does not consult this list: KNOWN is what
 * everything that is not FULL gets, by the fail-safe rule below. The list
 * exists so that every shell reader in `src/app` is DECLARED in one of the two
 * (review pass 6 N4): a page or route added later that reads the shell and
 * names itself in neither fails `cacheInvalidation.readers.test.ts`, instead
 * of silently taking the default. The root layout and `not-found.tsx` read
 * the shell inside the request of the page they wrap, so they share that
 * page's one resolution (`siteVersionFence.ts`, `RESOLUTIONS`) and its class;
 * a direct request for an unknown address renders `/_not-found/page`.
 */
export const KNOWN_READERS: ReadonlySet<string> = new Set([
  '/sr/[site]/[v]/page',
  '/sr/[site]/[v]/domains/page',
  '/_not-found/page',
  '/robots.txt/route',
  '/icon/route',
  '/apple-icon/route',
  '/brand/logo/route',
  '/img/[slug]/[itemId]/route',
  '/img/[slug]/[itemId]/[file]/route',
  '/api/indexnow/key/[key]/route',
]);

/**
 * FULL or KNOWN from Next's two work stores (the same internals
 * `queryReadGate.ts` reads, pinned by `next ~16.4.1`). Everything that is not a
 * FULL reader in a request render is KNOWN: home, every regeneration, every
 * other route handler, and anything unreadable. KNOWN only ever reads through
 * the data cache.
 */
export function readerClassFor(
  unitStore: { type?: unknown } | undefined,
  workStore: { page?: unknown } | undefined,
): 'full' | 'known' {
  if (unitStore?.type !== 'request') return 'known';
  const page = workStore?.page;
  return typeof page === 'string' && FULL_READERS.has(page) ? 'full' : 'known';
}

/** V reads the known version, F reads fresh, Pl reads the plain key. */
export type ShellStep = 'V' | 'F' | 'Pl';

/** The shell reads one resolution may make. Each takes the abort signal of its deadline. */
export interface ShellReads<T> {
  /**
   * A data-cache read of `path` (the plain key, or `path&v=<K>`). An aborted
   * signal makes it cache-only. `onRefused` runs when the Client refused the
   * read with a 4xx (a Client without #137 refuses any `v`, R1).
   */
  readonly cached: (path: string, signal: AbortSignal, onRefused?: () => void) => Promise<T>;
  /**
   * D-77: the plain path read upstream, past the data cache. A Client without
   * #137 answers only plain reads, so once it refused a `v` this is how a FULL
   * reader learns what is stored now: a plain data-cache copy can be older
   * than the save (another instance's, or this one's before the webhook's
   * purge applied), and serving it made a page saved meanwhile answer 500.
   */
  readonly plain: (signal: AbortSignal) => Promise<T>;
  /**
   * A read no cache can answer from before it began (past the data cache,
   * keyed at the edge by its own start instant). `refused` is true only when
   * the Client refused it with a 4xx (a Client without #137), never for a
   * timeout, a memo short-circuit, a 5xx or a network error (R1).
   */
  readonly fresh: (signal: AbortSignal) => Promise<{ value: T; refused: boolean }>;
  /** The site's floor for this path when no read answered at all, else the fallback. */
  readonly floor: () => T | Promise<T>;
}

/** What one resolution serves, and whether it may be older than the stored site. */
export interface ShellResolution<T> {
  readonly value: T;
  /** A stale shell refuses every negative claim (a 404, an IndexNow list, an empty sitemap). */
  readonly stale: boolean;
}

/** The probe step's outcome for this render. */
export type ProbeOutcome = 'fresh' | 'slow' | 'failed' | 'skipped';

/** One `site.shell.degraded` line: the answer did not come from the plan's target (I8). */
export interface DegradedShellLine {
  readonly reader: ReaderClass;
  readonly probe: ProbeOutcome;
  readonly target: ShellStep;
  readonly answeredBy: ShellStep | 'L' | 'floor';
  readonly stale: boolean;
  readonly ms: number;
}

export interface SiteVersionFenceDeps {
  readonly siteId: string;
  /** CL7's `data`, or a throw for any failure. Aborted by `signal` on the timeout. */
  readonly probe: (signal: AbortSignal) => Promise<unknown>;
  readonly now: () => number;
  /** An awake-time timer (`startAwakeTimeout`), so a frozen instance never times out on thaw. */
  readonly startTimeout: (ms: number, onExpire: () => void) => { cancel(): void };
  /** An awake-time stopwatch (`startAwakeStopwatch`): the budget's clock. */
  readonly startStopwatch: () => { awakeMs(): number; stop(): void };
  readonly onProbeFailure?: (reason: string) => void;
  readonly onDegraded?: (line: DegradedShellLine) => void;
  /** How `L` is copied in and out (default `structuredClone`): one render's edits never reach another (I9). */
  readonly clone?: <V>(value: V) => V;
}

export interface SiteVersionFence {
  /**
   * One shell resolution for a reader of class `reader` (design section 3). `request` is the request's key (Next's
   * work store, the key `siteData/siteVersionFence.ts` already keeps one resolution per request on): with it, the
   * fence records when this request's reads window began, for `readDeadlineMs(request)`.
   */
  resolve<T>(reader: ReaderClass, reads: ShellReads<T>, path: string, isLive: (value: T) => boolean, request?: object): Promise<ShellResolution<T>>;
  /** A `site.*` webhook: the next FULL render probes first. Never waits (G5). */
  markProbeDue(): void;
  /**
   * The deadline one render-term read gets now (site-server capacity T7, review pass 1 B2, and the plan delta after
   * it). Warm, the shell's warm per-read deadline, `SHELL_READ_DEADLINE_MS`. Cold, the shell's own `bounded()` rule
   * on the request's one reads window: min(`SHELL_READ_DEADLINE_COLD_MS`, `SHELL_READS_BUDGET_COLD_MS` minus the
   * awake time since this request's shell reads began), so the request's reads, shell and render, all end within
   * one cold window (S16). A request that made no shell resolution has an unspent window: the full cold deadline.
   * 0 means the window is spent: the read is not made.
   */
  readDeadlineMs(request?: object): number;
}

/**
 * The process-global slot holding one fence per site id (`./api/siteData/siteVersionFence.ts` fills it). Read here
 * too, so a render-term read takes its deadline from its site's fence without importing that module, which
 * imports `./api/client.ts`.
 */
export const SITE_VERSION_FENCES_SLOT = Symbol.for('vivreal.templates.siteVersionFences');

/**
 * The deadline a render-term read of `siteId` in `request` gets (site-server capacity T7, review pass 1 B2, and the
 * plan delta after it): its fence's `readDeadlineMs(request)`, or `SHELL_READ_DEADLINE_COLD_MS` when this process
 * holds no fence for the site (nothing served yet, so cold, and no shell reads spent any of the window).
 */
export function renderReadDeadlineMs(siteId: string, request?: object, target: object = globalThis): number {
  const fences = (target as Record<symbol, Map<string, SiteVersionFence> | undefined>)[SITE_VERSION_FENCES_SLOT];
  return fences?.get(siteId)?.readDeadlineMs(request) ?? SHELL_READ_DEADLINE_COLD_MS;
}

const TIMED_OUT: unique symbol = Symbol('shell read timed out');

/** A signal that never aborts: a PLAIN read keeps today's (unbounded) behaviour. */
const NEVER_ABORTED: AbortSignal = new AbortController().signal;

export function createSiteVersionFence(deps: SiteVersionFenceDeps): SiteVersionFence {
  const clone = deps.clone ?? (<V>(value: V): V => structuredClone(value));
  let known: string | null = null;
  let noVersion = false;
  let newest: { u: string; value: unknown } | null = null;
  let probedAt = Number.NEGATIVE_INFINITY;
  let inFlight: Promise<ProbeOutcome> | null = null;
  /** Wall-clock instant of this instance's last live shell answer (T-268). */
  let lastLiveAt = Number.NEGATIVE_INFINITY;
  // Warm limits only while `L` exists AND a live answer came within the
  // quiet spell; after one, the first reads get the cold limits (T-268).
  const isWarm = (): boolean => newest !== null && deps.now() - lastLiveAt < QUIET_SPELL_MS;
  /** Each request's cold reads window: the cold budget it has left (plan delta after review pass 1 B2). */
  const windows = new WeakMap<object, () => number>();

  const moveKnown = (u: string): void => {
    if (known === null || isLater(u, known)) known = u;
  };
  const moveNewest = (u: string, value: unknown): void => {
    if (newest === null || isLater(u, newest.u)) newest = { u, value: clone(value) };
  };

  const runProbe = async (): Promise<ProbeOutcome> => {
    const controller = new AbortController();
    let timer: { cancel(): void } | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = deps.startTimeout(SITE_VERSION_TIMEOUT_MS, () => {
        resolve('timeout');
        controller.abort();
      });
    });
    try {
      // Raced, not trusted to the abort alone: a transport that ignores the
      // signal still cannot hold the render past the probe's wait.
      const answer = await Promise.race([deps.probe(controller.signal), timedOut]);
      if (answer === 'timeout') {
        deps.onProbeFailure?.('timeout');
        return 'slow';
      }
      const version = readSiteVersion(answer, deps.siteId);
      if (version) {
        moveKnown(version);
        noVersion = false;
        return 'fresh';
      }
      if (answersNoVersion(answer, deps.siteId)) {
        if (known === null) noVersion = true;
        return 'fresh';
      }
      deps.onProbeFailure?.('not_this_site_or_not_an_instant');
      return 'failed';
    } catch (err) {
      deps.onProbeFailure?.(err instanceof Error ? err.message : 'error');
      return 'failed';
    } finally {
      timer?.cancel();
    }
  };

  /** Start a probe if one is due, join one in flight, or skip (I5: one per interval per instance). */
  const probeStep = (): Promise<ProbeOutcome> => {
    if (!inFlight && deps.now() - probedAt >= SITE_VERSION_INTERVAL_MS) {
      probedAt = deps.now();
      inFlight = runProbe().finally(() => {
        inFlight = null;
      });
    }
    return inFlight ?? Promise.resolve('skipped');
  };

  /**
   * Learn from one live, public, runtime answer (design step 6). `refused`: F
   * was refused with a 4xx earlier in this resolution.
   */
  const learn = (step: ShellStep, value: unknown, refused: boolean): void => {
    // R3: with nothing known, a plain copy is of unknown age (the build's data
    // cache, an edge copy) and teaches nothing, unless F was refused (no #137).
    if (step === 'Pl' && known === null && !refused) return;
    const { u, nv } = shellVersion(value);
    if (nv) {
      if (known === null) noVersion = true;
      return;
    }
    if (u === null) return;
    // R2: an answer older than K moves L forward, never K.
    if (known !== null && isLater(known, u)) {
      moveNewest(u, value);
      return;
    }
    moveKnown(u);
    moveNewest(u, value);
  };

  return {
    markProbeDue(): void {
      probedAt = Number.NEGATIVE_INFINITY;
    },

    readDeadlineMs(request?: object): number {
      if (isWarm()) return SHELL_READ_DEADLINE_MS;
      const left = request ? windows.get(request) : undefined;
      return left ? Math.max(0, Math.min(SHELL_READ_DEADLINE_COLD_MS, left())) : SHELL_READ_DEADLINE_COLD_MS;
    },

    async resolve<T>(reader: ReaderClass, reads: ShellReads<T>, path: string, isLive: (value: T) => boolean, request?: object): Promise<ShellResolution<T>> {
      if (reader === 'plain' || !deps.siteId) {
        // The build, a preview, no site id: today's read; nothing learned (T21, T22).
        return { value: await reads.cached(path, NEVER_ABORTED), stale: false };
      }
      const clock = deps.startStopwatch();
      // Set when this request's window is recorded: the window's timer then stops the clock, not the finally below.
      let windowOwnsClock = false;
      try {
        const probe = reader === 'full' ? await probeStep() : 'skipped';
        const planKnown = known;
        const planNoVersion = noVersion;
        const warm = isWarm();
        const budget = warm ? SHELL_READS_BUDGET_MS : SHELL_READS_BUDGET_COLD_MS;
        const deadline = warm ? SHELL_READ_DEADLINE_MS : SHELL_READ_DEADLINE_COLD_MS;
        const readsFrom = clock.awakeMs();
        if (request && !windows.has(request)) {
          // The request's one cold reads window starts with its shell reads (plan S16, the delta after review pass 1
          // B2): a cold render read gets what is left of it. The clock keeps running past this resolution, and an
          // awake timer at the window's end stops it, so it never runs longer than the window.
          let spent = false;
          deps.startTimeout(SHELL_READS_BUDGET_COLD_MS, () => {
            spent = true;
            clock.stop();
          });
          windows.set(request, () => (spent ? 0 : SHELL_READS_BUDGET_COLD_MS - (clock.awakeMs() - readsFrom)));
          windowOwnsClock = true;
        }

        /** One read, aborted at min(deadline, budget left); with nothing left it is cache-only. */
        const bounded = async <R>(run: (signal: AbortSignal) => Promise<R>): Promise<R | typeof TIMED_OUT> => {
          const ms = Math.max(0, Math.min(deadline, budget - (clock.awakeMs() - readsFrom)));
          const controller = new AbortController();
          if (ms === 0) controller.abort();
          let timer: { cancel(): void } | undefined;
          const expired = new Promise<typeof TIMED_OUT>((resolve) => {
            timer = deps.startTimeout(ms, () => {
              resolve(TIMED_OUT);
              controller.abort();
            });
          });
          try {
            return await Promise.race([run(controller.signal), expired]);
          } finally {
            timer?.cancel();
          }
        };

        // 1. Plan.
        const target: ShellStep = planKnown !== null ? 'V' : planNoVersion || reader === 'known' ? 'Pl' : 'F';
        const chain: ShellStep[] =
          target === 'V' ? (reader === 'full' ? ['V', 'F', 'Pl'] : ['V', 'Pl']) : target === 'F' ? ['F', 'Pl'] : ['Pl'];

        // 2 and 3. The chain, inside the budget.
        // `refused`: V or F was refused with a 4xx in this resolution (R1).
        let refused = false;
        // D-77: Pl was read upstream because a `v` was refused (FULL only).
        let plainUpstream = false;
        let nonLive: T | undefined;
        const lives: Array<{ step: ShellStep; value: T; u: string | null }> = [];
        for (const step of chain) {
          // F is skipped once L already holds K (it could only return what L has).
          if (step === 'F' && known !== null && newest !== null && !isLater(known, newest.u)) continue;
          let value: T | undefined;
          if (step === 'F') {
            const out = await bounded((signal) => reads.fresh(signal));
            if (out !== TIMED_OUT) {
              value = out.value;
              if (out.refused) refused = true;
            }
          } else if (step === 'V') {
            const out = await bounded((signal) => reads.cached(versionedPath(path, planKnown), signal, () => { refused = true; }));
            if (out !== TIMED_OUT) value = out;
          } else {
            // D-77 (G2's fallback): a Client that refused `v` is answered by the
            // plain read, whether or not the probe learned K above L, so a FULL
            // reader reads it upstream, never a data-cache copy older than the
            // save. A KNOWN reader makes no uncached call (design section 6).
            plainUpstream = refused && reader === 'full';
            const out = await bounded((signal) => (plainUpstream ? reads.plain(signal) : reads.cached(path, signal)));
            if (out !== TIMED_OUT) value = out;
          }
          if (value === undefined) continue;
          if (!isLive(value)) {
            if (nonLive === undefined || (nonLive === null && value !== null)) nonLive = value;
            continue;
          }
          const before = known;
          const { u } = shellVersion(value);
          learn(step, value, refused);
          lives.push({ step, value, u });
          lastLiveAt = deps.now();
          if (before === null || (u !== null && !isLater(before, u))) break;
        }

        // 4. Choose the newest of the live answers and L; a tie goes to the live answer.
        let best: { step: ShellStep; value: T; u: string | null } | undefined;
        for (const live of lives) {
          if (!best || (live.u !== null && (best.u === null || isLater(live.u, best.u)))) best = live;
        }
        const fromNewest = newest !== null && (best === undefined || best.u === null || isLater(newest.u, best.u));
        let value: T;
        let answeredBy: DegradedShellLine['answeredBy'];
        let servedU: string | null | undefined;
        if (fromNewest && newest !== null) {
          value = clone(newest.value) as T; // L holds an earlier live answer of this same shell read
          answeredBy = 'L';
          servedU = newest.u;
        } else if (best) {
          value = best.value;
          answeredBy = best.step;
          servedU = best.u;
        } else {
          value = nonLive !== undefined && nonLive !== null ? nonLive : await reads.floor();
          answeredBy = 'floor';
          servedU = undefined;
        }

        // 5. Stale: older than K, the floor, or a FULL plain read of unknown age (T3b, R1).
        // D-77: never the upstream plain read after a refusal. It is the only
        // answer a Client without #137 gives (T3a's rule, R1), so a page it
        // lacks is the route's ordinary 404, not a 500 for a refused `v`.
        const servedPlainUpstream = answeredBy === 'Pl' && plainUpstream;
        // TPL-10 (release E walk, D-W2-37; a recorded design call against I7): L with no live answer
        // in this resolution is stale even when it holds K. Every read failed, so nothing says the
        // site still matches L, and a page L lacks must refuse (500), never answer a cacheable 404.
        // Only the shell is marked like the floor (index.tsx's `fromFloor`), never degraded: a
        // degraded mark would make every page rendered from it answer 500.
        const stale =
          answeredBy === 'floor' ||
          (answeredBy === 'L' && lives.length === 0) ||
          (!servedPlainUpstream && known !== null && servedU !== undefined && (servedU === null || isLater(known, servedU))) ||
          (reader === 'full' && answeredBy === 'Pl' && planKnown === null && !planNoVersion && !refused);

        // 7. One line when the answer is not the target (I8).
        if (answeredBy !== target) {
          deps.onDegraded?.({ reader, probe, target, answeredBy, stale, ms: Math.round(clock.awakeMs()) });
        }
        return { value, stale };
      } finally {
        if (!windowOwnsClock) clock.stop();
      }
    },
  };
}
