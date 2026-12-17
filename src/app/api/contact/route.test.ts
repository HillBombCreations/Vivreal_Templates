import { test, mock } from "node:test";
import { giveSite } from "../../../testSupport/giveSite.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
import type { NextRequest } from "next/server";
import { stripComments } from "../../../lib/source/stripComments.ts";

// Scoped to THIS file's process only (`node --test` runs each test file in
// its own child process by default — see `testSupport/routeLoader.mjs`'s
// header for how that was confirmed). Registered before the first dynamic
// `import("./route.ts")` below, which is what lets it intercept that import.
register(new URL("./testSupport/routeLoader.mjs", import.meta.url).href);

/**
 * route.ts imports `next/server`, which the plain-Node test runner cannot
 * load unmodified, so the tests in the first half of this file pin
 * structural decisions against the module's own comment-stripped source
 * text, exactly as `checkout/confirm/route.test.ts` and
 * `delivery-quote/route.test.ts` do. The behaviour worth pinning — what
 * `resolveContactRecipient` actually resolves to under an ALLOW/REFUSE/no-
 * email body — lives in `src/lib/contactRecipient.test.ts`, which CAN be
 * loaded and called directly.
 *
 * review-templates-184.md item 2 changed that for the flush block only: the
 * "flush behaviour" tests further down register `testSupport/routeLoader.mjs`,
 * which stubs `next/server` and `@sentry/nextjs` so `route.ts` loads for
 * real and its actual `POST()` runs under mocked timing. Everything above
 * that point in this file still tests source text, not behaviour.
 *
 * Every ABSENCE assertion below runs against comment-stripped source. A grep
 * for a removed pattern otherwise matches the comment explaining the
 * removal, and the check silently becomes one that can never fail.
 */
const source = fs.readFileSync(new URL("./route.ts", import.meta.url), "utf8");
const code = stripComments(source);

/**
 * The exact lines this file replaced (verbatim, from before this fix). Kept
 * as the CONTROL for the absence assertions below: every pattern they refuse
 * is one this version really contained, so a typo in a regex cannot read as
 * a clean pass.
 */
const DRAFT_CONDITIONAL_LOOKUP =
  "const site = body.contactEmail?.trim() ? null : await resolveSiteContact();";
const DRAFT_RECIPIENT_LINE =
  'const to = (body.contactEmail?.trim() || site?.email || "").trim();';
const DRAFT_DROP_ON_NO_EMAIL = 'error: "No contact email configured"';

test("comment stripping did not eat the code (control)", () => {
  assert.ok(code.includes("export async function POST"), "stripper removed real code");
  assert.notEqual(code, source, "there were comments to strip");
  assert.equal(code.length, source.length, "offsets must be preserved");
  assert.ok(code.includes('"https://client.vivreal.io"'), "the stripper ate a URL string literal");
  assert.ok(!code.includes("mail relay") && !code.includes("security hotfix"), "a comment survived stripping");
});

// ---------------------------------------------------------------------------
// F1 — the open relay. Nothing a caller sends may choose the recipient.
// ---------------------------------------------------------------------------

