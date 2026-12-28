# CLAUDE.md — Vivreal Universal Site Template

## What This Is

The **universal** site template on `main` — a Next.js 16 site that renders ANY Vivreal customer site from Studio-authored page configs via `@hillbombcreations/site-renderer` (`composePage()` + page templates). Fully data-driven: all branding, theming, pages, content, and navigation come from the Vivreal CMS via VR_Client_API.

`Vivreal_Templates` has exactly two long-lived branches: `main` (development) and `stable` (the release channel of the two front-door builds, the marketing site and the help centre). Every customer site is served by ONE shared server, the origin function in `infra/vivreal-sites-origin.yaml`, in two slots (blue and green). Releases ship via the manual `promote-stable` workflow in four dispatches from `main`: `build-idle` (build, pack, publish into the idle slot), `release-frontdoors` (fast-forward `stable`, start the two front-door builds pinned to the commit), the classified full-fleet diff an owner reads, then `flip` (rollback: `flip-back`, no build). **Never push WIP to `main`** — work on feature branches; release only when it's ready for every live customer site.

---

## Commands

```bash
npm run dev          # Dev server (Turbopack)
npm run dev:linked   # Dev against local ../vivreal-site-renderer (copies build via dev-sync.js)
npm run build        # Production build (Turbopack)
npm run lint         # ESLint (includes the custom copy rule, see Key Patterns)
npm test             # `tsc --noEmit` FIRST, then the node test runner over THREE
                     # globs, not one:
                     #   src/**/*.test.ts, src/app/.well-known/**/*.test.ts, eslint-rules/*.test.mjs
                     # Hermetic and offline capable. Nothing in it touches the network.
                     # Every test process preloads scripts/aws-test-guard.mjs (`--import`):
                     # fake AWS credentials, and starting the AWS CLI throws. Keep the --import.
                     # It also loads scripts/network-test-guard.mjs (F160): any connection off
                     # this machine is refused (UNFAKED_NETWORK_CALL) and fails its file, even
                     # when the test swallows the error; 127.0.0.1, ::1, localhost go ahead.
npm run check:free-year             # NOT in `npm test`: reads the npm registry.
                                    # Runs weekly in CI. See "The free-year sentence".
node _lockcensus.cjs <before.json>   # Lockfile diff, by entry. Run it on any lockfile change.
node scripts/view-transition-motion.mjs  # NOT in npm test (starts the same headless Chromium).
                                     # D-112: measures globals.css's reduced-motion rule for the
                                     # layout's <ViewTransition>: no page cross-fade with reduced
                                     # motion, the fade kept for everyone else, and a no-rule
                                     # control. Its pure parts run in npm test. Run it on any
                                     # change to that rule or to the layout's <ViewTransition>.
```

### `npm test` runs `tsc --noEmit` first, and that is load-bearing

`node --experimental-strip-types` ERASES type annotations and runs the
JavaScript underneath. It never asks whether the annotations were true. So the
test runner alone cannot see a type error, and for a while this repo's only gate
could not either.

**Why that mattered more here than in most repos.** `next.config.ts` sets
neither `typescript.ignoreBuildErrors` nor `eslint.ignoreDuringBuilds`, so
`next build` DOES typecheck. Amplify is the CI for this repo, and on `stable`
that build is the **fleet** build. A type error could therefore reach `main`,
be promoted, and fail the build for **every live customer site at once**, with
the only gate the repo has reporting green the entire way.

Measured 2026-09-21, four legs, because two would not have been enough:

| Tree | `npm test` (tsc + runner) | runner alone |
|---|---|---|
| clean | rc 0, 1014 pass | rc 0, 1014 pass |
| `const x: number = 'a string'` in `src/lib/domains/publicSearch.ts` | **rc 2**, `TS2322` naming file and line | **rc 0, 1014 pass** |

The clean row is the control that the gate is not simply always failing, and
that chaining `tsc &&` did not short-circuit the suite. The bottom-right cell is
the original finding, and it is what makes the bottom-left cell mean "the
typecheck caught it" rather than "something caught it". That module is imported
by most of the domains suite, so it is not a file the runner skipped.

There were **zero** pre-existing type errors when this was wired in, so nothing
was suppressed and no bar was lowered.

**Do not "fix" a red `npm test` by dropping the `tsc --noEmit &&`.** A type
error it reports is one the fleet build would reject. `npm test` and
`npm run lint` together are the local gate.

---

## Tech Stack

| Area | Choice |
|---|---|
| Framework | Next.js 16 (App Router). **Do not add `experimental.viewTransition`**. It was removed in the 16.3.0 bump because the flag GRADUATED, and 16.3.0 rejects the key as unrecognized. `next build` typechecks `next.config.ts`, so re-adding it is a hard build failure, not a warning. The `<ViewTransition>` wrappers in `layout.tsx` are unaffected; they import from `react` |
| Rendering engine | `@hillbombcreations/site-renderer` (composePage, page templates); version in package.json |
| Language | TypeScript 5 (strict) |
| Styling | Tailwind CSS 4 |
| Icons | Lucide React |
| UI Components | Radix UI primitives |
| Animations | Framer Motion |
| Monitoring | `@sentry/nextjs` (sourcemap upload disabled for templates). After `next build` exits, `npm run build` deletes every `.map` under `.next` outside `.next/cache` (`scripts/build-source-maps.mjs`): about 92 MB Amplify counted against its output cap. The standalone server Amplify runs carried none of the chunk maps even before this (W-TPL-SIZE, 2026-11) |
| Data | Server-side fetch via `clientFetch`/`clientFetchCached` (all API calls are server-only) |
| State | React Context (SiteDataContext) — site branding/config only |

---

## Project Structure

```
src/
├── app/
│   ├── page.tsx                    # Home — composePage(homePageConfig), welcome fallback
│   ├── layout.tsx                  # Root layout — siteData, SSR theme vars, fonts, analytics, FABs, EmailPopup
│   ├── [slug]/page.tsx             # Universal page route — Studio pageConfigs via composePage()
│   │                               #   (COMPOSE_FORMATS set gates which formats use the unified pipeline)
│   ├── [slug]/[itemId]/page.tsx    # Detail route — collection items (shows/team/products/collection-list)
│   │                               #   + depth-2 nested pages (pageConfig.slug = "features/ai-sites")
│   ├── og/[slug]/route.tsx         # Dynamic OG image — proxies labels.ogImage or generates a branded card
│   ├── api/                        # Proxy routes: review, subscribe, shows, contact, checkout,
│   │                               #   validate-coupon, delivery-quote, preview/enable,
│   │                               #   revalidate (webhook cache invalidation)
│   ├── feeds/schedule.ics/route.ts # Public iCal feed for the schedule page's Subscribe button
│   ├── mcp/route.ts, .well-known/  # Site MCP + mcp.json + llms.txt
│   ├── robots.txt/route.ts, sitemap.xml/route.ts  # robots.txt: 5 min at the edge (robotsText.ts)
│   └── icon.tsx, apple-icon.tsx    # Dynamic favicon from siteData
├── components/
│   ├── Navigation/, Footer/        # Chrome shells — thread Studio nav/footer config to the renderer
│   ├── PageTemplates/              # Format-specific composed pages (products, schedule, subscribe, …)
│   ├── HomeSections/               # Home composition sections + EmailPopup
│   ├── SiteAnalytics/, SiteBeacon/ # Two distinct analytics paths — see Key Patterns
│   ├── JsonLd/                     # Structured data (site, detail, and listing Events from the renderer's `eventRows`; strips signed-URL params)
│   └── Providers/                  # QueryClient, CSS var injection, renderer context (onSubscribe, cart)
├── lib/
│   ├── api/                        # client.ts, siteData/, composition/buildPageContext, per-domain fetchers
│   ├── og/siteOrigin.ts            # resolveSiteOrigin(siteData, {surface}): canonicalUrl → NEXT_PUBLIC_SITE_URL (fixed front doors only) → live_url → domainName
│   │                               #   ONE order for both surface values; `surface` selects STRICTNESS, not order — `durable`
│   │                               #   (JSON-LD/robots/sitemap/schedule feed) also refuses a *.amplifyapp.com host.
│   │                               #   resolveSiteOriginResult() additionally returns WHY a candidate was refused
│   ├── og/ogImage.ts               # server-only re-export of the resolver + buildOgImageUrl
│   ├── fonts/siteFont.ts           # Per-site font resolution from siteData.fontFamily
│   ├── pages/                      # pageConfig lookup helpers (getPageBySlug, getItemHref)
│   └── renderComposedPage.tsx      # composePage output → JSX, sent complete (no box)
├── types/, contexts/, hooks/
├── data/mockData.ts                # Fallback mock data (used only if API unavailable)
└── styles/globals.css              # Tailwind base + CSS variables (fonts load from a layout <link>, not @import)
```

