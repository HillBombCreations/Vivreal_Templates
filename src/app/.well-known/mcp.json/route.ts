/**
 * .well-known/mcp.json — MCP descriptor proxy for the customer site.
 *
 * Forwards GET to VR_Client_API's `/sites/:siteId/.well-known/mcp.json`
 * using this site's per-site API_KEY from Amplify env vars.
 *
 * Agents discover this server via `https://<customer-domain>/.well-known/mcp.json`.
 * The key goes to VR_Client_API only, and the visitor never gets it: the descriptor
 * that comes back holds the server's name and versions, the site's public details and
 * its list of tools (VR_Client_API `src/api/site/mcpDescriptor.js`), and no key.
 *
 * Auth header sent to VR_Client_API must be the RAW API_KEY (no "Bearer" prefix);
 * VR_Client_Auth does exact-match lookup against `groups.apiKey`.
 *
 * Routed through `fetchWithReconnect` since 2026-10-04 (idle-dead-socket
 * research): one of four GETs that bypassed the shared reconnect helper, so a
 * dead pooled socket on the first request after idle failed outright instead
 * of retrying on a fresh connection.
 */
import { NextResponse } from 'next/server';
import { currentSiteAndKey } from '@/lib/site/currentSite';
import { DEFAULT_BACKOFF_MS, fetchWithReconnect } from '@/lib/api/fetchWithReconnect';
import { DEMO_ROBOTS_HEADER, DEMO_ROBOTS_VALUE, edgeRouteIsDemo } from '@/lib/seo/demoRobotsHeader';

// Release E (hosting design 6.3): Node, so this route reads the one site resolver's keys (an edge route cannot).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<NextResponse> {
  // T1: the site and key of this request (the one site context).
  const current = await currentSiteAndKey();
  const { siteId, apiKey } = current;
  const clientApiUrl =
    process.env.NEXT_PUBLIC_CLIENT_API ?? 'https://client.vivreal.io';

  if (!apiKey || !siteId) {
    return NextResponse.json(
      { error: 'Site MCP not configured' },
      { status: 503 }
    );
  }

  try {
    const upstream = await fetchWithReconnect(
      `${clientApiUrl}/sites/${encodeURIComponent(siteId)}/.well-known/mcp.json`,
      {
        method: 'GET',
        headers: {
          Authorization: apiKey,
          Accept: 'application/json',
        },
        cache: 'no-store',
      },
      { label: 'mcpJsonProxy', backoffMs: DEFAULT_BACKOFF_MS },
    );

    const [body, isDemo] = await Promise.all([upstream.text(), edgeRouteIsDemo(current)]);
    return new NextResponse(body, {
      status: upstream.status,
      headers: {
        'Content-Type':
          upstream.headers.get('content-type') ?? 'application/json',
        // Allow agents on other origins to consume the descriptor.
        'Access-Control-Allow-Origin': '*',
        // Cache briefly at the edge — the descriptor is derived from
        // SiteData and changes infrequently. Agents that need fresh state
        // can re-fetch.
        'Cache-Control': 'public, max-age=60, s-maxage=60',
        // Discovery batch 3.4, route layer: noindex on a demo even when
        // middleware's edge map was cold. See demoRobotsHeader.ts.
        ...(isDemo ? { [DEMO_ROBOTS_HEADER]: DEMO_ROBOTS_VALUE } : {}),
      },
    });
  } catch {
    return NextResponse.json(
      { error: 'Failed to fetch MCP descriptor' },
      { status: 502 }
    );
  }
}