test("the site contact lookup is unconditional, never gated on the body", () => {
  // The defect: resolveSiteContact() was only called when the body did NOT
  // supply its own contactEmail, so a caller supplying ANY value skipped the
  // server-side lookup entirely.
  assert.doesNotMatch(code, /body\.contactEmail/, "the body's contactEmail must never be read");
  // 2026-10-04: resolveSiteContact() now takes an `onFailure` alerting hook
  // (idle-dead-socket fix), so the call spans several lines, but it is still
  // the unconditional `const site = await resolveSiteContact(` start this
  // control is really about — never `body.contactEmail ? null : ...`.
  assert.match(code, /const site = await resolveSiteContact\(\{/);
});

test("control: the replaced code really did gate the lookup on body.contactEmail", () => {
  assert.match(DRAFT_CONDITIONAL_LOOKUP, /body\.contactEmail/);
  assert.match(DRAFT_RECIPIENT_LINE, /body\.contactEmail/);
});

test("the recipient comes from resolveContactRecipient(), imported from the shared module", () => {
  assert.match(
    code,
    /import \{ resolveContactRecipient, resolveSiteContact \} from "@\/lib\/contactRecipient";/,
  );
  assert.match(code, /const \{ to \} = resolveContactRecipient\(body, site\);/);
});

test("the recipient is resolved in exactly one place, never re-derived with a body fallback", () => {
  // A second `||`-chained fallback elsewhere in the file is how the defect
  // would come back under a different variable name.
  const calls = [...code.matchAll(/resolveContactRecipient\(/g)];
  assert.equal(calls.length, 1, "resolveContactRecipient must be called exactly once");
  assert.doesNotMatch(code, /\bto\s*=\s*\(?\s*body\./, "no second body-derived recipient binding");
});

test("the forwarded request never contains the body's own siteId/apiKey-adjacent fields unchecked", () => {
  // Not a new claim, just confirming the F1 fix did not loosen this: siteId
  // keeps coming from the site context, never the body.
  // Release E: the site is the request's own, from the one site context, never the process or the body.
  assert.match(code, /const \{ siteId, apiKey \} = await currentSiteAndKey\(\);/);
  assert.doesNotMatch(code, /process\.env\.SITE_ID/);
  assert.doesNotMatch(code, /body\.siteId/);
});

// ---------------------------------------------------------------------------
// F2 — a submission is never silently dropped for lack of a recipient.
// ---------------------------------------------------------------------------

test("there is no early return when the site has no contact email configured", () => {
  assert.doesNotMatch(code, /No contact email configured/, "the drop-and-500 path must be gone");
});

test("control: the replaced code really did drop the submission with a 500", () => {
  assert.match(DRAFT_DROP_ON_NO_EMAIL, /No contact email configured/);
});

test("an empty recipient omits contactEmail from the upstream fetch body rather than sending it empty", () => {
  assert.match(code, /\.\.\.\(to \? \{ contactEmail: to \} : \{\}\)/);
  // The upstream `fetch(...)` call (not the unrelated `enriched` object used
  // only to render the HTML) must carry the conditional form, not a bare
  // `contactEmail: to,` that would send an empty string on a no-email site.
  const fetchCallStart = code.indexOf("await fetch(`${clientApiUrl}/tenant/sendContactEmail`");
  assert.ok(fetchCallStart > -1, "control: the upstream fetch call must exist");
  const fetchCallBody = code.slice(fetchCallStart, code.indexOf(");", fetchCallStart));
  assert.doesNotMatch(fetchCallBody, /contactEmail: to,/, "must be conditional, not unconditional");
});

// ---------------------------------------------------------------------------
// Reply-To — the visitor's own address rides as reply-to content, never as
// a recipient. (VR_Client_API's service layer sets the actual SMTP
// Reply-To header from this same field; this route's job is only to keep
// forwarding it unchanged, under its own name, never as `contactEmail`.)
// ---------------------------------------------------------------------------

test("customerEmail (the visitor's address) is forwarded verbatim and never promoted to a recipient", () => {
  assert.match(code, /customerEmail,/, "the visitor's address must still be forwarded");
  assert.doesNotMatch(code, /contactEmail:\s*customerEmail/, "the visitor's address must never become the recipient");
});

// ---------------------------------------------------------------------------
// review-templates-183.md concern 4 / review-templates-184.md item 2 — the
// contact alert must actually be FLUSHED before this edge route's response,
// not merely enqueued, since nothing else flushes Sentry here and Amplify
// can freeze the container the instant the response is sent.
//
// The source-text version of these checks (removed here) pinned SPELLING —
// "a `const flushPromise = ...` assignment precedes `fetch(`, and an
// `await flushPromise;` appears after it" — not the actual ordering at
// runtime. review-templates-184.md's mutation table found two mutations that
// kept every one of those substrings in place while changing what actually
// happens: serialising the flush before the POST (still matches "assignment
// precedes fetch", since the un-awaited assignment is untouched), and moving
// the success-path await below an unreachable `return` (still matches
// "an `await flushPromise;` exists somewhere after `fetch(`"). Both passed.
// The tests below call the real route with real timing instead, via
// `routeLoader.mjs` (see its header for why `route.ts` is loadable here at
// all — it is normally blocked by its `next/server` import).
// ---------------------------------------------------------------------------

/** `route.ts` only ever calls `.json()` and `.headers.get(...)` on its
 * `request` parameter; every other `NextRequest` member is unused here. The
 * cast (not a full implementation) mirrors `routeLoader.mjs`'s "next/server"
 * stub — this object exists to satisfy the REAL compiled type `POST` is
 * declared against, not to implement the interface. */
function fakeRequest(body: unknown): NextRequest {
  return {
    json: async () => body,
    headers: { get: () => null },
  } as unknown as NextRequest;
}

/** Control surface `testSupport/sentryStub.mjs` exports alongside its fake
 * `captureMessage`/`flush`. `@sentry/nextjs`'s own types have no such export
 * — the loader substitutes the whole module at runtime (see its header), so
 * this interface, not the real SDK's types, describes what import actually
 * returns under test. */
interface SentryStubModule {
  __sentryStubControl: {
    readonly flushCalls: ReadonlyArray<{ timeout: number; at: number }>;
    readonly captureCalls: ReadonlyArray<{ message: string; context: unknown; at: number }>;
    readonly exceptionCalls: ReadonlyArray<{ err: unknown; at: number }>;
    resolveFlush(value?: boolean): void;
    reset(): void;
  };
}

const realFetch = globalThis.fetch;

/** A `Response` the test settles on its own schedule, so it can assert what
 * has (and has not) happened while the upstream POST is still in flight. */
function deferredResponse() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((res) => {
    resolve = res;
  });
  return {
    promise,
    settle: (status: number, data: unknown) =>
      resolve(new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } })),
  };
}

/** Drain the real microtask queue (review-templates-184.md P2-3). Node runs
 * EVERY queued microtask, including ones a running microtask queues in
 * turn, before firing any macrotask, so one `setImmediate` tick is a
 * complete drain regardless of how many `.then()` hops the awaited chain
 * contains. The previous version counted a fixed number of manual
 * `Promise.resolve()` turns, which passes every `settled === false`
 * assertion below without testing anything once the real chain grows past
 * the count, since a settled-but-uninspected promise reads the same as an
 * unsettled one. */