---

## Data Flow

### VR_Client_API Integration

All data fetching goes through `src/lib/api/client.ts`:

1. **`clientFetch<T>(path)`** — fetches from VR_Client_API, unwraps `{ success, data, error }` envelope
2. **`clientFetchSafe<T>(path, fallback)`** — same but returns fallback on error
3. **`clientFetchCached<T>(path, fallback, ttl, …, tags)`** — Next.js Data Cache read. TTL from `SITE_CACHE_TTL_SECONDS` (default 60s, safe under VR_Client_API's 300s signed-URL TTL). Since release E a save bumps the site version, which every content read carries (`v=`) and every cache key holds, so an edit shows on the next request; the HMAC revalidate webhook is gone. Portal preview requests (`?vivreal_preview=<token>`, relayed by middleware) bypass the cache and quota tracking.

`isQuotaError()` detects 402 quota responses — the root layout renders `<QuotaExceeded />` instead of crashing.

**Render reads are not billed (next release 2026-11, F0).** A `clientFetchCached` read that goes upstream (a build,
an ISR regeneration, a revalidation) carries `x-vivreal-internal`, minted per upstream call in `clientFetchCached` (its
`unstable_cache` closure, and the fenced fresh shell read, RW-4) by
`lib/api/internalToken.ts` (`server-only`) from `INTERNAL_METER_KEY` and `INTERNAL_METER_GROUP_ID`, and VR_Client_API
counts it to `internalCalls` instead of the billable `totalCalls`. Minted nowhere else, and only for Client's render-read
rule (GET of `siteDetails`, `collectionObjects` or `integrationObjects`, no non-empty `search`;
`lib/api/internalTokenCore.ts`). A cached read mints whichever route triggers the fill (pages, and also the
sitemap, OG, icon and `/api/indexnow/urls` routes, which read the same cached site data); the uncached `clientFetch`
and `clientFetchSafe` never mint, so a route reading uncached (`/api/shows`) stays metered, and
`buildClientFetchHeaders` drops a caller's own `x-vivreal-internal`. The data-cache key is still the path alone. The
token format and its shared test vector are VR_Client_API's (`internalTokenCore.test.ts` copies it verbatim); change
neither here alone.

### Sentry: what never leaves (next release 2026-11, 3.PII)

All three inits (`instrumentation.ts` nodejs and edge, `instrumentation-client.ts`) set `sendDefaultPii: false` and run
`lib/sentry/scrubCredentials.ts` as `beforeSend`, `beforeSendTransaction` and `beforeBreadcrumb` (the two server inits
use `scrubServerEvent`, which also drops the request body and URL query below; the browser init `scrubCredentials`;
all three `scrubBreadcrumbCredentials`). `sendDefaultPii:
false` alone removes only the SDK's own IP; the hooks delete `request.cookies`, every header on the 33-name FLEET list
(`FLEET_SECRET_HEADERS`, the same array in every repo; never add the release check's `x-vr-check-control` to it), the
IP, and the same names as span keys in both spellings, cookies by prefix. Tracing is off (`tracesSampleRate: 0`).

**The request body never leaves (open-backlog release 2026-11).** The Node SDK reads every JSON and form body
(`req.on("data")`, which Next 16 uses) and puts it on every event of that request as `request.data`, whatever
`sendDefaultPii` says. On this site that was a form-encoded POST to a Node-rendered page (Next reads it as a possible
server action), on every capture the render makes; contact, booking and checkout run on the edge runtime, which
records no body. Two layers stop it: the Node init's `httpIntegration({ maxIncomingRequestBodySize: "none" })` means
the SDK never reads it, and the hooks delete `request.data` in all three runtimes. Never set the size back, and never
add `sendDefaultPii: true` or a hook that copies a body into `extra` or `contexts`.

**No URL query leaves either (same release, review P1).** A renderer form submitted before the page's script loads
sends a GET, so the visitor's name, email, phone and message ride the page URL. The hooks delete
`request.query_string` and cut at `?` or `#`: `request.url`, a `Referer` header, the transaction name, a breadcrumb's
`url`, `from` and `to`, and a span's URL keys. The path stays. The renderer's own fix (no form ever GETs) is backlog
F179. `lib/sentry/requestBody.sdk.test.ts` proves the body and the query through the real SDK on a real node server
(the contact route's own captures, a form POST to a page, a page URL with a query).

### API Response Format

VR_Client_API wraps all responses in an envelope:
```json
{ "success": true, "data": <payload>, "error": null }
```

Collection endpoints return paginated data inside `data`:
```json
{ "items": [...], "totalCount": 5 }
```

### Media URLs — CloudFront Signed Only

All media is served via CloudFront CDN (`media.vivreal.io`) with **signed URLs**. Unsigned URLs return 403.

VR_Client_API generates signed URLs for any media field listed in `objectValue.mediaFields` (or `siteDetails.values.mediaFields` for site data). The signed URL is returned in `currentFile.source`.

**Pattern**: `getSignedUrl(item.objectValue.poster)` — extracts `currentFile.source` from any media field (handles variant shapes too).

**Key rule**: Never build CDN URLs manually. Always use `currentFile.source` via `getSignedUrl()`.

---

## Environment Variables

```env
NEXT_PUBLIC_CLIENT_API         # VR_Client_API base URL (default https://client.vivreal.io)
API_KEY                        # API key for VR_Client_API authorization
SITE_ID                        # MongoDB site document ID; 'preview' in local/preview (disables SiteBeacon)
                               #   Also picks the script policy at build (src/lib/scriptPolicy.ts): Vivreal's
                               #   own two ids get the stronger SEC-W2 (SEC-1 F455); every other id keeps SW-A21 byte for byte.
VIVREAL_SCRIPT_POLICY          # Release C PRL-RA11, per app on its `stable` branch. Since release D (F707, SV-20): unset or
                               #   `enforce` (any case) = the script policy BLOCKS, in the one Content-Security-Policy beside
                               #   the frame rule, reports tagged csp-site / csp-own; `report-only` (any case) = it WATCHES
                               #   (Content-Security-Policy-Report-Only), only when set. Any other value FAILS THE BUILD. The
                               #   values are one list, SCRIPT_POLICY_VALUES (F766, SV-28), pinned beside the hq flip tool's
                               #   and EventHandler's copies. Flipped by a branch setting write plus a same-commit rebuild (the hq
                               #   flip tool), never a deployment. Every route also sends F608's set whatever this says:
                               #   `frame-ancestors 'self'` (enforced), `X-Content-Type-Options: nosniff`,
                               #   `Referrer-Policy: strict-origin-when-cross-origin` (src/lib/securityHeaders.ts).
NEXT_PUBLIC_SITE_URL           # A fixed front-door build's published origin (the help centre's https://vivreal.io),
                               #   read only in fixed mode (src/lib/hosting/fixedSite.ts). The shared server never reads it.
SITE_CACHE_TTL_SECONDS         # Data Cache TTL (default 60; 86400 only after raising signed-URL TTL)
VIVREAL_SITE_MODE              # Build setting: unset = the shared site server; `fixed` = a front-door build (marketing,
                               #   help) serving its one site from SITE_ID / API_KEY. Inlined at build; any other value fails it.
VIVREAL_FLEET_CREDENTIAL_SECRET_ID # Shared server: the NAME of the fleet credential secret (the origin stack's parameter).
VIVREAL_EDGE_SECRET_ID         # Shared server: the NAME of the edge secret the gate checks first.
NEXT_PUBLIC_ANALYTICS_ENDPOINT # SiteBeacon collector override (default https://collect.vivreal.io/e, src/lib/beaconEndpoint.ts)
                               #   On vivreal.io and help, its origin (and NEXT_PUBLIC_DOMAINS_API's) is written into the
                               #   policy's connect-src, so an override that is not an absolute https address fails their build.
NEXT_PUBLIC_SENTRY_DSN         # Sentry DSN
SHOWS_ID / TEAMMEMBERS_ID / PARTNERS_ID  # Legacy collection-ID fallbacks (block bindings win — see getPageCollectionId)
INTERNAL_METER_KEY             # Internal-meter key for THIS group (64 lowercase hex), server-only (next release 2026-11, F0)
INTERNAL_METER_GROUP_ID        # The group that key was derived for. Both written at BRANCH level by EventHandler.
                               #   Either absent or malformed: no token is minted and every read is metered as today.
                               #   Never NEXT_PUBLIC_: a browser bundle must never carry the key.
```

All env vars are injected by the EventHandler during Amplify deployment — they are NOT stored in this repo. A new name
reaches the running server only if the app's STORED buildSpec greps it into `.env.production` (the stored-buildSpec
trap; release E: this applies to the two front-door apps only): EventHandler's buildSpec adds the two `INTERNAL_METER_*` greps, and existing apps get them through
`updateSiteEnvVars` (the X-F0 one-shot), so a site mints only after that and its next build.

---

## Key Patterns

### All Branding is Data-Driven

- **Colors**: theme tokens are SSR'd as CSS vars on `<html>` (`themeVarStyle` in layout.tsx) so first paint + skeletons are palette-correct; the Providers client effect re-stamps the same values post-hydration. Since renderer 1.90.0 (owner find 3) both call ONE builder, the renderer's `themeTokenStyle`, which `src/lib/theme/themeVarStyle.ts` re-exports.
- **The renderer's `THEME_TOKEN_KEYS` is the only way a stored theme key reaches the page.** Providers used to stamp every string field of `siteData` as `--<key>` after load, so a stored key nobody had whitelisted still arrived late. It no longer does: a key not on that list never becomes a CSS variable, on the server or the client. **Adding a stored theme key means adding it to `THEME_TOKEN_KEYS` in vivreal-site-renderer first** (publish, then bump here), then running `src/lib/theme/themeParity.test.ts`. Today the list is `primary`, `secondary`, `hover`, `surface`, `surface-alt`, `text-primary`, `text-secondary`, `text-inverse`, `contact-button-radius`, `contact-button-case`, `contact-button-tracking`, `font-mono` (resolved: a kit's `font-mono`, else `typography.monoFamily`) and `border`, plus the derived `--accent-readable` and `--text-secondary`.
- **Known readers that now can never get a value from site settings** (measured 2026-10-27 over this repo's `src` and the installed renderer 1.90.0: each has a `var()` or Tailwind `(--k)` / `[--k]` reader, no definition in any stylesheet, and no fetched site stores the key, so each draws its own fallback, as on every site today): `--button-radius`, `--button-case`, `--button-tracking`, `--card-radius`, `--on-primary`, `--danger`, `--warning`, and the gradient family `--gradient-primary`, `--gradient-primary-start`, `--gradient-primary-end`, `--gradient-accent-start`, `--gradient-accent-end`. Before 1.90.0 a site storing one of these got it after load; to make any of them settable, whitelist it as above.
- **Fonts**: `siteData.fontFamily` → `resolveSiteFont()` — curated families map to the renderer's `siteFontsHref()` sheet, linked in `layout.tsx` via `siteFontStylesheets()` (a globals.css `@import` is dropped by the Turbopack build, so never put fonts there); only Geist loads via `next/font/google`; arbitrary families get a best-effort runtime `<link>`. Absent ⇒ no font wiring at all (Outfit default)
- **Favicon**: `siteData.favicon` sets metadata `icons` only when present
- **Style variant**: `siteData.styleVariant` → `data-style-variant` attribute on `<html>`
- **Logo / name / social / contact**: from siteData as before, via `getSignedUrl` for media

No hardcoded brand names, colors, or logos anywhere in the template.

### Pages are Studio-Authored

Pages come from portal page configs (`siteData.pageConfigs`), rendered by `[slug]/page.tsx` through the unified `composePage()` pipeline (formats listed in `COMPOSE_FORMATS`; unlisted formats keep legacy per-format JSX). Navigation auto-derives in the renderer's `deriveNav`/`deriveFooterPages`, threaded through `components/Navigation/Navbar.tsx` and `components/Footer/index.tsx` (`getNavigationData()` in `lib/api/navigation` predates that and has no callers left). Collection IDs resolve blocks-first via `getPageCollectionId()`: page-template block binding → legacy `page.collectionId` → `page.collections[0]` → env fallback.

**A page the owner turns off does not serve.** `src/lib/pages/pageEnabled.ts` owns the one reading of `pageConfig.enabled` (`=== false` exactly, absent means on, byte-identical to the renderer's nav rule so the two cannot disagree). Off that single predicate: `[slug]` answers `notFound()`, so do both arms of `[slug]/[itemId]` (the depth-2 nested page AND the detail items of an off parent), `generateStaticParams` stops prerendering it, and `buildSitemapEntries` leaves the page and its detail items out of `sitemap.xml`. Before that the flag was navigation-only, so "off" meant hidden from the menu while the page kept serving at its URL and kept being submitted to search engines. Two things it deliberately does NOT do: it does not change navigation (the navbar and footer still drop an off page in the renderer, unchanged), and it does not reach the HOME page (`/` renders from `homePageConfig`, and the sitemap root entry answers to `seo.noindex` alone).

Studio-authored chrome threads through the shells:
- **Navbar**: `navigation.headerStyle`, `navigation.headerWidth`, `navigation.secondaryCta`, `navigation.brand.logoHeight`, dark/light `siteData.chrome`
- **Footer**: `footer.socialStyle`, `footer.newsletterPlacement`, `footer.brand.logoFilter`, tagline from `footer.brand.description` (falls back to `businessInfo.description`)

### Server Components First

Pages are async Server Components that fetch data and pass it to Client Components:
- `page.tsx` → fetches data → passes to client components
- `Navbar.tsx` and `Footer` are also Server Components (they fetch nav data)
- **Every page has one main area.** Each page puts what sits between its header and footer inside `components/PageMain`, and nothing in it draws another `<main>`. The layout's `SkipLink` ("Skip to content") moves the focus there. A new page file needs its case in `src/pageLandmarks.test.ts`, which draws every page whole.
- **While the cookie notice is open, a control that takes the keyboard focus stops above it** (not yet: the pop-up's email box in a low window). `SiteConsent/noticeRoom.ts` writes the notice's height to `--cookie-notice-room`, and `globals.css` keeps that much free under a focused control and at the page's end. Something new fixed or sticky to the bottom does not scroll clear: add it to the rule there.
- **A control the Tab key lands on, or a press's own script goes to (a form's first wrong field, "Choose options"), is never left behind the header that stays on the screen** (not covered: a second bar stuck under it, such as a shop's categories). `lib/focusBelowHeader.ts`, held by `SkipLink`, brings it out below the header after those two and after nothing else. The engine's page keeps the pinned header's height free itself (`scroll-padding-top` in its `content-grid.css`, since 1.112.0), for a jump and for the focus: never add a `scroll-padding-top` or a `scroll-margin-top` for the header here, the two add up.
- **Pages are sent complete (F323, release C).** No page route holds a page-authored `<Suspense>` box or a `loading.tsx`, so a reader that runs no scripts (a search engine, a link preview) gets every page whole, and a guard anywhere in the render sets a real status. The only box left is the layout's progress bar (`RouteProgress`, the one `useSearchParams()` caller). The shop takes its query from the route (`liveProductsOverrides(query)`, seeded by `src/lib/composition/productQuerySeed.ts`), so it needs no box and a stored page that gains a shop still renders on the server. `src/lib/pageBoundaries.test.ts` and the no-script read (`scripts/no-script-read.mjs`, also the live probe) pin it.

### Metadata is Dynamic

`generateMetadata()` reads `getSiteData()` per page. Studio `seo.metaTitle` is the EXACT title (no `title.template` in the root layout — the author owns the full string); `seo.metaDescription` likewise. `og:image` always points at the stable `/og/<slug>` route (proxies the page's `labels.ogImage` or generates a branded card — never emits a short-lived signed URL). Origin resolution is ONE chain in `src/lib/og/siteOrigin.ts`: `siteData.canonicalUrl` → `NEXT_PUBLIC_SITE_URL` → `domainInformation.live_url` → `https://<domainName>`, via `resolveSiteOrigin(siteData, { surface })`. Every candidate goes through the same HTTPS-origin allowlist (no path, query, fragment, credentials, port or non-public host). The required `surface` discriminant selects STRICTNESS, never order: `'durable'` (JSON-LD `url`, robots.txt `Sitemap:`, sitemap `<loc>`, the webcal schedule feed — crawler-cached) additionally refuses a `*.amplifyapp.com` candidate, `'deployed'` (metadataBase/OG — per-request) accepts it. `canonicalUrl` is demo-gated inside the resolver. The resolver cannot import Sentry (that would make it unloadable by the plain-Node test runner and cost it the suite that pins the demo gates), so `resolveSiteOriginResult()` returns the refused candidates as DATA and `getSiteData()` captures them — a refusal is never silent.

**Page-level indexing.** `src/lib/seo/pageIndexing.ts` owns the one list of page FORMATS search engines must never be pointed at (today: `checkout-success` / `checkout-cancel`). It drives both the sitemap exclusion (`buildSitemapEntries`) and the page's `robots` metadata (`[slug]/page.tsx`), because absence from a sitemap does not deindex an already-crawled URL. Keyed on `pageConfig.format`, never the slug — the live checkout slugs are `checkoutsuccess`/`checkoutcancel`.

### Copy is Lint-Enforced

`eslint-rules/owner-visible-copy.mjs` is a custom rule, registered in
`eslint.config.mjs` at **`error`** across all of `src/**`, that enforces `brand/voice.md`
on anything a visitor or owner reads: no em or en dashes, no supplier names
(`AWS`, `Amplify`, `Route 53`, `Cognito`, `DynamoDB`, `CloudFront`), no jargon, no `px`
measurements. `npm run lint` is the gate; `eslint-rules/*.test.mjs` runs under `npm test`.

Two things about it are load-bearing:

- **It reads `JSXText`, not just string literals.** Most copy on a page is the text
  between two tags, and a sweep that greps only quoted strings misses it. Thirteen live
  violations hid that way in the portal.
- **It reads `Literal` and `JSXText` AND NOTHING ELSE**, so a **template literal is
  invisible to it.** Composing a sentence with backticks and `${}` takes that sentence out
  of the dash, jargon, supplier and `px` checks in one edit, silently, with a green lint.
  That is why `FREE_YEAR_OFFER` in `src/lib/domains/publicSearch.ts` is a plain quoted
  string even though its `$25` is checked against a package value: the tests keep it in
  step with the number, and the literal is what keeps it linted. If you ever need a
  composed string that a visitor reads, teach the rule `TemplateLiteral` first, with the
  must-fail control.
- **A bare glyph is exempt** as the "no value here" placeholder (`value ?? '—'`, a lone
  `—` in a cell). The exemption is narrow on purpose, and it has now been the cause of
  two escapes: a glyph in a `{"—"}` container, and a dash written as plain JSX text with
  words beside it. Both are fixed and pinned. If you widen the exemption, add the
  must-fail control with it.

### The free-year sentence is pinned to a package this repo does not install

`src/lib/domains/publicSearch.ts` carries `FREE_YEAR_OFFER`, the one sentence vivreal.io
tells a stranger about the free first year. Its `$25` is `DOMAIN_BUNDLE.maxCatalogPriceCents`
from `@hillbombcreations/tier-quotas`, hand-copied because a second private GitHub Packages
dependency in this app's `npm ci` is a known way to brick every customer site's build.

Two checks, and neither can pass by doing nothing:

- `publicSearch.test.ts` ties every clause of the sentence to a field in `FREE_YEAR_SOURCE`,
  the recorded package reading. Hermetic. Editing the sentence or the record alone is red.
- `checks/freeYearPackage.test.ts` fetches the real package into an OS temp directory and
  asserts it still says the same thing. **That one needs the registry**, unavoidably: this
  repo does not depend on the package, so nothing local ever changes when the package moves
  and the registry is the only thing that knows. It asserts `package.json` and
  `package-lock.json` are byte identical after it runs.

  **It is deliberately NOT in `npm test`**, and lives outside `src/` so the glob cannot pick
  it up. It briefly was, and that was the wrong trade: taxing every developer on every run,
  forever, to catch a copy literal drifting, and handing the suite a way to go red when the
  wifi drops. A suite that fails for reasons unrelated to the code teaches people to distrust
  it, and a distrusted suite is the same problem as an unrun one.

  It runs **weekly** from `.github/workflows/free-year-package-check.yml`
  (`npm run check:free-year` to run it by hand). It **fails rather than skips** when the
  registry is unreachable, and that matters more in a cron than it did in `npm test`: nobody
  watches a scheduled job, so a skip is invisible, and an invisible skip is how a gate dies
  while still appearing to exist. If it goes red on AUTH rather than drift, add a
  `PACKAGES_READ_TOKEN` secret. Never disable the schedule, never make it skip.

If either goes red, read the package and move the sentence, `FREE_YEAR_SOURCE` and the
portal's copy together. Never just the number.

**`Stripe` and `Square` are deliberately NOT in the supplier list**, because an owner
connects those themselves. That rationale is about the OWNER, and it does not extend to
the SHOPPER: shopper-facing copy must never name the payment company at all, because the
group's active provider is resolved server-side and is not always the same one. The rule
cannot tell those two audiences apart, so that case is on you (see `H36`).

### Analytics — Two Distinct Components

- **`SiteAnalytics`** (server, in `<head>`): emits the customer's OWN third-party tag from `siteData.analytics` `{ provider: 'google_analytics', trackingId }`; a stored `plausible` or `fathom` loads nothing since release D (F532), and the script policy no longer lists their hosts. Provider IDs are validated fail-closed (GA4 id is interpolated into an inline script). Absent config ⇒ renders nothing
- **A customer site that connected a Google tag asks first** (owner ideas 2026-10-29, `lib/adsTag.ts`). `analytics.consentMode: true` with a valid GA id, or any valid `adsTagId` (`^AW-[0-9]{6,12}$`), turns `<SiteConsent>` on for that site in the renderer's `CONSENT_COPY` words, and then NOTHING Google loads before Accept: the head GA tag is dropped and the controller injects GA and the Ads config on Accept. Vivreal's own pieces (Clarity, `vr_attr`, `vr_vid`, `cookie_consent_*`) never run there (`ConsentOptions.ownSite`). Ads conversions fire from `recordSiteGoal` only after Accept, only for ticked results, never under GPC. Every other customer site is unchanged
- **One consent record across Vivreal's own hosts** (release E, DS-CONSENT, CONSENT-TPL). On Vivreal's own sites the choice is the wide cookie `vr_cc` = `v2.<a|r|u>.<t>` (`lib/consentRecord.ts`, byte equal in logic to the portal's, with the shared cases file `tests/fixtures/consent-record-cases.json` pinned by sha256 in both repos); the latest press on any Vivreal host wins. Each origin keeps `cookie_consent_v2` beside a stamp `cookie_consent_v2_at` = `<s>.<t>` and the rollback sentinel `cookie_consent_v1` = `v2-sentinel`, and every own-site read goes through `reconcileConsent` (`readStoredConsentChoice`, `readEffectiveConsent`, the mount and the VISIBLE re-read), so a reader that runs before `<SiteConsent>`'s mount gets the state the mount persists. A withdrawal writes `v2.u.<t>` (the record is never removed); unreadable storage writes or deletes no cookie on a mount. The lead routes and the own-site GA init's blocked-storage fallback read `vr_cc` at `v2.a.<t>` (`buildGaInitScript`'s `ownSite: true`; a customer site's init, through `adsTag.ts`, reads only `vr_consent=accepted`, the line it read before release E (on a `*.vivreal.io` host that includes Vivreal's wide mirror until the mirror retires), never `vr_cc`); the wide `vr_consent` mirror is still written from the effective state for one release. A customer site never reads, writes or deletes `vr_cc` (`readLocalConsentChoice`). Kept mutations: `node scripts/consent-mutations.mjs`. `CONSENT_TRUST_FLOOR` stays `0` until a roll forward after a rollback sets it in both repos (rollback order: the portal first, then Templates)
- **`SiteBeacon`** (client): Vivreal's first-party cookieless page-view beacon → `collect.vivreal.io/e` via `sendBeacon` (keepalive-fetch fallback). Fires only when `SITE_ID` is set and ≠ `'preview'`; every failure is swallowed — analytics must never break the site

### Config-Driven Extras

- `siteData.floatingCta` → site-wide get-in-touch FAB; `siteInfo.templateType === 'restaurant'` → Reserve-a-Table FAB
- Social links reach the renderer through ONE mapper, `toRendererSocialLinks` (`lib/api/composition/rendererSiteData.ts`), used by the composed page, the Footer and the Navbar band rail. It carries the owner's optional `label` (Schemas 1.67.0, next release 2026-11 N6) that names an Other link; a second inline mapper would drop it again
- `siteData.emailPopup` → EmailPopup (mounted in layout; absent config ⇒ legacy home-only behavior)
- Inline hero/footer email capture uses the SAME subscribe path as the popup — Providers inject `onSubscribe` into the renderer context

---

## Booking, the cart and preview (owner ideas 2026-10-29)

- **Beacon** (`lib/siteEvents.ts`): a landing with `gclid`, `gbraid` or `wbraid` sends `a:1`, never the id; campaign tags ride as `u`; the path is always cut at `?`. Link taps (`k:'lt'`) and results (`k:'gl'`, `recordSiteGoal`) go through the page view's own gate. A contact form message is counted since renderer 1.94.0 (next release 2026-11, N2): the renderer calls `onGoal('message')` on an accepted send (never in preview), and Providers passes `recordGoal`.
- **`/book`** is a fixed, always-dynamic route. Booking is on only when Client serves a top-level `booking` subset (`lib/api/siteData/booking.ts`; `getSiteData` copies top-level fields by name, so a new one needs a reader there). Booking off: the owner's own `book` page renders through `[slug]`, else 404. `/booking/manage?t=` is the cancel link; the token is taken off the address and only ever POSTed.
- **`/book` greys closed days and names services from Client** (next release 2026-11, N3). The subset may carry `timeZone`, `closedWeekdays` (0 = Sunday, as `getUTCDay` and Client's `slotMath.js` number it; absent when the shop has no hours) and `services[].name` for a public item. `readBooking` keeps each field by field and drops a weekday that is not 0 to 6, `bookingDays` marks those days `closed`, both forms use `booking.timeZone ?? siteData.timezone`, and only a service Client did not name is looked up on the pages. Opening times themselves never reach the site.
- **`/api/booking/*`** forward to Client through `lib/booking/bookingProxy.ts`: 4 KB cap, field allowlist, honeypot never forwarded, the visitor's address forwarded (Client rate-limits per visitor), only the stable `errorCode` back to the browser.
- **Reserved page names**: every top-level entry in `src/app` must be in the renderer's `RESERVED_PAGE_SLUGS`; `lib/booking/bookPage.test.ts` fails otherwise. Adding a top-level route means a renderer change first.
- **A build copy is dated at its build (F698, release D).** `npm run build` takes the instant just before `next build` and, after it, writes `routeCacheLastModified` into the `.meta` of every route the build's `prerender-manifest.json` lists at a number, in `.next/server/app` and the standalone copy where Next wrote it, `.next/standalone/<relativeAppDir>/.next/server/app` from the build's `.next/required-server-files.json` (D-78: a lockfile above the app nests it; a standalone folder with no copy there refuses, `standalone-copy-missing`) (`scripts/build-seed-dates.mjs`, plan first, write after). Next dates a build copy by that field before its file time, and Amplify gives each new instance a copy whose file times are its own start, so before this a new instance answered the build's old copy of a changed page as fresh for up to 300 s. The build logs `build seeds: dated <n> of <m> stored pages at <ISO> (<k> copies)`. The switch `VIVREAL_SEED_DATING` (build environment only): unset, empty or `on` dates, `off` skips and logs `build seeds: OFF by VIVREAL_SEED_DATING` (the per-app rollback, a branch setting plus a same-commit rebuild), anything else fails the build. A refusal (`build seeds: REFUSED <check> <route>`) fails the build. `scripts/build-seed-dates.test.mjs` pins Next's own reader (16.4.5) on a real seed. Release E retired its red proof (`new-instance-repro.mjs`) and the per-app build check with the per-app builds.
- **Inner and item pages are ISR like the home page (release E).** No page is built ahead (`generateStaticParams` lists none): each renders on its first request under `/sr/<site>/<version>` and is then cached, so a page added in Studio renders at once. `[slug]` and `[slug]/[itemId]` read `searchParams` only when `pageReadsQuery(page)` and `mayReadQuery()` both allow it (`src/lib/queryReadGate.test.ts`).
- **A prerendered page never reads the query at runtime** (`lib/queryReadGate.ts`, review B2). The query is read only in a dynamic request render or in the build's own prerender. A page cached at build that the owner later gives a storefront, search or schedule renders it UNFILTERED until the next build, never a 500. In that window it offers no control the server will not apply (F648, release D): `shopControlsHeld(pageReadsQuery(page), mayReadQuery())` is passed as `holdShopControls` to `liveProductsOverrides` (its second argument is required) and to `renderComposedPage`, so the shared shop draws no search, sort or filters and a search page no field or chips; outside the window nothing is passed and the markup is unchanged. The gate reads Next 16.4.1 internals; `queryReadGate.test.ts` fails when a Next bump moves them.
- **No reserved name is ever in `[slug]`'s build list** (review B1): a fixed route and the build list claiming the same path made `/book` answer 500.
- **Preview** (`lib/previewGuard.ts`): enable lands on a `vr_pv` nonce, draft-mode links keep it, and an inline backstop reloads a non-draft page once when the `vr_pv_on` marker is set. `/api/preview/disable` ends it. On the shared server, a redirect the middleware builds for a site (the preview 307, an authored 301, a legacy 308) is built on `siteRedirectOrigin` (`lib/hosting/gate.ts`): `https://<host>` from the gate's own resolution, never `request.nextUrl.origin`, which Next normalises to the server's listen address and leaves absolute (TPL-PREVIEW-HOST, `src/previewRedirectHost.test.ts`; on `stable` 532806a it sent every moved site's preview link, the daily tile capture's among them, to `https://localhost:8080`, FIND-TILE-REFUSED, kept mutation `site-redirect-on-server-origin`).
- **Cart settings** (`lib/cart/cartSettings.ts`): `siteDetails.values.cart`, read defensively. OPT-IN (owner, 2026-10-29): with no saved `values.cart` the cart is exactly today's, even with Local delivery on: no Ship, Pickup or Delivery choice, and Buy now goes straight to checkout. Once saved, a shop that ships offers "Ship it to me" first and by default (`{kind:'ship'}`). The cart asks; Client decides at checkout. The checkout body never carries a fee.

## Base path sites (release B, F270: help at `https://vivreal.io/help`)

One site can be served under one path segment of another site's host. Today
that is only the help centre, built by its own Amplify app (`vivreal-help-path`)
from this same `stable` branch. vivreal-hq
`docs/projects/next-release-B/design-help-path.md` is the design.

- **The one setting.** `SITE_BASE_PATH` (Amplify env, that app only). Unset on
  every other site: no `basePath` key, empty value, builds unchanged.
  `src/lib/siteBasePath.ts` validates it (one lowercase segment, not `/app`,
  `/api`, `/_next`, `/docs`, `/mcp`) and a wrong value FAILS the build.
  `next.config.ts` sets Next's `basePath` and inlines
  `env.VIVREAL_SITE_BASE_PATH`, which Next writes into every bundle at build,
  so the stored buildSpec never matters for it. Read it as `SITE_BASE_PATH`
  from `src/lib/sitePath.ts`, never from `process.env` at run time.
- **The host's side (release D SEO fold, B1).** `SITE_PATH_SITES` (Amplify env,
  the vivreal app only: `/help`) names the sites served under a path of this
  host, a comma list in the same grammar, checked in `next.config.ts` beside
  `SITE_BASE_PATH` (a wrong value FAILS the build) and inlined as
  `VIVREAL_SITE_PATH_SITES`. `robots.txt` (`src/lib/seo/robotsPolicy.ts`, the
  inlined value only) then lists one more `Sitemap:` line per entry on a live
  site, at the host's origin (`<origin><entry>/sitemap.xml`, never under this
  site's own base path); a demo lists none. Each entry once, and never this
  site's own `SITE_BASE_PATH`: either fails the build. Unset on every other
  site: robots.txt unchanged.
- **What Next prefixes itself:** `Link`, `router.push`/`replace`,
  `redirect()`/`permanentRedirect()`, `headers()`, `rewrites()` sources and
  destinations, `/_next` assets. Do not wrap these
  (`withSitePath` is not idempotent: `/help/x` becomes `/help/help/x`).
- **Icons are the exception (F582, release D).** Next 16.4.5's Turbopack build
  writes the file-convention icon links (`/icon`, `/apple-icon`) WITHOUT the
  base path. On a base path build `buildRootMetadata` emits an explicit
  `icons` entry, `sitePath('/icon')` and `sitePath('/apple-icon')` with the
  routes' type and sizes (`basePathIcons`, `src/lib/seo/rootMetadata.ts`),
  which replaces both convention links; every other site keeps no `icons` key.
- **What `sitePath(url)` must wrap:** every `fetch` to this app's own routes,
  every hand-built `Location`, middleware's redirects (`new URL(sitePath(t),
  request.url)`), the beacon's page path. `usePathname()` and middleware's
  `nextUrl.pathname` are WITHOUT the base; `window.location.pathname` is WITH it.
- **Absolute addresses** (canonical, sitemap, this site's own robots `Sitemap:`,
  JSON-LD `url`, OG, feed, IndexNow key location) use `resolveSitePublicBase`
  (origin plus base); the other sites' `Sitemap:` lines use the host's origin. The ORIGIN stays for the `#organization` id, the IndexNow host and
  checkout. Breadcrumbs keep the origin and put the base on each crumb path,
  because the renderer resolves crumbs against the origin.
- **The renderer** gets the base three ways: `NextSiteRendererProvider
  basePath`, composePage `options.basePath` (only when set), and
  `ContactButtons basePath` (it reads no context).
- **Cart off.** `siteMountsCart` never mounts the cart under a base path:
  checkout return addresses are origin only.
- **The guards:** `src/lib/sitePathCoverage.test.ts` scans `src` for a bare
  root-relative `fetch(` or `Location:` (positive control planted in the same
  run, counts pinned); `src/basePathWiring.test.ts`,
  `src/lib/basePathClient.test.ts` and
  `src/lib/seo/originConsistency.basePath.test.ts` run the real modules as the
  help build.

## Adding New Pages

Pages are Studio-authored, not hardcoded: create the page config in the portal and `[slug]/page.tsx` renders it — nav, metadata, and OG image come for free. Only touch code for a genuinely new page **format**: add it to the renderer's `composePage()` and to `COMPOSE_FORMATS` in `src/app/[slug]/page.tsx` (and to the plain delegation chain beside `standard` when it composes like one, as `links` does). If the format can use the address query, `pageReadsQuery` must say so, or its pages will be cached unfiltered.

---

## Updating `@hillbombcreations/site-renderer`

The renderer is published to GitHub Packages (`.npmrc` scopes `@hillbombcreations` to `npm.pkg.github.com`; auth via `NODE_AUTH_TOKEN`). To pick up a release:

```bash
# 1. Bump the version in package.json, then
npm install

# 2. Verify package-lock.json regenerated cleanly — Amplify runs `npm ci`,
#    and a stale/partial lockfile is the most common CI failure. If npm ci
#    reports integrity errors, delete node_modules + package-lock.json and
#    reinstall from a clean tree.
```

npm 10/11 prune the `@emnapi/*` transitive entries from package-lock.json, which has repeatedly broken the `stable` fleet build — test any lockfile change with a clean install (delete node_modules, then `npm ci`) before merging.

**`_lockcensus.cjs` at the repo root is what makes that visible**, and nothing above used
to name it. Copy the lockfile before the bump, then compare entry by entry:

```bash
cp package-lock.json /tmp/lock-before.json
npm install                       # or whatever moved it
node _lockcensus.cjs /tmp/lock-before.json
```

It groups by `@emnapi/`, `@img/sharp`, `linux (any)` and optional deps, prints the
renderer version either side, and **exits 1 if any Linux-critical group shrank**. Measured
2026-09-21: `main` is 720 entries, four `@emnapi/`, and `npm ci` leaves the lockfile byte
identical. Feeding the census a lockfile with the two `@emnapi/*` entries removed (the
720 to 718 shape) makes it exit 1 and name both, so its silence is a real silence.

For local development against a renderer working copy, use `npm run dev:linked` — it copies the `../vivreal-site-renderer` build in via `dev-sync.js` (no symlinks, so Turbopack resolution stays intact). `transpilePackages` in next.config already includes the renderer.

### 1.76.0 to 1.77.0 is NOT a lockfile chore, whatever the commit says

`f3d4a79` on `feat/social-stage-1` is titled `chore(deps): adopt site-renderer
1.77.0, surgically patched lockfile`, and three of the changes it pulls in are
**fleet-visible and have nothing to do with social**. A pushed commit message
cannot be amended, so the correction lives here, where the next person looking
at a fleet-wide appearance change will actually look.

Read from the renderer repo at `/c/repos/vivreal-site-renderer`, commit range
`c9ea6cb..782d4f1` (`chore(release): 1.76.0` to `chore(release): 1.77.0`),
2026-10-01:

| change | commit | who sees it |
|---|---|---|
| `dropHiddenIntegrationSections` is new. An integration-bound section that resolves to **zero items** now renders no `<section>` and no `<h2>` at all, where it previously emitted an empty one with a heading reading, literally, `instagram`. | `11cd308` | **every live site** with an integration-bound section that can empty |
| `PageTemplates/ShowsPage.tsx` dropped the `/logo.png` fallback for a missing poster; it now paints `MediaPlaceholder`. | `83bbe14` | **every show with no poster**, on every site |
| `PageTemplates/TeamPage.tsx` dropped the same fallback for a missing photo; it now paints `PersonAvatar` (the member's initials). | `83bbe14` | **every team member with no photo**, on every site |

The `/logo.png` change is a fix rather than a regression (`/logo.png` 404s on
every site, so the fallback was painting a broken image), and the same commit
touches four further call sites the message names. The point is not that any
of it is wrong. The point is that a promote of this branch changes how pages
look on sites that have no social band at all, and the commit message says it
changes a lockfile.

Two further things that commit's own message records and that are worth
keeping in view: 1.77.0 was bumped and **held unpublished** at `782d4f1`, and
the lockfile was patched as TEXT at both version sites with the 39
platform-constrained entries censused by name either side. Do not re-derive
either by running `npm install` here.

**That open item is now SETTLED, and the caution it carried is withdrawn.**
It read: this repo's `node_modules` carries `registry/socialEligibility.js`,
whose source landed in renderer commit `9a6c095`, AFTER the 1.77.0 release
commit, so either 1.77.0 was published with those commits included or this
`node_modules` is a dev overlay ahead of the locked tarball. Measured against
the published tarballs, 2026-10-01, it is the FIRST. `npm pack
@hillbombcreations/site-renderer@1.77.0` DOES contain
`dist/registry/socialEligibility.js`, and `diff -rq` of that tarball's `dist`
against this repo's installed `dist` is byte identical, so this `node_modules`
was never an overlay. 1.78.0 publishes the module too.

**`isSocialEligible` / `socialEligibleDispatchIds` are therefore safe to
import**, and an import would survive the fleet `npm ci`. Nothing here imports
them today and nothing needs to: the picker that offers the set is the
portal's.

### 1.77.0 to 1.78.0 IS a lockfile chore, and that is measured, not assumed

The section above exists because a bump titled "lockfile" moved what live
pages look like. This one is the opposite case, recorded so nobody has to
re-derive it. Diffing `dist/` between the two published tarballs, 2026-10-01,
exactly three files move:

| file | change |
|---|---|
| `dist/registry/registry.js` | five layouts gain `'title'` in `requiredItemFields` |
| `dist/registry/socialEligibility.js` | COMMENT only, an unpinned measured count corrected and pinned |
| `dist/registry/socialEligibility.d.ts.map` | follows that comment |

**Zero `.d.ts` files differ** and no component implementation moves, so this
bump cannot change how a single existing page renders on any live site. It is
also why running `tsc --noEmit` against a `node_modules` still holding 1.77.0
is type-equivalent to running it against 1.78.0.

What it DOES move is which layouts may display an owner's social posts.
Running the published `isSocialEligible` over the published
`COMPONENT_REGISTRY`, out of each tarball rather than from renderer source:

- **1.77.0, TEN:** `arch-tiles`, `captioned-media`, `collage-strip`,
  `media-mosaic`, `photo-band-pager`, `photo-cluster`, `postcard-strip`,
  `slideshow`, `social-panel`, `spotlight-panel`
- **1.78.0, FIVE:** `media-mosaic`, `photo-cluster`, `slideshow`,
  `social-panel`, `spotlight-panel`

The five that leave are exactly the five that print the title as VISIBLE text.
`SOCIAL_POST_ITEM_FIELDS` is `['date', 'href', 'imageUrl']` with `title`
deliberately absent, so declaring `title` is how a layout says it would print a
caption as a heading. That closes the gap
`src/lib/api/collections/socialPost.ts` had recorded as open, and that module's
header moved with the bump.

**No test in this repo pinned the old set or a count of ten**, checked by
`git grep` with a positive control proving the same query returns hits. The ten
lived only in that prose, because nothing here imports the predicate. A
consumer that DOES import it (the portal picker) is where the red tests are.

### The renderer version is a CROSS-REPO contract with the portal

**A renderer bump here is not finished until `Vivreal_Portal_Mobile` resolves the same
version.** This repo renders every live customer site. The portal renders the Studio
preview. When the two resolve different builds, the preview stops being a preview: an
owner is shown one rendering and their visitors get another, and nothing in either
repo's own test suite notices, because each one is internally consistent.

A caret range does not protect you. Both repos declare a caret and both deploy with
`npm ci`, which installs the LOCKFILE and ignores the range, so two repos can agree on
`^1.74.x` and still install different builds for months.

> **The table below is a SUPERSEDED 2026-09-24 snapshot. Do not read it as the
> current state.** This repo moved to 1.77.0 and then to **1.78.0** on
> `feat/social-stage-1`, so every version in it is stale. The section's RULE still
> stands and is why the table is kept: the consumers must converge, the preview must
> never lag the live site, and a caret range does not make either happen. The
> NUMBERS must be re-read live from each consumer's committed lockfile before they
> are quoted, never from here and never from memory. Only this repo's row was
> re-measured on 2026-10-01; the other three were not, and sibling repos were being
> bumped at the same time, so any reading of them taken that day races those edits.

**Measured 2026-09-24 (`H3217`), read from the committed lockfiles, not from
`node_modules`. The first reading of this found two versions. Measuring every consumer
found FOUR repos and three distinct builds, plus one deliberate exact pin:**

| repo | declared | LOCKED | state |
|---|---|---|---|
| `Vivreal_Templates` | `^1.74.3` | **1.74.3** | this repo, moved 2026-09-24 |
| `VR_Client_API` | `^1.74.3` | **1.74.3** | moved and DEPLOYED 2026-09-24, `v2.10.20` |
| `Vivreal_Portal_Mobile` | `^1.74.0` | **1.74.0** | STILL BEHIND, the last one open |
| `VR_Secure_API` | `1.74.0` exact | **1.74.0** | pinned deliberately, NOT drift |

**1.74.3 wins, and the portal is still the side that moves.** This section used to rule
that 1.74.2 won and that this repo needed no change. That ruling was right on the
evidence it had and is superseded rather than wrong: 1.74.3 published afterwards with
two further fixes, so the version every live site should render moved underneath it.
The DIRECTION never changed, and the reasons for it are unchanged:

1. 1.74.3 is what every live customer site renders with today. Moving this repo DOWN
   would reintroduce a measured WCAG failure on real sites (`H1917`: a dark-chrome
   footer painting white ink on a near-white ground, 1.15:1 against a 4.5 floor).
2. The preview must never lag the live site. An owner approving a layout in Studio is
   approving what visitors will see.
3. 1.74.0 to 1.74.3 is SIX fixes and no API change, verified by diffing the tags:
   the footer ground (`H1917`), the capability tour coming to rest (`H1918`), a URL
   guard whose security constant had been made invisible to code search by a literal
   NUL byte, an agent crash on a block with no config, and then the two that 1.74.3
   adds, the centrepiece footer ink (`H2108`, latent, no fleet site authors that
   variant) and the THIRD capability-tour stage loop, which is LIVE because
   `demoMotion` is authored in production today. Measured on the published tarballs
   for 1.74.2 and 1.74.3 rather than inferred: exactly two implementation files differ,
   `dist/chrome/Footer.js` and `dist/layouts/CapabilityTourLayout.js`, and the
   published entry points are BYTE IDENTICAL across them (`dist/index.js` for `.`,
   `dist/agent/index.js` for `./agent`, `styles/` for `./styles/*`). No exported
   signature moved, so this stays a patch-level pickup and not a migration.

**What the portal needs, so nobody has to work it out again:**

```bash
# in Vivreal_Portal_Mobile
# 1. declare and resolve 1.74.3
npm install @hillbombcreations/site-renderer@1.74.3
# 2. prove the lockfile did not lose Linux-critical optional deps (same trap as here)
#    npm install on Windows prunes them; compare before and after
# 3. the parity test then passes on its own, no edit to it
npx vitest run tests/unit/lib/sites/rendererVersionParity.test.ts
```

`tests/unit/lib/sites/rendererVersionParity.test.ts` in the portal reads THIS repo's
`package-lock.json` from a sibling checkout and compares resolved versions. It is
currently the portal pre-commit hook's only failure, so portal commits are being made
with `--no-verify`, which means that hook is gating nothing at all right now. Closing
this drift is what turns it back into a gate.

No mirror of that test lives here on purpose. It would be red for the same reason, so
this repo's gate would start being bypassed too, and two bypassed gates are worse than
one.

---

## Template Branch Model

- `main` = the **single universal template** (development branch). There are no separate showcase/ecommerce template branches — one template renders every site type from config
- `stable` = the **release channel** of the two front-door builds (the marketing site and the help centre); customer sites are served by the shared server's live slot, not by per-site apps
- `.github/workflows/promote-stable.yml`: the release workflow, manual `workflow_dispatch` from `main` with an `action` input (`build-idle`, `release-frontdoors`, `flip`, `flip-back`; one `templates-release` concurrency group, `cancel-in-progress: false`). `LiveSlot` is passed `UsePreviousValue` by every update but the flip, and the flip needs the sha256 of the classified diff an owner read plus the idle slot's CodeSha256 that diff records (`scripts/fleet-diff.mjs --idle-code-sha256`), and refuses unless the idle slot still holds that code (TPL-234-NOTES N5). While both slots hold the same code (the first release, or a stack whose first slot deploy rolled back, which `build-idle` treats as the first release) they share ONE Lambda version with blue live (the template's `EqualSlotsBlueLive` rule): a flip then changes nothing and exits 0, and a later `build-idle` whose code equals the live slot's is refused (STOP-B6; `scripts/originSlotVersions.test.mjs`). The server's reserved concurrency and its alarm's threshold are stack parameters (`ServerReservedConcurrency` 100, `ServerConcurrencyAlarmThreshold` 80): raise both together by a parameter-only update of the running stack, with no build. Every release keeps the stack's values, and `build-idle` refuses a raised reservation that leaves the account under 100 unreserved, or a threshold not below it; it reads the account's limit (`lambda:GetAccountSettings`) only when the reservation is above the one the server holds. `release-frontdoors` refuses unless every old site app built from this repository has autobuild off on `stable` (an app of another repository, the portal's, is skipped and never read: PROMOTE-STABLE-REPO-FILTER; the list counts as read only when it holds both front-door ids, so an empty list or another account's refuses, and a list with no old app of this repository passes: PS18-FRONTDOOR-PROOF) and both front doors are this repository's apps whose `VIVREAL_SITE_MODE` reads `fixed` (branch value, else app value; TPL-234-NOTES N4; read through `list-apps` and `get-branch` only, since the release role grants no `amplify:GetApp`, which `scripts/releaseWorkflow.test.mjs`'s fake CLI refuses too; kept mutations for the front-door check, fleet-diff's N5 refusal, the Sentry network-noise filter and the shared server's redirect origin: `node scripts/guard-mutations.mjs`), then fast-forwards `stable` from a checkout that keeps no token (`persist-credentials: false`, PROMOTE-STABLE-CHECKOUT-TOKEN) (`git merge-base --is-ancestor` guard, non-force push, GitHub App token)
- Do all work on feature branches, merge to `main` when integration-ready; promote `main` → `stable` only when it's ready for every customer site
- **Never commit client-specific content** — everything must be data-driven

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
