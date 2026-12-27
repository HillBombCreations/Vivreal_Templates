import { isSentryReportingEnabled, resolveSentryEnvironment } from "@/lib/sentry/reportingGate";
import { scrubBreadcrumbCredentials, scrubServerEvent } from "@/lib/sentry/scrubCredentials";
import { currentSiteMode } from "@/lib/hosting/siteMode";
import { allowOnlyHeartbeat, HEARTBEAT_FLUSH_MS, HEARTBEAT_MESSAGE, HEARTBEAT_SERVICE } from "@/lib/sentry/heartbeat";

// V7.319: the same environment gate as the browser (src/instrumentation-client.ts).
// Without it any server with a DSN sent, labelled `production`.
const sentryEnvironment = resolveSentryEnvironment(
  process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
  process.env.NODE_ENV,
);
const sentryEnabled = isSentryReportingEnabled({
  environment: sentryEnvironment,
  devOptIn: process.env.NEXT_PUBLIC_SENTRY_ENABLE_IN_DEV,
});

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // OLD-ITEM-LINKS-DOUBLED: a page's redirect leaves with one Location (src/lib/oneLocation.ts).
    const [{ ServerResponse }, { sendOneLocation }] = await Promise.all([import("node:http"), import("@/lib/oneLocation")]);
    sendOneLocation(ServerResponse.prototype);
    const sharedServer = currentSiteMode() === "shared" && process.env.NEXT_PHASE !== "phase-production-build";
    const beforeRegisterMs = performance.now();
    let secretsMs: number | undefined;
    let timing: typeof import("@/lib/serverTiming") | undefined;
    if (sharedServer) {
      // Site-server capacity T5 (S25): the sink for the handler wrapper's request records goes in
      // first, so a request that arrived before this hook ran still gets its line.
      timing = await import("@/lib/serverTiming");
      timing.installRequestTiming({ log: (line) => console.log(line), processStartWallMs: performance.timeOrigin });
      // Release E TPL-FLEET-CRED, site-server capacity T4b: the fleet credential and the edge secret
      // are read together before the server takes any request. A short, empty or unreadable fleet
      // credential stops the start; an unreadable edge secret does not (src/lib/hosting/serverStart.ts).
      const [{ loadFleetCredential }, { loadEdgeSecret }, { readStartSecrets }] = await Promise.all([
        import("@/lib/hosting/resolver"),
        import("@/lib/hosting/edgeSecret"),
        import("@/lib/hosting/serverStart"),
      ]);
      secretsMs = await readStartSecrets({
        loadFleetCredential,
        loadEdgeSecret,
        now: () => performance.now(),
        error: (line) => console.error(line),
        exit: (code) => process.exit(code),
      });
    }
    const sentryStarted = performance.now();
    const Sentry = await import("@sentry/nextjs");
    const client = Sentry.init({
      dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
      environment: sentryEnvironment,
      enabled: sentryEnabled,
      tracesSampleRate: 0,
      // SW-9 (hotfix 2026-11-13): logs on for ONE line, the heartbeat below;
      // `allowOnlyHeartbeat` drops every other Sentry Logs line
      // (src/lib/sentry/heartbeat.ts).
      enableLogs: true,
      beforeSendLog: allowOnlyHeartbeat,
      // Owner Q14 (next release 2026-11, plan 3.PII, T8): explicit. It stops
      // only the SDK's own IP; cookies and headers still arrive, so the hooks
      // delete them (src/lib/sentry/scrubCredentials.ts). Release A T-3
      // (F220, SW-A6): a server event keeps only the listed request headers.
      sendDefaultPii: false,
      beforeSend: scrubServerEvent,
      beforeSendTransaction: scrubServerEvent,
      beforeBreadcrumb: scrubBreadcrumbCredentials,
      // Open-backlog release 2026-11 (Sentry body leak): the SDK never reads
      // a request body. By default it wraps `req.on("data")`, which Next 16
      // reads every body with, and puts the body on every event of that
      // request, whatever `sendDefaultPii` says: on this site, a form-encoded
      // POST to a Node-rendered page (Next reads it as a possible server
      // action), on every capture the render makes; contact, booking and
      // checkout run on the edge runtime, which records no body. "none"
      // skips that wrapper entirely
      // (`@sentry/core` 10.75.3 `integrations/http/server-subscription.js`).
      // `disableIncomingRequestSpans: true` repeats the Next.js SDK's own
      // default for this integration, which this one replaces by name. The
      // hooks above delete `request.data` as well, for every runtime.
      integrations: [
        Sentry.httpIntegration({ disableIncomingRequestSpans: true, maxIncomingRequestBodySize: "none" }),
      ],
    });
    // SW-9: one `service.started` line per server process start, naming the
    // release this build reports (SW-10, next.config.ts). A `next build`
    // worker runs this hook too but sends nothing: the SDK's init does nothing
    // during the build phase (`@sentry/nextjs` `isBuild`), so there is no
    // client to send it.
    Sentry.logger.info(HEARTBEAT_MESSAGE, { service: HEARTBEAT_SERVICE, release: client?.getOptions().release });
    void Sentry.flush(HEARTBEAT_FLUSH_MS);
    // S25: one start line, numbers only.
    if (timing) {
      const sentryMs = performance.now() - sentryStarted;
      console.log(timing.startLine({ initMs: performance.now(), phases: { beforeRegisterMs, secretsMs, sentryMs } }));
    }
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    const Sentry = await import("@sentry/nextjs");
    Sentry.init({
      dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
      environment: sentryEnvironment,
      enabled: sentryEnabled,
      tracesSampleRate: 0,
      enableLogs: false,
      // Owner Q14 (next release 2026-11, plan 3.PII, T8): explicit. It stops
      // only the SDK's own IP; cookies and headers still arrive, so the hooks
      // delete them (src/lib/sentry/scrubCredentials.ts). Release A T-3
      // (F220, SW-A6): a server event keeps only the listed request headers.
      sendDefaultPii: false,
      beforeSend: scrubServerEvent,
      beforeSendTransaction: scrubServerEvent,
      beforeBreadcrumb: scrubBreadcrumbCredentials,
    });
  }
}
