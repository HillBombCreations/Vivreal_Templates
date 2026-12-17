/**
 * /mcp — JSON-RPC proxy for Site MCP tool calls.
 *
 * Forwards POST + body to VR_Client_API's `/sites/:siteId/mcp` using this
 * site's per-site API_KEY from Amplify env vars.
 *
 * The upstream handler implements MCP JSON-RPC methods: `initialize`,
 * `tools/list`, `tools/call`. Body is passed through verbatim.
 *
 * Rate limiting (60/min per IP + monthly tier cap) is enforced on the
 * VR_Client_API side via DynamoDB — see `SiteMcpRateLimitTable` and
 * `trackApiUsage`. We forward the originating IP so the upstream limiter
 * can scope correctly.
 *
 * Auth header is the raw API_KEY (no "Bearer" prefix); VR_Client_Auth
 * does exact-match.
 */
import { siteUpstreamHeaders } from '@/lib/hosting/siteUpstream';
import { NextRequest, NextResponse } from 'next/server';
import { currentSiteAndKey } from '@/lib/site/currentSite';
import { mcpGetAnswer } from '@/lib/mcpBrowserGet';

// Release E (hosting design 6.3): Node, so this route reads the one site resolver's keys (an edge route cannot).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// OPTIONS for CORS preflight from browser-side agent clients.
/**
 * A browser opening vivreal.io/mcp goes to the connect page; every other GET
 * (any customer site, any MCP client) is the protocol's 405. See
 * `src/lib/mcpBrowserGet.ts`.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  // T1: the site of this request (the one site context).
  const answer = mcpGetAnswer(request.headers.get('accept'), (await currentSiteAndKey()).siteId);
  return new NextResponse(null, { status: answer.status, headers: answer.headers });
}

export async function OPTIONS(): Promise<NextResponse> {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
    },
  });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  // T1: the site and key of this request (the one site context).
  const { siteId, apiKey } = await currentSiteAndKey();
  const clientApiUrl =
    process.env.NEXT_PUBLIC_CLIENT_API ?? 'https://client.vivreal.io';

  if (!apiKey || !siteId) {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32000, message: 'Site MCP not configured' },
      },
      { status: 503 }
    );
  }

  // Read body as text so we forward exactly what the client sent without
  // re-serializing (preserves JSON-RPC `id` types like strings vs. numbers).
  const body = await request.text();

  // TPL-F416-1 (release E, R-F416): the visitor's address from CloudFront-Viewer-Address only (never
  // the visitor-written x-forwarded-for or x-real-ip), with the visitor token, so the Client API's
  // per-visitor limit buckets the real visitor, not this shared server.
  const upstreamHeaders = await siteUpstreamHeaders(request);

  try {
    const upstream = await fetch(
      `${clientApiUrl}/sites/${encodeURIComponent(siteId)}/mcp`,
      {
        method: 'POST',
        headers: {
          Authorization: apiKey,
          'Content-Type': 'application/json',
          ...upstreamHeaders,
        },
        body,
        cache: 'no-store',
      }
    );

    const respText = await upstream.text();
    return new NextResponse(respText, {
      status: upstream.status,
      headers: {
        'Content-Type':
          upstream.headers.get('content-type') ?? 'application/json',
        'Access-Control-Allow-Origin': '*',
        // Surface upstream rate-limit headers so agents can back off correctly.
        ...(upstream.headers.get('retry-after')
          ? { 'Retry-After': upstream.headers.get('retry-after') as string }
          : {}),
      },
    });
  } catch {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32603, message: 'Failed to reach Site MCP upstream' },
      },
      { status: 502 }
    );
  }
}
