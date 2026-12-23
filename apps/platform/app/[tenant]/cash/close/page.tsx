import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { BackLink } from "@/components/back-link";
import { CashToday } from "@/components/cash/cash-today";
import { CloseForm } from "@/components/cash/close-form";
import { PageHeader } from "@/components/page";
import { getPeople, getPreview } from "@/lib/cash-data";
import { cashPage } from "@/lib/cash-place";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Cash.actions");
  return { title: t("close") };
}

/** The count and the close of today, at one location. */
export default async function CloseDayPage({
  params,
  searchParams,
}: PageProps<"/[tenant]/cash/close">) {
  const [{ tenant: slug }, query] = await Promise.all([params, searchParams]);
  const { user, membership, places, place } = await cashPage(slug, query.place);
  const tenantId = membership.tenant.id;
  const [t, locale] = await Promise.all([getTranslations("Cash"), getLocale()]);
  const back = `/${slug}/cash${place ? `?place=${place.id}` : ""}`;
  const read = place
    ? await getPreview(tenantId, place.id)
    : ({ kind: "failed" } as const);
  if (!place || read.kind !== "ready")
    return (
      <>
        <BackLink href={back} label={t("title")} />
        <PageHeader title={t("actions.close")} />
        <CashToday
          slug={slug}
          role={membership.role}
          me={user.id}
          people={[]}
          place={place ?? { id: "", name: "" }}
          read={read}
          details={{}}
          voided={[]}
        />
      </>
    );
  const { preview } = read;
  const day = new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date(`${preview.today}T00:00:00Z`));
  return (
    <>
      <BackLink href={back} label={t("title")} />
      <PageHeader
        title={t("close.title", { day })}
        intro={places.length > 1 ? place.name : undefined}
      />
      {preview.closed_today ? (
        <p className="rounded-lg border bg-card p-4">
          {t("close.alreadyClosed")}
        </p>
      ) : (
        <CloseForm
          key={place.id}
          slug={slug}
          placeId={place.id}
          preview={preview}
          people={await getPeople(tenantId)}
        />
      )}
    </>
  );
}
