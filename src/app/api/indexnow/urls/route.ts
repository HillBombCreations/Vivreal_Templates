/**
 * `POST /api/indexnow/urls`, the signed IndexNow snapshot for the EventHandler
 * worker (discovery batch 2.4). The answers are documented and decided in
 * `src/lib/indexnow/snapshot.ts`; this route only checks the signature, then
 * reads the site.
 *
 * Which signature, by the build's site mode (release E):
 *   - shared (every site on the shared server): the fleet signature over the
 *     host, the public path and a timestamp, with the fleet credential this
 *     server already holds (INDEXNOW-FLEET-SIGN, `src/lib/indexnow/fleetSignature.ts`).
 *     The old per-site signature is never accepted here: there is no per-site
 *     secret on a server that answers every site.
 *   - fixed (the two front-door builds, marketing and help): the old per-app
 *     signature with the app's own `REVALIDATE_WEBHOOK_SECRET`
 *     (INDEXNOW-FRONTDOORS-KEEP, `verifySnapshotRequest`). They hold no fleet credential.
 */
import { getSiteData } from '@/lib/api/siteData';
import { loadSitemapEntries } from '@/lib/seo/loadSitemapEntries';
import { snapshotAnswer, verifySnapshotRequest } from '@/lib/indexnow/snapshot';
import { FLEET_SIGNATURE_HEADER, FLEET_TIMESTAMP_HEADER, verifyFleetSnapshotRequest } from '@/lib/indexnow/fleetSignature';
import { loadFleetCredential } from '@/lib/hosting/resolver';
import { currentSiteMode } from '@/lib/hosting/siteMode';
import { readSiteHeaders } from '@/lib/site/siteContextCore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'private, no-store' };

type Auth = { ok: true } | { ok: false; reason: string };

/** The fleet credential, or null when this server cannot read one (refused, never logged). */
async function fleetCredential(): Promise<string | null> {
  try {
    return await loadFleetCredential();
  } catch {
    // A server that cannot read its credential refuses every snapshot (401), as with none set.
    return null;
  }
}

async function sharedAuth(request: Request): Promise<Auth> {
  return verifyFleetSnapshotRequest({
    host: readSiteHeaders(request.headers)?.host ?? null,
    timestamp: request.headers.get(FLEET_TIMESTAMP_HEADER),
    signature: request.headers.get(FLEET_SIGNATURE_HEADER),
    credential: await fleetCredential(),
    now: Date.now(),
  });
}

async function frontDoorAuth(request: Request): Promise<Auth> {
  return verifySnapshotRequest({
    rawBody: await request.text(),
    signature: request.headers.get('x-vivreal-signature'),
    secret: process.env.REVALIDATE_WEBHOOK_SECRET,
    now: Date.now(),
  });
}

export async function POST(request: Request): Promise<Response> {
  const auth = currentSiteMode() === 'fixed' ? await frontDoorAuth(request) : await sharedAuth(request);
  if (!auth.ok) return Response.json({ error: auth.reason }, { status: 401, headers: NO_STORE });

  const { status, body } = await snapshotAnswer(await getSiteData(), loadSitemapEntries);
  return Response.json(body, { status, headers: NO_STORE });
}