async function flush() {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

test("flush behaviour (review-templates-184.md item 2)", async (t) => {
  giveSite(mock, { siteId: "behaviour-test-site" });
  const { POST } = await import("./route.ts");
  // The real `@sentry/nextjs` types have no `__sentryStubControl` — see
  // `SentryStubModule`'s own comment for why this cast, not the SDK's own
  // types, is correct here.
  const { __sentryStubControl } = (await import("@sentry/nextjs")) as unknown as SentryStubModule;

  t.afterEach(() => {
    globalThis.fetch = realFetch;
    __sentryStubControl.reset();
  });
  t.after(() => {
    mock.restoreAll();
  });

  await t.test("the flush runs CONCURRENTLY with the upstream POST, and the success path waits for it", async () => {
    __sentryStubControl.reset();
    const upstream = deferredResponse();
    let upstreamCalls = 0;
    globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      if (url.includes("/tenant/siteDetails")) {
        // Non-ok, not a thrown TypeError, so fetchWithReconnect does not
        // retry (only a connection-level failure is retried) — this is the
        // FAST path to recipientLookupFailed = true.
        return new Response("{}", { status: 500 });
      }
      if (url.includes("/tenant/sendContactEmail")) {
        upstreamCalls += 1;
        return upstream.promise;
      }
      throw new Error(`unexpected fetch: ${url}`);
    };

    const responsePromise = POST(
      fakeRequest({ name: "Ada", customerEmail: "ada@example.com", message: "hi", siteName: "Test Site" }),
    );
    let settled = false;
    responsePromise.then(() => {
      settled = true;
    });

    await flush();
    assert.equal(upstreamCalls, 1, "the upstream POST must have started");
    assert.equal(__sentryStubControl.flushCalls.length, 1, "the flush must have started ALONGSIDE it, not after it");
    assert.equal(settled, false, "the response must not settle while the upstream POST is still pending");

    upstream.settle(200, { success: true });
    await flush();
    assert.equal(
      settled,
      false,
      "the response must not settle on a resolved upstream POST alone — the flush is still pending",
    );

    __sentryStubControl.resolveFlush(true);
    const res = await responsePromise;
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { success: true });
  });

  await t.test(
    "review-templates-184.md P2-2: a successful site lookup never starts a flush (M4 guard)",
    async () => {
      __sentryStubControl.reset();
      const upstream = deferredResponse();
      globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
        const url = String(input);
        if (url.includes("/tenant/siteDetails")) {
          return new Response(
            JSON.stringify({ businessInfo: { name: "Test Site", contactInfo: { email: "owner@example.com" } } }),
            { status: 200 },
          );
        }
        if (url.includes("/tenant/sendContactEmail")) return upstream.promise;
        throw new Error(`unexpected fetch: ${url}`);
      };

      const responsePromise = POST(
        fakeRequest({ name: "Ada", customerEmail: "ada@example.com", message: "hi", siteName: "Test Site" }),
      );

      await flush();
      assert.equal(
        __sentryStubControl.flushCalls.length,
        0,
        "a successful lookup must never start a flush, there is nothing to alert about",
      );

      upstream.settle(200, { success: true });
      const res = await responsePromise;
      assert.equal(res.status, 200);
      assert.equal(__sentryStubControl.flushCalls.length, 0, "the happy path must stay flush-free end to end");
    },
  );

  await t.test("a non-2xx upstream reply still waits for the flush before responding", async () => {
    __sentryStubControl.reset();
    const upstream = deferredResponse();
    globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      if (url.includes("/tenant/siteDetails")) return new Response("{}", { status: 500 });
      if (url.includes("/tenant/sendContactEmail")) return upstream.promise;
      throw new Error(`unexpected fetch: ${url}`);
    };

    const responsePromise = POST(
      fakeRequest({ name: "Ada", customerEmail: "ada@example.com", message: "hi", siteName: "Test Site" }),
    );
    let settled = false;
    responsePromise.then(() => {
      settled = true;
    });

    await flush();
    upstream.settle(502, { error: "upstream exploded" });
    await flush();
    assert.equal(settled, false, "a non-2xx reply must still wait for the flush");

    __sentryStubControl.resolveFlush(true);
    const res = await responsePromise;
    assert.equal(res.status, 502);
    assert.deepEqual(res.body, { error: "upstream exploded" });
  });

  await t.test("a rejected upstream fetch (the catch block) still waits for the flush", async () => {
    __sentryStubControl.reset();
    globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      if (url.includes("/tenant/siteDetails")) return new Response("{}", { status: 500 });
      if (url.includes("/tenant/sendContactEmail")) throw new TypeError("fetch failed");
      throw new Error(`unexpected fetch: ${url}`);
    };

    const responsePromise = POST(
      fakeRequest({ name: "Ada", customerEmail: "ada@example.com", message: "hi", siteName: "Test Site" }),
    );
    let settled = false;
    responsePromise.then(() => {
      settled = true;
    });

    await flush();
    assert.equal(settled, false, "the catch block must still wait for the flush");

    __sentryStubControl.resolveFlush(true);
    const res = await responsePromise;
    assert.equal(res.status, 502);
    assert.equal(
      __sentryStubControl.exceptionCalls.length,
      1,
      "P2-1: a swallowed throw must still be captured, or it is lost with no auto-instrumentation to catch it either",
    );
  });

  await t.test(
    "review-templates-184.md P2-1: a non-string siteName is rejected with 400 before any upstream call",
    async () => {
      __sentryStubControl.reset();
      let fetchCalls = 0;
      globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
        fetchCalls += 1;
        throw new Error(`unexpected fetch: ${String(input)}`);
      };

      // Previously `resolveContactRecipient`'s `body.siteName?.trim()` threw
      // a TypeError on this exact body, which the old catch turned into a
      // 502 claiming an upstream failure that never happened. It is now
      // rejected up front, so neither `/tenant/siteDetails` nor
      // `/tenant/sendContactEmail` is ever reached.
      const res = await POST(
        fakeRequest({ name: "Ada", customerEmail: "ada@example.com", message: "hi", siteName: 5 }),
      );

      assert.equal(res.status, 400, "a malformed siteName must answer 400, not a false 502");
      assert.equal(
        fetchCalls,
        0,
        "validation must happen before resolveSiteContact's own fetch, not after a failed lookup",
      );
      assert.equal(__sentryStubControl.flushCalls.length, 0, "nothing was captured, so nothing should be flushed");
    },
  );

  await t.test("a non-object branding is rejected with 400 the same way", async () => {
    __sentryStubControl.reset();
    let fetchCalls = 0;
    globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
      fetchCalls += 1;
      throw new Error(`unexpected fetch: ${String(input)}`);
    };

    const res = await POST(
      fakeRequest({
        name: "Ada",
        customerEmail: "ada@example.com",
        message: "hi",
        branding: "not-an-object",
      }),
    );

    assert.equal(res.status, 400);
    assert.equal(fetchCalls, 0);
  });

  await t.test(
    "review-templates-184.md P3-1: a throw AFTER a successful site lookup still re-points and awaits a fresh flush",
    async () => {
      __sentryStubControl.reset();
      globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
        const url = String(input);
        if (url.includes("/tenant/siteDetails")) {
          // Site lookup SUCCEEDS this time, so `recipientLookupFailed` stays
          // false and `flushPromise` is never started on the failure branch
          // (P2-2's guard). Only the upstream `sendContactEmail` throws.
          return new Response(
            JSON.stringify({ businessInfo: { name: "Test Site", contactInfo: { email: "owner@example.com" } } }),
            { status: 200 },
          );
        }
        if (url.includes("/tenant/sendContactEmail")) throw new TypeError("fetch failed");
        throw new Error(`unexpected fetch: ${url}`);
      };

      const responsePromise = POST(
        fakeRequest({ name: "Ada", customerEmail: "ada@example.com", message: "hi", siteName: "Test Site" }),
      );
      let settled = false;
      responsePromise.then(() => {
        settled = true;
      });

      await flush();
      assert.equal(
        __sentryStubControl.flushCalls.length,
        1,
        "the catch must start a fresh flush even though the site lookup succeeded and nothing had flushed yet",
      );
      assert.equal(
        settled,
        false,
        "the response must not settle before the re-pointed flush resolves",
      );

      __sentryStubControl.resolveFlush(true);
      const res = await responsePromise;
      assert.equal(res.status, 502);
      assert.equal(
        __sentryStubControl.exceptionCalls.length,
        1,
        "the throw must still be captured even though the site lookup never failed",
      );
    },
  );

  await t.test(
    "review-templates-184.md P3-2: every real body shape the fleet actually sends gets 200",
    async () => {
      __sentryStubControl.reset();
      globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
        const url = String(input);
        if (url.includes("/tenant/siteDetails")) {
          return new Response(
            JSON.stringify({ businessInfo: { name: "Test Site", contactInfo: { email: "owner@example.com" } } }),
            { status: 200 },
          );
        }
        if (url.includes("/tenant/sendContactEmail")) {
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        throw new Error(`unexpected fetch: ${url}`);
      };

      // renderer 1.83.0's `buildSubmitPayload` (contact mode), read from
      // `node_modules/@hillbombcreations/site-renderer/dist/components/ConfigurableForm.js`:
      // no `siteName`, no `branding` at the top level at all.
      const rendererContactPayload = {
        name: "Ada",
        email: "ada@example.com",
        message: "hi",
        customerEmail: "ada@example.com",
        company_website: "",
      };
      // Templates `FormLayout.tsx`'s own submit body.
      const formLayoutPayload = { name: "Ada", customerEmail: "ada@example.com", message: "hi" };
      // Templates `ContactSection/index.tsx`'s submit body on a fully configured site.
      const contactSectionPopulated = {
        name: "Ada",
        customerEmail: "ada@example.com",
        message: "hi",
        siteName: "Test Site",
        contactEmail: "owner@example.com",
        branding: {
          primary: "#111111",
          surface: "#ffffff",
          textPrimary: "#000000",
          logoUrl: "https://example.com/logo.png",
        },
      };
      // Same component, on a site with no business name or branding configured
      // yet: `siteName` is always a string ("" here), `branding` is always an
      // object literal whose all-undefined values JSON.stringify collapses to
      // `{}` over the wire.
      const contactSectionEmptySite = {
        name: "Ada",
        customerEmail: "ada@example.com",
        message: "hi",
        siteName: "",
        contactEmail: "",
        branding: {},
      };

      const shapes = [
        ["renderer 1.83.0 contact payload", rendererContactPayload],
        ["FormLayout payload", formLayoutPayload],
        ["ContactSection, populated site", contactSectionPopulated],
        ["ContactSection, empty site", contactSectionEmptySite],
      ] as const;

      for (const [label, payload] of shapes) {
        // Round-trip through JSON, same as what `request.json()` hands
        // route.ts for a real POST body.
        const res = await POST(fakeRequest(JSON.parse(JSON.stringify(payload))));
        assert.equal(res.status, 200, `${label} must get 200, not a validation 400`);
      }
    },
  );

  await t.test(
    "review-templates-184.md P3-3: a null siteName or null branding reads as absent, not a 400",
    async () => {
      __sentryStubControl.reset();
      let sendContactEmailBody: Record<string, unknown> | undefined;
      globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = String(input);
        if (url.includes("/tenant/siteDetails")) {
          return new Response(
            JSON.stringify({ businessInfo: { name: "Test Site", contactInfo: { email: "owner@example.com" } } }),
            { status: 200 },
          );
        }
        if (url.includes("/tenant/sendContactEmail")) {
          sendContactEmailBody = JSON.parse(String(init?.body));
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        throw new Error(`unexpected fetch: ${url}`);
      };

      const nullSiteNameRes = await POST(
        fakeRequest({ name: "Ada", customerEmail: "ada@example.com", message: "hi", siteName: null }),
      );
      assert.equal(nullSiteNameRes.status, 200, "a null siteName must be treated as absent, not rejected");
      // F607 (release C): no siteName is forwarded at all any more; the owner's
      // email takes the stored business name in VR_Client_API.
      assert.equal(sendContactEmailBody && "siteName" in sendContactEmailBody, false, "a null siteName never leaks upstream");

      const nullBrandingRes = await POST(
        fakeRequest({ name: "Ada", customerEmail: "ada@example.com", message: "hi", branding: null }),
      );
      assert.equal(nullBrandingRes.status, 200, "a null branding must be treated as absent, not rejected");
    },
  );
});

