/**
 * A parked host's holding page (release E PARK-TPL-2, R-PARK 3.3), ported from vivreal-parking
 * `src/app/page.tsx` at 53ca803e: the business name as the heading, the business's accent, the
 * form, R-PARK 3.3's words (VP-E-1's one fix on the consent line). An entry with no business name
 * renders the neutral page with no form, as the shipped page does.
 *
 * It renders from the resolver's held entry for its own host alone, never from a `Host` header.
 * The path's host is trusted only because a viewer can never reach `/pk/` (the gate answers a viewer
 * `/pk/` path 400; only the middleware's rewrite of a parked host's `GET /` arrives here), and the
 * resolver must still hold it as parked, else 404 (a promoted host never shows its holding page).
 * ISR with `revalidate = 30` (R-PARK 3.3's `s-maxage=30`).
 *
 * TPL-PARKED-STATIC: the read is `peekParked`, the held map alone, never `resolve`. For a promoted
 * host `resolve` reads the site version with a no-store fetch, which inside this render is a 500
 * "static to dynamic" (phase 0 part B2).
 */
import type { CSSProperties } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ParkedSignupForm } from '@/components/Parked/SignupForm';
import {
  BUILT_WITH_HREF,
  BUILT_WITH_LABEL,
  HOLDING_HEADLINE,
  HOLDING_SUBLINE,
  NEUTRAL_SUBLINE,
  pageDescription,
  pageTitle,
} from '@/lib/parked/copy';
import { parkedAccent } from '@/lib/parked/accent';
import { getSiteResolver } from '@/lib/hosting/resolver';

export const revalidate = 30;

/** No host is built ahead: each renders on its first request. */
export function generateStaticParams(): Array<{ host: string }> {
  return [];
}

interface ParkedParams {
  params: Promise<{ host: string }>;
}

async function parkedIdentity(params: ParkedParams['params']) {
  const { host } = await params;
  return getSiteResolver().peekParked(host);
}

export async function generateMetadata({ params }: ParkedParams): Promise<Metadata> {
  const parked = await parkedIdentity(params);
  // A placeholder is never the result a search engine keeps for this business.
  const robots = { index: false, follow: false };
  if (!parked) return { robots };
  return { title: pageTitle(parked.businessName), description: pageDescription(parked.businessName), robots };
}

export default async function ParkedPage({ params }: ParkedParams) {
  const parked = await parkedIdentity(params);
  if (!parked) notFound();

  // CSSProperties has no index signature for custom properties, so one is set through a cast. The
  // value is a hex colour, validated by the resolver answer's parser; absent, the stylesheet's own
  // default accent stands.
  const accentStyle = parkedAccent(parked.accent) as CSSProperties;

  return (
    // PARK-HQ-1's probe contract (hq health watcher `parkedProbe.js`): the holding page, and no other
    // page, carries `data-vivreal-parked` in its server-rendered HTML.
    <main className="page" style={accentStyle} data-vivreal-parked="true">
      <div className="card">
        {parked.businessName ? (
          <>
            <h1 className="business">{parked.businessName}</h1>
            <p className="headline">{HOLDING_HEADLINE}</p>
            <p className="subline">{HOLDING_SUBLINE}</p>
            <ParkedSignupForm businessName={parked.businessName} />
          </>
        ) : (
          <>
            <h1 className="headline">{HOLDING_HEADLINE}</h1>
            <p className="subline">{NEUTRAL_SUBLINE}</p>
          </>
        )}
      </div>

      <footer className="mark">
        <a href={BUILT_WITH_HREF} rel="noreferrer">
          {BUILT_WITH_LABEL}
        </a>
      </footer>
    </main>
  );
}
