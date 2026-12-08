import { NextRequest, NextResponse } from 'next/server';
import { cookies, draftMode } from 'next/headers';
import {
  PREVIEW_ENABLE_REDIRECT_PARAM,
  PREVIEW_TOKEN_COOKIE,
  resolvePreviewRedirectTarget,
} from '@/lib/api/previewToken';
import { PREVIEW_COOKIE_PATH, PREVIEW_MARKER_COOKIE } from '@/lib/previewGuard';
import { sitePath } from '@/lib/sitePath';

// Same runtime as /api/preview/enable: `draftMode()` writes the bypass cookie.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/preview/disable (owner ideas 2026-10-29, T12, D48): end a preview.
 * Ends draft mode, deletes the preview token cookie and the backstop's marker
 * cookie, and sends the visitor to `?redirect=` (same-origin only, through the
 * enable route's own resolver; anything else lands on `/`). Never cached.
 */
export async function GET(request: NextRequest) {
  const target = resolvePreviewRedirectTarget(request.nextUrl.searchParams.get(PREVIEW_ENABLE_REDIRECT_PARAM));
  (await draftMode()).disable();
  const jar = await cookies();
  // Deleted under the path they were set on (F376 N2), or the browser keeps them.
  jar.delete({ name: PREVIEW_TOKEN_COOKIE, path: PREVIEW_COOKIE_PATH });
  jar.delete({ name: PREVIEW_MARKER_COOKIE, path: PREVIEW_COOKIE_PATH });
  return new NextResponse(null, {
    status: 307,
    headers: { Location: sitePath(target), 'Cache-Control': 'no-store' },
  });
}
