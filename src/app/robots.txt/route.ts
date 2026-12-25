import { isFloorValue } from '@/lib/api/floor/floorValue';
import { getSiteData } from '@/lib/api/siteData';
import { buildRobotsPolicy } from '@/lib/seo/robotsPolicy';
import { ROBOTS_CACHE_CONTROL, ROBOTS_UNSTORED_CACHE_CONTROL, robotsText } from '@/lib/seo/robotsText';

// Release E (hosting design 6.3): a root route stays dynamic and reads its site from the request (the middleware's
// headers, through the one site context), never ISR: one server serves many sites at this path. The edge may keep the
// answer because its key holds the host.
export const dynamic = 'force-dynamic';

/**
 * Site-wide robots policy.
 *
 * The composition (including the demo gate and the `Sitemap:` directive) lives in `buildRobotsPolicy`, the text and
 * its lifetime in `robotsText.ts`: plain modules the test runner can call. A degraded read makes `buildRobotsPolicy`
 * throw; let it, so the route answers an uncached 5xx and never a 200 an edge would keep.
 */
export async function GET(): Promise<Response> {
  const siteData = await getSiteData();
  return new Response(robotsText(buildRobotsPolicy(siteData)), {
    headers: {
      'Content-Type': 'text/plain',
      'Cache-Control': isFloorValue(siteData) ? ROBOTS_UNSTORED_CACHE_CONTROL : ROBOTS_CACHE_CONTROL,
    },
  });
}