// ---------------------------------------------------------------------------
// The /migrate blank-notes defect (vivreal-hq research-admin-inbound-2026-10-21.md,
// summary item 3). The /migrate form has no field keyed `message`; the renderer
// maps the FIRST textarea to `message`, and on /migrate that is the OPTIONAL
// notes box. A visitor who leaves it blank passed the form's own check, then got
// a 400 "Missing required fields" here: nothing stored, nothing emailed, and
// Sentry never told.
//
// Payloads are built by the RENDERER'S OWN `buildSubmitPayload` (the pinned
// version in node_modules), from the field lists the research read off the live
// site document, so these tests send what the live form sends.
// ---------------------------------------------------------------------------

type FormField = { key: string; label: string; type: string; required?: boolean };

interface RendererFormModule {
  buildSubmitPayload(
    fields: FormField[],
    values: Record<string, unknown>,
    submitMode?: string,
    honeypot?: string,
  ): Record<string, unknown>;
}

type RoutePost = (req: NextRequest) => Promise<{ status: number; body: unknown }>;

/** vivreal.io /migrate: name, email, siteUrl (required), notes (textarea, optional). */
const MIGRATE_FIELDS: FormField[] = [
  { key: "name", label: "Name", type: "text", required: true },
  { key: "email", label: "Email", type: "email", required: true },
  { key: "siteUrl", label: "Your current website", type: "text", required: true },
  { key: "notes", label: "Anything you want us to know", type: "textarea", required: false },
];

