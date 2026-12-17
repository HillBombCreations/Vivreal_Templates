import { siteUpstreamHeaders } from "@/lib/hosting/siteUpstream";
import { NextRequest, NextResponse } from "next/server";
import { currentSiteAndKey } from "@/lib/site/currentSite";
import { redactSecrets, topLevelKeys } from "@/lib/log/redact";
import { checkoutRefusal, checkoutSiteId } from "@/lib/checkoutRequest";
import { forwardedCheckoutExtras } from "@/lib/cart/cartSettings";
import { getEdgeSiteMap } from "@/lib/edgeSiteMap";

// Release E (hosting design 6.3): Node, so this route reads the one site resolver's keys (an edge route cannot).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface CheckoutItem {
  price: string;
  quantity: number;
}

function isCheckoutItem(item: unknown): item is CheckoutItem {
  if (typeof item !== "object" || item === null) return false;
  const obj = item as Record<string, unknown>;
  return (
    typeof obj.price === "string" &&
    obj.price.length > 0 &&
    typeof obj.quantity === "number" &&
    obj.quantity > 0 &&
    Number.isInteger(obj.quantity)
  );
}

export async function POST(request: NextRequest) {
  // A malformed body used to throw here, OUTSIDE the try, so Next answered 500
  // with a stack for what is plainly a bad request. Read it defensively and
  // answer 400 (H37).
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "We could not read that request." },
      { status: 400 }
    );
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return NextResponse.json(
      { error: "We could not read that request." },
      { status: 400 }
    );
  }

  const { products, requiresShipping, code } = body as Record<string, unknown>;

  if (!Array.isArray(products) || products.length === 0) {
    return NextResponse.json(
      { error: "No products provided" },
      { status: 400 }
    );
  }

  if (!products.every(isCheckoutItem)) {
    return NextResponse.json(
      { error: "Invalid product format" },
      { status: 400 }
    );
  }

  // F165-G1-05 (release A T-7): the address a buyer returns to after paying is
  // this site's own, never one the request names. VR_Client_API builds the
  // provider's return addresses on `originUrl`, so a body's value used to send
  // a buyer, session id appended, wherever the caller chose. The body's
  // `originUrl` is no longer read at all. Three outcomes:
  //  - the site was read and has an address of its own (`durable`, never an
  //    Amplify build host): that address is forwarded;
  //  - the site was read and has none: no checkout starts, there is no
  //    address of the business's own to send a buyer to;
  //  - the site was NOT read (review B1): the edge map is this function's own
  //    copy, so the first checkout on an instance makes its own read, and a
  //    read that failed is not retried for 30 s. A checkout must not wait on
  //    that, so it is forwarded with NO `originUrl` and with `siteId`, and
  //    VR_Client_API (CL-S2, release A v2.22.0) builds the return address from
  //    that site itself. Without a `siteId` it could not find the site either,
  //    so then no checkout starts.
  // T1: the site and key of this request (the one site context); the edge map is that site's.
  const current = await currentSiteAndKey();
  const siteId = checkoutSiteId(current.siteId);
  const siteMap = await getEdgeSiteMap(current);
  const originUrl = siteMap?.origin;
  if (siteMap ? !originUrl : !siteId) {
    console.error(
      siteMap
        ? "[checkout] this site has no address of its own; checkout not started"
        : "[checkout] site details unavailable and no site id; checkout not started"
    );
    return NextResponse.json(checkoutRefusal(502, undefined), { status: 502 });
  }
  if (!siteMap) {
    console.warn("[checkout] site details unavailable; the return address is left to VR_Client_API by site id");
  }

  // Optional promo code — advisory only. The client charset is constrained here
  // to a sane bound; VR_Client_API RE-VALIDATES + applies it (never trusts the
  // client) before building the Stripe session (plan §1.3). A malformed value
  // is dropped rather than rejected so checkout still proceeds at full price.
  const normalizedCode =
    typeof code === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(code.trim())
      ? code.trim().toUpperCase()
      : undefined;

  // Forward to VR_Client_API — Stripe key is resolved server-side from group integrations
  const apiKey = current.apiKey;
  // Owner ideas T13/T15 (3.9, 3.10): the shopper's note and how the order is
  // fulfilled, re-checked here and forwarded only with a site id (VR_Client_API
  // reads the shop's rules off the site). Never a fee: the server decides it
  // (D57), and nothing here can carry one. Absent for a cart with no settings,
  // so its body stays byte-identical. See lib/cart/cartSettings.ts.
  const extras = forwardedCheckoutExtras(body, Boolean(siteId));
  const clientApiUrl =
    process.env.NEXT_PUBLIC_CLIENT_API ?? "https://client.vivreal.io";

  try {
    const upstreamUrl = `${clientApiUrl}/tenant/createCheckoutSession`;

    const res = await fetch(upstreamUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: apiKey ?? "",
        ...(await siteUpstreamHeaders(request)),
      },
      body: JSON.stringify({
        products,
        requiresShipping: Boolean(requiresShipping),
        // The site's own address, or no key at all when the site was not read (above).
        ...(originUrl ? { originUrl } : {}),
        // Only forward when present so no-code checkouts are byte-identical.
        ...(normalizedCode ? { code: normalizedCode } : {}),
        // QA-W2-4: names the checkout's business, logo and colour. Sent only
        // when it is a well-formed id; see lib/checkoutRequest.ts.
        ...(siteId ? { siteId } : {}),
        ...extras,
      }),
    });

    const text = await res.text();

    let data;
    try { data = JSON.parse(text); } catch { data = { raw: text }; }

    // H37: NEVER log this body. On success it carries the hosted checkout URL,
    // which is a BEARER CAPABILITY, not an identifier: anyone who can read the
    // log can open that shopper's checkout session. Log the status, whether a
    // key was configured, and the top-level field NAMES. Names are safe; values
    // are not, whatever the field happens to be called.
    console.log(
      "[checkout] upstream status:",
      res.status,
      "apiKey present:",
      !!apiKey,
      "fields:",
      topLevelKeys(data).join(",")
    );

    if (!res.ok) {
      // No `detail`: it echoed up to 200 bytes of the upstream body straight
      // into the browser, which is the same leak in the other direction and has
      // no consumer (the cart reads `error`). The delivery-quote route already
      // pins this rule for itself.
      // The upstream `error` is read only to tell a stock refusal apart, never
      // shown (lib/checkoutRequest.ts).
      // The ZIP is the one this checkout sent, already checked to five digits.
      return NextResponse.json(checkoutRefusal(res.status, data?.error, data, extras.fulfilment?.zip), { status: res.status });
    }

    // VR_Client_API returns { success, data: { url, sessionId } } or { data: "stripe_url" }
    // Resolve to a STRING only. The old chain fell through to `data.data`
    // itself when the envelope had no `url`, which handed the browser an object
    // where a URL belongs and left the shopper on a button that did nothing.
    const candidate = data?.data?.url ?? data?.data ?? data?.url;
    const url = typeof candidate === "string" ? candidate : "";

    if (!url.startsWith("https://")) {
      console.error(
        "[checkout] upstream returned no usable checkout URL; fields:",
        topLevelKeys(data).join(",")
      );
      return NextResponse.json(checkoutRefusal(502, undefined), { status: 502 });
    }

    return NextResponse.json({ url });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    // Redacted by SHAPE: a fetch failure message routinely quotes the URL it
    // was calling, and an upstream one can quote the response.
    console.error("[checkout] upstream request failed:", redactSecrets(message));
    return NextResponse.json(checkoutRefusal(502, undefined), { status: 502 });
  }
}
