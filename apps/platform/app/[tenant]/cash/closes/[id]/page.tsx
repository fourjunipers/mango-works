import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { BackLink } from "@/components/back-link";
import { CloseDetail } from "@/components/cash/past-closes";
import { PageHeader } from "@/components/page";
import { getClose, getPeople } from "@/lib/cash-data";
import { cashPage } from "@/lib/cash-place";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Cash.past");
  return { title: t("title") };
}

/** One past close: its saved figures and every item it counted. */
export default async function PastClosePage({
  params,
}: PageProps<"/[tenant]/cash/closes/[id]">) {
  const { tenant: slug, id } = await params;
  const { membership, places } = await cashPage(slug, null);
  if (!UUID.test(id)) notFound();
  const tenantId = membership.tenant.id;
  const [t, locale, people, read] = await Promise.all([
    getTranslations("Cash.past"),
    getLocale(),
    getPeople(tenantId),
    getClose(tenantId, id),
  ]);
  if (!read) notFound();
  const { close, rows, details } = read;
  const day = new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(`${close.business_date}T00:00:00Z`));
  return (
    <>
      <BackLink
        href={`/${slug}/cash/closes?place=${close.location_id}`}
        label={t("title")}
      />
      <PageHeader
        title={t("detailTitle", { day })}
        intro={
          places.length > 1
            ? places.find((p) => p.id === close.location_id)?.name
            : undefined
        }
      />
      <CloseDetail
        slug={slug}
        close={close}
        rows={rows}
        details={details}
        people={people}
      />
    </>
  );
}