/** vivreal.io /contact: name, email, subject (optional), message (textarea, required). */
const CONTACT_FIELDS: FormField[] = [
  { key: "name", label: "Name", type: "text", required: true },
  { key: "email", label: "Email", type: "email", required: true },
  { key: "subject", label: "Subject", type: "text", required: false },
  { key: "message", label: "Message", type: "textarea", required: true },
];

/** Every value a visitor types below carries this marker, so a single substring
 * search proves no field VALUE reached a Sentry capture. */
const SENTINEL = "7731";
const SENTINEL_VALUES = {
  name: `Ada Sentinel-${SENTINEL}`,
  email: `sentinel-${SENTINEL}@example.com`,
  siteUrl: `https://sentinel-site-${SENTINEL}.example`,
  subject: `Subject-${SENTINEL}`,
};

/** Fixed sentence the route sends when a migration request has no notes. */
const NO_NOTES_MESSAGE = "No notes were added.";

/** A customer site's id: anything outside Vivreal's own allowlist. */
const CUSTOMER_SITE_ID = "customer-site-1";

test("/migrate blank notes, and every remaining rejection is visible (research-admin-inbound-2026-10-21.md)", async (t) => {
  const { VIVREAL_MARKETING_SITE_ID } = await import("../../../lib/vivrealApex.ts");
  const rendererUrl = new URL(
    "../../../../node_modules/@hillbombcreations/site-renderer/dist/components/ConfigurableForm.js",
    import.meta.url,
  );
  // A computed specifier is typed as an unknown module; the one export used is
  // described by `RendererFormModule`.
  const renderer: RendererFormModule = await import(rendererUrl.href);
  const { __sentryStubControl } = (await import("@sentry/nextjs")) as unknown as SentryStubModule;

  // Each case loads a FRESH instance of route.ts (a distinct query string is a
  // distinct ESM module), so the module-scope capture throttle starts empty and
  // one case's capture cannot hold back the next case's.
  let instance = 0;
  async function freshPost(): Promise<RoutePost> {
    instance += 1;
    const mod: { POST: RoutePost } = await import(`./route.ts?blank-notes=${instance}`);
    return mod.POST;
  }

  /** Records what the route sent to VR_Client_API. */
  function stubUpstream(sendStatus = 201, sendBody: unknown = { success: true }) {
    const sent: Array<Record<string, unknown>> = [];
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url.includes("/tenant/siteDetails")) {
        return new Response(
          JSON.stringify({ businessInfo: { name: "Vivreal", contactInfo: { email: "owner@example.com" } } }),
          { status: 200 },
        );
      }
      if (url.includes("/tenant/sendContactEmail")) {
        sent.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify(sendBody), { status: sendStatus });
      }
      throw new Error(`unexpected fetch: ${url}`);
    };
    return sent;
  }

  /** Round-trip through JSON, the same as `request.json()` on a real POST. */
  function wire(payload: Record<string, unknown>): NextRequest {
    return fakeRequest(JSON.parse(JSON.stringify(payload)));
  }

  /** Start a POST, prove it waits for the Sentry flush, then release it. */
  async function postAwaitingFlush(post: RoutePost, payload: Record<string, unknown>) {
    const pending = post(wire(payload));
    let settled = false;
    pending.then(() => {
      settled = true;
    });
    await flush();
    assert.equal(settled, false, "a captured rejection must not answer before its Sentry flush resolves");
    __sentryStubControl.resolveFlush(true);
    return pending;
  }

  function capturesCarryNoFieldValues() {
    const captured = JSON.stringify(__sentryStubControl.captureCalls);
    assert.equal(captured.includes(SENTINEL), false, `a Sentry capture carried a field value: ${captured}`);
  }

  t.beforeEach(() => {
    __sentryStubControl.reset();
  });
  t.afterEach(() => {
    globalThis.fetch = realFetch;
    __sentryStubControl.reset();
  });
  t.after(() => {
    mock.restoreAll();
  });

  await t.test("CONTROL: the renderer really sends an empty message for blank notes, with siteUrl in customFields", () => {
    const payload = renderer.buildSubmitPayload(MIGRATE_FIELDS, { ...SENTINEL_VALUES, notes: "" });
    assert.equal(payload.message, "");
    assert.deepEqual(payload.customFields, { siteUrl: SENTINEL_VALUES.siteUrl });
    assert.equal(JSON.stringify(payload).includes(SENTINEL), true, "the sentinel must be in what the visitor sent");
  });

  await t.test("ALLOW: a /migrate request with blank notes is forwarded to be stored and emailed, marked as a migration", async () => {
    giveSite(mock, { siteId: VIVREAL_MARKETING_SITE_ID });
    const sent = stubUpstream();
    const post = await freshPost();

    const res = await post(wire(renderer.buildSubmitPayload(MIGRATE_FIELDS, { ...SENTINEL_VALUES, notes: "" })));

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { success: true });
    assert.equal(sent.length, 1, "the submission must reach VR_Client_API, which stores and emails it");
    // VR_Client_API origin/stable `sendContactEmailValidator`: `message: Joi.string().required()`,
    // which refuses "", so the route must send a non-empty message.
    assert.equal(sent[0].message, NO_NOTES_MESSAGE);
    assert.deepEqual(sent[0].customFields, { siteUrl: SENTINEL_VALUES.siteUrl, formType: "migration" });
    assert.equal(sent[0].customerEmail, SENTINEL_VALUES.email);
    assert.equal("customHtml" in sent[0], false, "F607: the route sends no email of its own making");
    assert.equal(__sentryStubControl.captureCalls.length, 0, "an accepted submission is not a rejection");
  });

  await t.test("ALLOW: a /migrate request WITH notes forwards the notes unchanged", async () => {
    giveSite(mock, { siteId: VIVREAL_MARKETING_SITE_ID });
    const sent = stubUpstream();
    const post = await freshPost();

    const res = await post(wire(renderer.buildSubmitPayload(MIGRATE_FIELDS, { ...SENTINEL_VALUES, notes: "We run on Wix." })));

    assert.equal(res.status, 200);
    assert.equal(sent[0].message, "We run on Wix.");
    assert.equal((sent[0].customFields as Record<string, unknown>).formType, "migration");
  });

  await t.test("ALLOW: a /contact message on Vivreal's own site is marked as a contact", async () => {
    giveSite(mock, { siteId: VIVREAL_MARKETING_SITE_ID });
    const sent = stubUpstream();
    const post = await freshPost();

    const res = await post(wire(renderer.buildSubmitPayload(CONTACT_FIELDS, { ...SENTINEL_VALUES, message: "Hello" })));

    assert.equal(res.status, 200);
    assert.equal(sent[0].message, "Hello");
    assert.deepEqual(sent[0].customFields, { subject: SENTINEL_VALUES.subject, formType: "contact" });
  });

  await t.test("ALLOW: on a CUSTOMER site, blank notes with a siteUrl are accepted and the payload carries no formType", async () => {
    giveSite(mock, { siteId: CUSTOMER_SITE_ID });
    const sent = stubUpstream();
    const post = await freshPost();

    const migrateRes = await post(wire(renderer.buildSubmitPayload(MIGRATE_FIELDS, { ...SENTINEL_VALUES, notes: "" })));
    assert.equal(migrateRes.status, 200);
    assert.equal(sent[0].message, NO_NOTES_MESSAGE);
    assert.deepEqual(sent[0].customFields, { siteUrl: SENTINEL_VALUES.siteUrl }, "the marker is for Vivreal's own sites only");

    const contactRes = await post(wire(renderer.buildSubmitPayload(CONTACT_FIELDS, { ...SENTINEL_VALUES, message: "Hello" })));
    assert.equal(contactRes.status, 200);
    assert.deepEqual(sent[1].customFields, { subject: SENTINEL_VALUES.subject }, "a customer's contact payload is unchanged");
  });

  await t.test("REFUSE: a /contact message with a blank message is still refused, and Sentry is told without any field value", async () => {
    giveSite(mock, { siteId: VIVREAL_MARKETING_SITE_ID });
    const sent = stubUpstream();
    const post = await freshPost();
    const payload = renderer.buildSubmitPayload(CONTACT_FIELDS, { ...SENTINEL_VALUES, message: "   " });
    assert.equal(JSON.stringify(payload).includes(SENTINEL), true, "control: the visitor's values are in the request");

    const res = await postAwaitingFlush(post, payload);

    assert.equal(res.status, 400);
    assert.deepEqual(res.body, { error: "Missing required fields" });
    assert.equal(sent.length, 0, "a refused submission must never reach VR_Client_API");
    assert.equal(__sentryStubControl.captureCalls.length, 1, "the refusal must reach Sentry");
    assert.deepEqual(__sentryStubControl.captureCalls[0].context, {
      level: "error",
      fingerprint: ["templates.contact.rejected"],
      tags: { siteId: VIVREAL_MARKETING_SITE_ID, stage: "missing-fields", formType: "contact", missing: "message" },
    });
    capturesCarryNoFieldValues();
  });

  await t.test("REFUSE: a migration whose siteUrl is only whitespace is not a migration, so blank notes are still refused", async () => {
    giveSite(mock, { siteId: VIVREAL_MARKETING_SITE_ID });
    const sent = stubUpstream();
    const post = await freshPost();

    const res = await postAwaitingFlush(
      post,
      renderer.buildSubmitPayload(MIGRATE_FIELDS, { ...SENTINEL_VALUES, siteUrl: "   ", notes: "" }),
    );

    assert.equal(res.status, 400);
    assert.equal(sent.length, 0);
    assert.equal(__sentryStubControl.captureCalls.length, 1);
    capturesCarryNoFieldValues();
  });

  await t.test("REFUSE: a missing email is refused for a migration too, and the capture names the field, not its value", async () => {
    giveSite(mock, { siteId: VIVREAL_MARKETING_SITE_ID });
    const sent = stubUpstream();
    const post = await freshPost();

    const res = await postAwaitingFlush(
      post,
      renderer.buildSubmitPayload(MIGRATE_FIELDS, { ...SENTINEL_VALUES, email: "", notes: "" }),
    );

    assert.equal(res.status, 400);
    assert.equal(sent.length, 0);
    assert.deepEqual(__sentryStubControl.captureCalls[0].context, {
      level: "error",
      fingerprint: ["templates.contact.rejected"],
      tags: { siteId: VIVREAL_MARKETING_SITE_ID, stage: "missing-fields", formType: "migration", missing: "customerEmail" },
    });
    capturesCarryNoFieldValues();
  });

  await t.test("REFUSE: a non-string message is a 400, not a thrown 500", async () => {
    giveSite(mock, { siteId: CUSTOMER_SITE_ID });
    const sent = stubUpstream();
    const post = await freshPost();

    const res = await postAwaitingFlush(post, { name: SENTINEL_VALUES.name, customerEmail: SENTINEL_VALUES.email, message: 5 });

    assert.equal(res.status, 400);
    assert.equal(sent.length, 0);
    capturesCarryNoFieldValues();
  });

  await t.test("REFUSE (bot): a filled honeypot is refused with no Sentry capture and no flush", async () => {
    giveSite(mock, { siteId: VIVREAL_MARKETING_SITE_ID });
    const sent = stubUpstream();
    const post = await freshPost();

    const res = await post(
      wire(renderer.buildSubmitPayload(CONTACT_FIELDS, { ...SENTINEL_VALUES, message: "" }, "contact", "http://spam.example")),
    );

    assert.equal(res.status, 400);
    assert.equal(sent.length, 0);
    assert.equal(__sentryStubControl.captureCalls.length, 0, "a bot's refusal is not a lost lead");
    assert.equal(__sentryStubControl.flushCalls.length, 0);
  });

  await t.test("REFUSE: when VR_Client_API refuses a submission, Sentry is told the status, never the body or a field value", async () => {
    giveSite(mock, { siteId: VIVREAL_MARKETING_SITE_ID });
    const sent = stubUpstream(400, { success: false, error: `"message" is not allowed to be empty ${SENTINEL}` });
    const post = await freshPost();

    const res = await postAwaitingFlush(
      post,
      renderer.buildSubmitPayload(MIGRATE_FIELDS, { ...SENTINEL_VALUES, notes: "" }),
    );

    assert.equal(res.status, 400);
    assert.equal(sent.length, 1);
    assert.equal(__sentryStubControl.captureCalls.length, 1);
    assert.deepEqual(__sentryStubControl.captureCalls[0].context, {
      level: "error",
      fingerprint: ["templates.contact.rejected"],
      tags: { siteId: VIVREAL_MARKETING_SITE_ID, stage: "upstream-rejected", formType: "migration", status: "400" },
    });
    capturesCarryNoFieldValues();
  });

  await t.test("a repeat of the same rejection inside the window is held back; a different rejection is still captured", async () => {
    giveSite(mock, { siteId: VIVREAL_MARKETING_SITE_ID });
    stubUpstream();
    const post = await freshPost();
    const blankContact = renderer.buildSubmitPayload(CONTACT_FIELDS, { ...SENTINEL_VALUES, message: "" });

    const first = await postAwaitingFlush(post, blankContact);
    assert.equal(first.status, 400);
    assert.equal(__sentryStubControl.captureCalls.length, 1);

    __sentryStubControl.reset();
    const repeat = await post(wire(blankContact));
    assert.equal(repeat.status, 400, "a held-back capture never changes the answer");
    assert.equal(__sentryStubControl.captureCalls.length, 0, "the same rejection inside the window is not re-sent");
    assert.equal(__sentryStubControl.flushCalls.length, 0, "nothing captured, nothing to flush");

    __sentryStubControl.reset();
    const other = await postAwaitingFlush(
      post,
      renderer.buildSubmitPayload(MIGRATE_FIELDS, { ...SENTINEL_VALUES, email: "", notes: "" }),
    );
    assert.equal(other.status, 400);
    assert.equal(__sentryStubControl.captureCalls.length, 1, "a different rejection keeps its own window");
  });
});

