/**
 * /feeds/schedule.ics — public iCalendar (RFC 5545) subscribe feed proxy.
 *
 * Forwards GET to VR_Client_API's `/sites/:siteId/feeds/schedule.ics` using
 * this site's per-site API_KEY from Amplify env vars. The renderer's Schedule
 * page "Subscribe" button points a `webcal://<domain>/feeds/schedule.ics` URL
 * at this same-origin route, which injects the API key server-side.
 *
 * Caching: unlike the llms.txt proxy (no-store), a schedule feed is polled
 * forever by third-party calendar infra. We serve it through Next's Data Cache
 * with `next: { revalidate: 3600 }` (paired with the upstream's
 * Cache-Control: max-age=3600 and its trackApiUsage bypass) so repeated polls
 * are served from cache and don't hammer VR_Client_API + Mongo. The route
 * segment is therefore NOT `force-dynamic` (that would disable the data cache).
 *
 * Auth header is the raw API_KEY (no "Bearer" prefix).
 *
 * Routed through `fetchWithReconnect` since 2026-10-04 (idle-dead-socket
 * research): one of four GETs that bypassed the shared reconnect helper, so a
 * dead pooled socket on the first request after idle failed outright instead
 * of retrying on a fresh connection.
 */
import { NextResponse } from 'next/server';
import { currentEdgeSite, currentSiteAndKey } from '@/lib/site/currentSite';
import { DEFAULT_BACKOFF_MS, fetchWithReconnect } from '@/lib/api/fetchWithReconnect';
import { edgeRouteIsDemo, withDemoRobotsHeader } from '@/lib/seo/demoRobotsHeader';

// R-SPIKE-SERVER T13: Node, so this route reads the one spike resolver's cache (an edge route cannot).
export const runtime = 'nodejs';
// R-SPIKE-SERVER T3: dynamic, its site from the request (it was cached 3600 s for one site per app).
export const dynamic = 'force-dynamic';

const EMPTY_VCALENDAR = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Vivreal//Schedule Feed//EN',
  'CALSCALE:GREGORIAN',
  'METHOD:PUBLISH',
  'END:VCALENDAR',
  '',
].join('\r\n');

/**
 * Discovery batch 3.4, route layer: a demo's feed is noindex even when
 * middleware's edge map was cold (review 2026-10-23). See demoRobotsHeader.ts.
 */
export async function GET(): Promise<Response> {
  // T1: the site and key of this request (the one site context).
  const current = await currentSiteAndKey();
  const [feed, isDemo] = await Promise.all([scheduleFeed(current), edgeRouteIsDemo(await currentEdgeSite())]);
  return withDemoRobotsHeader(feed, isDemo);
}

async function scheduleFeed({ siteId, apiKey }: { siteId: string; apiKey: string }): Promise<NextResponse> {
  const clientApiUrl =
    process.env.NEXT_PUBLIC_CLIENT_API ?? 'https://client.vivreal.io';

  // Unconfigured site: return a valid EMPTY calendar (200) rather than an
  // error so a subscribed calendar client doesn't choke on a 5xx.
  if (!apiKey || !siteId) {
    return new NextResponse(EMPTY_VCALENDAR, {
      status: 200,
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Cache-Control': 'public, max-age=3600, s-maxage=3600',
      },
    });
  }

  try {
    const upstream = await fetchWithReconnect(
      `${clientApiUrl}/sites/${encodeURIComponent(siteId)}/feeds/schedule.ics`,
      {
        method: 'GET',
        headers: {
          Authorization: apiKey,
          Accept: 'text/calendar',
        },
        next: { revalidate: 3600 },
      },
      { label: 'scheduleIcsProxy', backoffMs: DEFAULT_BACKOFF_MS },
    );

    const body = await upstream.text();
    return new NextResponse(body, {
      status: upstream.status,
      headers: {
        'Content-Type':
          upstream.headers.get('content-type') ??
          'text/calendar; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control':
          upstream.headers.get('cache-control') ??
          'public, max-age=3600, s-maxage=3600',
      },
    });
  } catch {
    // On an upstream failure, still hand back a valid empty calendar so a
    // subscribed client degrades gracefully instead of erroring.
    return new NextResponse(EMPTY_VCALENDAR, {
      status: 200,
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Cache-Control': 'public, max-age=300, s-maxage=300',
      },
    });
  }
}
