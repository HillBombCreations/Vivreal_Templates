import { siteUpstreamHeaders } from "@/lib/hosting/siteUpstream";
import { NextRequest, NextResponse } from "next/server";
import { currentSiteAndKey } from "@/lib/site/currentSite";
import { handleBookingRoute } from "@/lib/booking/bookingProxy";

// Release E (hosting design 6.3): Node, so this route reads the one site resolver's keys (an edge route cannot).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/booking/request (owner ideas 2026-10-29, plan 3.4, T3). A thin call
 * site: every rule (size cap, field allowlist, honeypot, what reaches the
 * browser) is in lib/booking/bookingProxy.ts, where the tests reach it.
 */
export async function POST(request: NextRequest) {
  const answer = await handleBookingRoute(
    "request",
    request,
    {
      // T1: the site and key of the host this request came in on (the one site context).
      ...(await currentSiteAndKey()),
      clientApiUrl: process.env.NEXT_PUBLIC_CLIENT_API ?? "https://client.vivreal.io",
      upstreamHeaders: await siteUpstreamHeaders(request),
    },
    fetch,
  );
  return NextResponse.json(answer.body, { status: answer.status, headers: { "Cache-Control": "no-store" } });
}