// ---------------------------------------------------------------------------
// F607 (release C, SW-C3; scope F165-G1-08): a visitor can no longer shape the
// owner's contact email. The route forwards the form's fields only; the
// business name, logo and colours come from the stored business, in
// VR_Client_API (release-c/client 604c681, 9683193).
// ---------------------------------------------------------------------------

test("F607: what the contact route sends upstream", async (t) => {
  giveSite(mock, { siteId: "6a".padEnd(21, "0") + "a01" }); // the invented id this spec used, built so no literal id is added
  const { POST } = await import("./route.ts");
  const { __sentryStubControl } = (await import("@sentry/nextjs")) as unknown as SentryStubModule; // see SentryStubModule
  const sent: Array<Record<string, unknown>> = [];
  t.beforeEach(() => {
    sent.length = 0;
    __sentryStubControl.reset();
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url.includes("/tenant/siteDetails")) {
        return new Response(
          JSON.stringify({ businessInfo: { name: "Stored Bakery", contactInfo: { email: "owner@example.com" } } }),
          { status: 200 },
        );
      }
      if (url.includes("/tenant/sendContactEmail")) {
        sent.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    };
  });
  t.afterEach(() => {
    globalThis.fetch = realFetch;
    __sentryStubControl.reset();
  });
  t.after(() => {
    mock.restoreAll();
  });

  await t.test("REFUSE: a made-up name, logo, colours and HTML never reach the owner's email request", async () => {
    const hostile = {
      name: "Ada",
      customerEmail: "ada@example.com",
      message: "hi",
      siteName: "Totally Real Bank",
      branding: { primary: "#ff0000", surface: "#000000", textPrimary: "#ffffff", logoUrl: "https://evil.example/logo.png" },
      customHtml: "<h1>Click here to verify your account</h1>",
      htmlInfo: { title: "Urgent" },
    };
    const res = await POST(fakeRequest(JSON.parse(JSON.stringify(hostile))));
    assert.equal(res.status, 200);
    assert.equal(sent.length, 1, "the submission is still forwarded, to be stored and emailed");
    for (const key of ["siteName", "branding", "customHtml", "htmlInfo"]) {
      assert.equal(key in sent[0], false, `${key} is never sent upstream`);
    }
    const wire = JSON.stringify(sent[0]);
    for (const planted of ["Totally Real Bank", "evil.example", "#ff0000", "Click here to verify", "Urgent"]) {
      assert.equal(wire.includes(planted), false, `${planted} reached the upstream request`);
    }
  });

  await t.test("ALLOW: the form's own fields and the stored recipient are forwarded, exactly", async () => {
    const res = await POST(fakeRequest({ name: "Ada", customerEmail: "ada@example.com", message: "hi", customFields: { phone: "555 0100" } }));
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(sent[0]).sort(), ["contactEmail", "customFields", "customerEmail", "message", "name", "siteId"]);
    assert.equal(sent[0].contactEmail, "owner@example.com", "the stored address, as before");
    assert.equal(sent[0].name, "Ada");
    assert.equal(sent[0].message, "hi");
    assert.equal(sent[0].customerEmail, "ada@example.com");
    assert.equal(sent[0].siteId, "6a0000000000000000000a01");
    assert.deepEqual(sent[0].customFields, { phone: "555 0100" });
  });
});

