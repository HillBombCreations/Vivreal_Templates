/**
 * A parked host's holding page (R-SPIKE-SERVER T9; R-PARK 3.3), ported from vivreal-parking
 * `src/app/page.tsx` at 53ca803e: the business name as the heading, the business's accent, the
 * form, R-PARK 3.3's words unchanged.
 *
 * It renders from the resolver answer for its own host alone, never from a `Host` header. The
 * path's host is trusted only because a viewer can never reach `/pk/` (the gate answers a viewer
 * `/pk/` path 400; only the middleware's rewrite of a parked host's `GET /` arrives here), and the
 * resolver must still answer `parked` for it, else 404 (a promoted host never shows its holding
 * page). ISR with `revalidate = 30` (R-PARK 3.3's `s-maxage=30`); the resolver read is not a
 * request read, so the page stays cached.
 */
import type { CSSProperties } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ParkedSignupForm } from '@/components/Parked/SignupForm';
import { BUILT_WITH_HREF, BUILT_WITH_LABEL, HOLDING_HEADLINE, HOLDING_SUBLINE, pageDescription, pageTitle } from '@/lib/parked/copy';
import { getSpikeResolver } from '@/lib/spike/resolver';

export const revalidate = 30;

/** No host is built ahead: each renders on its first request (U-SS-4 a, F-R1-1). */
export function generateStaticParams(): Array<{ host: string }> {
  return [];
}

interface ParkedParams {
  params: Promise<{ host: string }>;
}

async function parkedIdentity(params: ParkedParams['params']) {
  const { host } = await params;
  const resolution = await getSpikeResolver().resolve(host);
  return resolution.kind === 'parked' && resolution.host === resolution.canonicalHost ? resolution : null;
}

export async function generateMetadata({ params }: ParkedParams): Promise<Metadata> {
  const parked = await parkedIdentity(params);
  if (!parked) return { robots: { index: false, follow: false } };
  return {
    title: pageTitle(parked.businessName),
    description: pageDescription(parked.businessName),
    // A placeholder is never the result a search engine keeps for this business.
    robots: { index: false, follow: false },
  };
}

export default async function ParkedPage({ params }: ParkedParams) {
  const parked = await parkedIdentity(params);
  if (!parked) notFound();

  // CSSProperties has no index signature for custom properties, so one is set through a cast. The
  // value is a hex colour, validated by the host map before it gets here.
  const accentStyle = { '--accent': parked.accent } as CSSProperties;

  return (
    <main className="page" style={accentStyle}>
      <div className="card">
        <h1 className="business">{parked.businessName}</h1>
        <p className="headline">{HOLDING_HEADLINE}</p>
        <p className="subline">{HOLDING_SUBLINE}</p>
        <ParkedSignupForm businessName={parked.businessName} />
      </div>

      <footer className="mark">
        <a href={BUILT_WITH_HREF} rel="noreferrer">
          {BUILT_WITH_LABEL}
        </a>
      </footer>
    </main>
  );
}
