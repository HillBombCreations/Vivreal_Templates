import { NextRequest, NextResponse } from "next/server";
import { revalidatePath, revalidateTag } from "next/cache";
import { HARD_INVALIDATION } from "@/lib/cacheInvalidation";
import { purgesWholeSite, tagsForEvent } from "@/lib/revalidateTags";
import { markSiteVersionProbeDue } from "@/lib/api/siteData/siteVersionFence";
import { currentSiteId } from "@/lib/site/currentSite";
import crypto from "node:crypto";

// MUST be the Node.js runtime, not edge: revalidateTag drives the Next.js Data
// Cache and we use node:crypto timingSafeEqual for constant-time signature
// comparison.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/revalidate — on-change cache invalidation for THIS customer site.
 *
 * Consumes the existing Vivreal webhook system. When content is published/edited
 * in the portal, VR_CMS_API emits a webhook event (content.*, collection.*,
 * integration.*) and VR_Secure_API's webhookDelivery Lambda POSTs it here,
 * HMAC-signed with this site's webhook subscription secret. We verify the
 * signature, derive the affected cache tag(s), and call revalidateTag so the
 * next render re-fetches fresh data instead of waiting for the time-TTL backstop.
 *
 * Signature contract (must match VR_Secure_API/src/webhookDelivery/services/deliver.js):
 *   header  X-Vivreal-Signature: sha256=<hex(HMAC_SHA256(secret, rawBody))>
 *   header  X-Vivreal-Event:     <event type>
 *   body    { id, event, timestamp, data }
 *
 * INERT until REVALIDATE_WEBHOOK_SECRET is provisioned as an Amplify env var
 * (the same secret stored on the webhook subscription). With no secret set, the
 * route fails closed (401) and never invalidates — safe to ship ahead of the
 * backend wiring.
 *
 * Tag scheme (paired with clientFetchCached `tags`):
 *   site:<SITE_ID>          — site chrome (siteDetails / theme / nav / footer)
 *   collection:<refID>      — a specific collection's content
 *   integration:<type>      — a specific integration's objects (e.g. stripe)
 */


interface WebhookBody {
  id?: string;
  event?: string;
  timestamp?: string;
  data?: Record<string, unknown>;
}

/** Constant-time compare of two hex signatures of equal expected length. */
function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  if (ab.length === 0 || ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

export async function POST(request: NextRequest) {
  const secret = process.env.REVALIDATE_WEBHOOK_SECRET;
  if (!secret) {
    // Fail closed: not yet provisioned. Never invalidate without verification.
    return NextResponse.json({ revalidated: false, error: "Not configured" }, { status: 401 });
  }

  const rawBody = await request.text();

  const header = request.headers.get("x-vivreal-signature") || "";
  const provided = header.startsWith("sha256=") ? header.slice("sha256=".length) : header;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");

  if (!safeEqualHex(provided, expected)) {
    return NextResponse.json({ revalidated: false, error: "Invalid signature" }, { status: 401 });
  }

  let body: WebhookBody;
  try {
    body = JSON.parse(rawBody) as WebhookBody;
  } catch {
    return NextResponse.json({ revalidated: false, error: "Invalid body" }, { status: 400 });
  }

  const event = typeof body.event === "string" ? body.event : "";
  if (!event) {
    return NextResponse.json({ revalidated: false, error: "Missing event" }, { status: 400 });
  }

  // T1: the site this request was resolved to (the middleware's headers), never a process value.
  const siteId = await currentSiteId();
  const tags = tagsForEvent(event, body.data, siteId);
  for (const tag of tags) {
    // HARD_INVALIDATION ({ expire: 0 }) drops the entry outright. The previous
    // 'max' profile was stale-while-revalidate, which left the customer's own
    // edit invisible for one more render on this instance. See
    // src/lib/cacheInvalidation.ts for the manifest-level difference.
    revalidateTag(tag, HARD_INVALIDATION);
  }
  // A prerendered page is not always written with the data tags its reads
  // carry, so the tag purge alone could miss it; its path tag never is. See
  // purgesWholeSite in lib/revalidateTags.ts.
  if (purgesWholeSite(tags)) revalidatePath("/", "layout");
  // RW-4, design step 8 (G5): a site save makes this instance's next FULL
  // render probe first, even inside the probe interval. Only marked, never
  // awaited: delivery gives this request 5 s, and 10 failures in a row disable
  // the subscription.
  if (event.startsWith("site.")) markSiteVersionProbeDue(siteId);

  return NextResponse.json({ revalidated: true, event, tags, now: Date.now() });
}
