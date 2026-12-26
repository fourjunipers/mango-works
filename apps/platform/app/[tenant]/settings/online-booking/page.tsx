import type { Metadata } from "next";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { siteAddress } from "@mango/db/site-address";
import { PageHeader } from "@/components/page";
import { requireArea } from "@/lib/access";
import { bookingPageConfig } from "@/lib/booking-page-config";
import { getOnlineBooking } from "@/lib/online-booking-data";
import { OnlineBookingForm } from "./online-booking-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Settings.onlineBooking");
  return { title: t("title") };
}

/** The shop's page as a customer types it. The site's own setting first. */
async function pageAddress(slug: string): Promise<string> {
  try {
    return `${siteAddress()}/book/${slug}`;
  } catch {
    // Our own computer, where the setting may be missing.
    const host = (await headers()).get("host") ?? "localhost";
    return `${/^(localhost|127\.)/.test(host) ? "http" : "https"}://${host}/book/${slug}`;
  }
}

/** Settings › Online booking: the shop's own page, /book/<shop>. Owner and manager. */
export default async function OnlineBookingPage({
  params,
}: PageProps<"/[tenant]/settings/online-booking">) {
  const { tenant: slug } = await params;
  const { membership } = await requireArea(slug, "settings");
  const [t, settings, address] = await Promise.all([
    getTranslations("Settings.onlineBooking"),
    getOnlineBooking(membership.tenant.id),
    pageAddress(slug),
  ]);
  return (
    <>
      <PageHeader title={t("title")} intro={t("intro")} />
      <OnlineBookingForm
        slug={slug}
        address={address}
        open={bookingPageConfig() !== null}
        settings={settings}
      />
    </>
  );
}
