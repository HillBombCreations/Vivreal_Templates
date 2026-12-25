import type { Metadata } from "next";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import Navbar from "@/components/Navigation/Navbar";
import Footer from "@/components/Footer";
import PageMain from "@/components/PageMain";
import BookingClient from "@/components/Booking/BookingClient";
import SlugPage, { generateMetadata as slugMetadata } from "../[slug]/page";
import { enterSiteRoute, type SiteRouteParams } from "@/lib/site/siteRoute";
import { getSiteData } from "@/lib/api/siteData";
import { assertUpstreamHealthy, isDegradedSiteData } from "@/lib/api/siteData/degraded";
import {
  BOOK_SLUG,
  bookFormExtras,
  bookingDays,
  decideBookPage,
  effectiveMode,
  initialServiceId,
  serviceChoices,
  serviceIds,
  staffChoices,
  subsetServiceNames,
} from "@/lib/booking/bookPage";
import { resolveServiceNames } from "@/lib/booking/serviceNames";

/**
 * `/book` (owner ideas 2026-10-29, plan 3.4, 3.11, D29, D62; T2 and T14).
 *
 * A FIXED route, so switching booking on needs no site write. Next matches it
 * before `[slug]`, which is why booking OFF hands an owner's own `book` page
 * to the `[slug]` render (`decideBookPage`): that page keeps serving at its
 * address exactly as it did before this route existed. With booking off and
 * no such page, 404, as before.
 *
 * Always dynamic (plan 3.8, "must stay dynamic"): whether booking is on is
 * decided per request by VR_Client_API's lever, and the form is per visitor.
 */
export const dynamic = "force-dynamic";

type Props = {
  params: Promise<SiteRouteParams>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

// T2: the owner's own `book` page renders under this site's params.
const bookParams = async (params: Promise<SiteRouteParams>) => ({ ...(await params), slug: BOOK_SLUG });

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  // T2: the site from the params first. Still per request (plan 3.8: booking is decided per request).
  await enterSiteRoute(params);
  await connection();
  const siteData = await getSiteData();
  if (isDegradedSiteData(siteData)) return {};
  const decision = decideBookPage(siteData);
  if (decision.kind === "owner-page") return slugMetadata({ params: bookParams(params), searchParams });
  const siteName = siteData?.businessInfo?.name || siteData?.name || "";
  if (decision.kind === "not-found") return { title: `Not Found | ${siteName}` };
  return { title: siteName ? `Book | ${siteName}` : "Book" };
}

export default async function BookPage({ params, searchParams }: Props) {
  // T2: the site from the params first. Still per request (plan 3.8: booking is decided per request).
  await enterSiteRoute(params);
  await connection();
  const siteData = await getSiteData();
  // A degraded read must never 404 a page that exists: 5xx, come back later.
  assertUpstreamHealthy(siteData);
  const decision = decideBookPage(siteData);
  if (decision.kind === "owner-page") return SlugPage({ params: bookParams(params), searchParams });
  if (decision.kind === "not-found") return notFound();

  const staff = staffChoices(siteData.booking);
  const ids = serviceIds(siteData.booking);
  // Both forms offer the shop's named services ("What for"); a request with
  // none named takes free text instead. N3: the names VR_Client_API sent come
  // first; only an id it did not name is looked up on the site's pages.
  const names = subsetServiceNames(siteData.booking);
  const unnamed = ids.filter((id) => !names.has(id));
  if (unnamed.length > 0) {
    for (const [id, name] of await resolveServiceNames(siteData, unnamed)) names.set(id, name);
  }
  const services = ids.length > 0 ? serviceChoices(ids, names) : [];
  // N3: the booking engine's own shop zone, so "today" is the shop's day
  // around midnight, and the shop's closed weekdays greyed.
  const timeZone = siteData.booking?.timeZone ?? siteData.timezone;
  const mode = effectiveMode(decision.mode, services);
  const query = (await searchParams) ?? {};
  const shopName = siteData?.businessInfo?.name || siteData?.name || "";
  const shopPhone = siteData?.businessInfo?.contactInfo?.phoneNumber?.trim() || undefined;
  // Release E, F932 and TPL-F52: the owner's note switch and the new-client status.
  const extras = bookFormExtras(siteData);

  return (
    <>
      <Navbar />
      <PageMain>
        <div className="mx-auto w-full max-w-xl px-4 py-10 sm:py-14">
          <BookingClient
            mode={mode}
            shopName={shopName}
            shopPhone={shopPhone}
            timeZone={timeZone}
            services={services}
            staff={staff}
            days={bookingDays(new Date(), timeZone, siteData.booking?.closedWeekdays)}
            initialServiceId={initialServiceId(query.service, services)}
            hideNote={extras.hideNote}
            availability={extras.availability}
            availabilitySite={extras.availabilitySite}
          />
        </div>
      </PageMain>
      <Footer />
    </>
  );
}
