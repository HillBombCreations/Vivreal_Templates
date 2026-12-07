import { NextResponse } from "next/server";
import { currentSiteAndKey } from "@/lib/site/currentSite";
import { subscribeUser } from "@/lib/api/subscribe";
import { SUBSCRIBE_REJECTED_MESSAGE, buildSubscribeRejectionCapture } from "@/lib/api/errorCapture";
import { createCaptureThrottle } from "@/lib/api/captureThrottle";
import { captureWithoutRequestPayload } from "@/lib/api/scrubbedCapture";
import { mergeAttributionFields } from "@/lib/leadAttribution";
import { isValidEmail } from "@/lib/emailShape";
import { parkedSignupResponse } from "@/lib/parked/signup";
import { PARKED_HOST_HEADER } from "@/lib/spike/gate";

/**
 * Sanitize optional extra subscriber attributes (e.g. the footer newsletter's
 * { location } select): a flat object, string values only, small and capped —
 * anything else is dropped silently (the email subscription still succeeds).
 */
function sanitizeFields(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== "string") continue;
    if (key === "email" || key === "collectionId" || key === "type") continue;
    if (key.length > 40 || value.length > 200) continue;
    out[key] = value;
    if (++count >= 8) break;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * At most one Sentry capture per process per 5 minutes for each kind of
 * refused sign-up (stage and upstream status), the same throttle the contact
 * route uses. Module scope so it outlives a request.
 */
const SUBSCRIBE_REJECTION_CAPTURES = createCaptureThrottle();

/**
 * Tell Sentry a sign-up was refused, by stage and status only, flushed before
 * the caller responds. Never the address: the shared helper strips the
 * request body and the console breadcrumbs the SDK would otherwise attach.
 */
async function reportRejection(details: {
  stage: "missing-collection" | "upstream-rejected";
  upstreamStatus?: number;
}): Promise<void> {
  const gate = SUBSCRIBE_REJECTION_CAPTURES.take(`${details.stage}:${details.upstreamStatus ?? ""}`);
  if (!gate.capture) return;
  await captureWithoutRequestPayload(
    SUBSCRIBE_REJECTED_MESSAGE,
    buildSubscribeRejectionCapture({ ...details, siteId: (await currentSiteAndKey()).siteId, suppressed: gate.suppressed }),
  );
}

export async function POST(req: Request) {
  // R-SPIKE-SERVER T9 (R-PARK 3.4): a parked host's signup. The marker is set by the middleware
  // alone, after deleting any incoming copy, and only for a parked entry; every other host keeps
  // the site's own subscribe below and never reaches the parked queue.
  const parkedHost = req.headers.get(PARKED_HOST_HEADER);
  if (parkedHost !== null) return parkedSignupResponse(req, parkedHost);
  try {
    const { email, collectionId, fields } = await req.json();

    // The earliest point at which we can refuse an address, and the only one
    // this site controls. `isValidEmail` is the same rule VR_Client_API applies
    // at the write boundary (src/shared/contactGuards.js EMAIL_SHAPE); see
    // src/lib/emailShape.ts for why it is stated in both places.
    // Not reported: a visitor can correct it, and it is mostly bot noise.
    if (!isValidEmail(email)) {
      return NextResponse.json(
        { success: false, message: "Invalid email." },
        { status: 400 }
      );
    }

    // Forward exactly what was validated. Upstream trims and lowercases too, so
    // this changes no stored byte; it removes the gap where the value we
    // checked and the value we sent could differ.
    const address = email.trim();

    if (!collectionId) {
      // The current client refuses before posting, so only a stale or broken
      // one reaches this, and every sign-up from it is lost.
      await reportRejection({ stage: "missing-collection" });
      return NextResponse.json(
        { success: false, message: "Missing collectionId." },
        { status: 400 }
      );
    }

    // C4 — fold the visitor's FIRST touch into the subscriber record, read
    // SERVER-SIDE from the `vr_attr` cookie on this same-origin POST. This is
    // the choke point every email-capture surface funnels through (hero inline,
    // footer newsletter, exit-intent popup), so one merge here attributes all
    // of them with no renderer change and nothing the client can spoof.
    //
    // Applied AFTER sanitizeFields() on purpose: the 8-key cap there bounds
    // CLIENT-supplied attributes, and these seven are server-derived. The merge
    // never clobbers a submitted key of the same name, and returns the original
    // reference untouched when no cookie is present — so a request without
    // `vr_attr` (i.e. every customer site in the fleet, where the cookie does
    // not exist) produces a byte-identical payload to today's.
    const cookieHeader = req.headers.get("cookie");
    const attributedFields = mergeAttributionFields(sanitizeFields(fields), cookieHeader, (await currentSiteAndKey()).siteId);

    const result = await subscribeUser(address, collectionId, attributedFields);
    if (!result.ok) {
      await reportRejection({ stage: "upstream-rejected", upstreamStatus: result.status });
      return NextResponse.json(
        { success: false, message: "Subscribe failed." },
        { status: 500 }
      );
    }

    return NextResponse.json({ success: true }, { status: 200 });
  } catch (err) {
    console.error("[POST /api/subscribe] Error:", err);
    return NextResponse.json(
      { success: false, message: "Server error." },
      { status: 500 }
    );
  }
}