test("TPL-CONTACT-BODY (F933, F828): the optional-message switch and the bound list reach Client", async (t) => {
  giveSite(mock, { siteId: "6a".padEnd(21, "0") + "a02" }); // an invented id, built so no literal id is added
  const { POST } = await import("./route.ts");
  const { __sentryStubControl } = (await import("@sentry/nextjs")) as unknown as SentryStubModule; // see SentryStubModule
  const sent: Array<Record<string, unknown>> = [];
  t.beforeEach(() => {
    sent.length = 0;
    // A refused submission flushes Sentry before answering: settle it up front.
    __sentryStubControl.reset();
    __sentryStubControl.resolveFlush(true);
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url.includes("/tenant/siteDetails")) {
        return new Response(JSON.stringify({ businessInfo: { name: "Stored Bakery", contactInfo: { email: "owner@example.com" } } }), { status: 200 });
      }
      if (url.includes("/tenant/sendContactEmail")) {
        sent.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ success: true }), { status: 201 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    };
  });
  t.afterEach(() => {
    globalThis.fetch = realFetch;
    __sentryStubControl.reset();
  });
  t.after(() => {
    mock.restoreAll();
  });
  const LIST = "6b".padEnd(22, "0") + "c3";

  await t.test("ALLOW: a message-optional form sends with no message: messageRequired false (a JSON boolean) and an empty message", async () => {
    const res = await POST(fakeRequest({ name: "Ada", customerEmail: "ada@example.com", message: "", messageRequired: false, listId: LIST }));
    assert.equal(res.status, 200);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].messageRequired, false);
    assert.equal(typeof sent[0].messageRequired, "boolean");
    assert.equal(sent[0].message, "", "no filler sentence in place of the visitor's empty box");
    assert.equal(sent[0].listId, LIST, "the form section's bound list");
  });

  await t.test("ALLOW: an upper-case bound list id is sent lower case, as Client compares it", async () => {
    await POST(fakeRequest({ name: "Ada", customerEmail: "ada@example.com", message: "hi", listId: LIST.toUpperCase() }));
    assert.equal(sent[0].listId, LIST);
  });

  await t.test("REFUSE: a form not set so sends no messageRequired, and still needs its message", async () => {
    const res = await POST(fakeRequest({ name: "Ada", customerEmail: "ada@example.com", message: "hi" }));
    assert.equal(res.status, 200);
    assert.equal("messageRequired" in sent[0], false);
    assert.equal("listId" in sent[0], false);
    sent.length = 0;
    const blank = await POST(fakeRequest({ name: "Ada", customerEmail: "ada@example.com", message: "" }));
    assert.equal(blank.status, 400);
    assert.equal(sent.length, 0, "nothing forwarded");
  });

  await t.test('REFUSE: the string "false", true, 0 and null never make the message optional, and "false" is never sent', async () => {
    for (const messageRequired of ["false", true, 0, null]) {
      sent.length = 0;
      const res = await POST(fakeRequest({ name: "Ada", customerEmail: "ada@example.com", message: "", messageRequired }));
      assert.equal(res.status, 400, JSON.stringify(messageRequired));
      assert.equal(sent.length, 0);
    }
    sent.length = 0;
    await POST(fakeRequest({ name: "Ada", customerEmail: "ada@example.com", message: "hi", messageRequired: "false" }));
    assert.equal("messageRequired" in sent[0], false, 'the string "false" is never sent');
  });

  await t.test("REFUSE: a malformed bound list id is never sent", async () => {
    for (const listId of ["x", `${LIST}0`, ` ${LIST}`, `${LIST.slice(0, 23)}g`, 42, null, { $ne: 1 }]) {
      sent.length = 0;
      const res = await POST(fakeRequest({ name: "Ada", customerEmail: "ada@example.com", message: "hi", listId }));
      assert.equal(res.status, 200, "the message is still sent, to the site's contact list");
      assert.equal("listId" in sent[0], false, JSON.stringify(listId));
    }
  });
});
