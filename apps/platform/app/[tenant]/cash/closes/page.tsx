import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { BackLink } from "@/components/back-link";
import { CloseList } from "@/components/cash/past-closes";
import { PlacePicker } from "@/components/cash/place-picker";
import { PageHeader } from "@/components/page";
import { getCloses, getPeople } from "@/lib/cash-data";
import { cashPage } from "@/lib/cash-place";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Cash.past");
  return { title: t("title") };
}

/** Past closes of one location, newest first, as they were saved. */
export default async function PastClosesPage({
  params,
  searchParams,
}: PageProps<"/[tenant]/cash/closes">) {
  const [{ tenant: slug }, query] = await Promise.all([params, searchParams]);
  const { membership, places, place } = await cashPage(slug, query.place);
  const tenantId = membership.tenant.id;
  const before =
    typeof query.before === "string" && !isNaN(Date.parse(query.before))
      ? query.before
      : null;
  const [t, people, read] = await Promise.all([
    getTranslations("Cash"),
    getPeople(tenantId),
    place ? getCloses(tenantId, place.id, before) : null,
  ]);
  return (
    <>
      <BackLink
        href={`/${slug}/cash${place ? `?place=${place.id}` : ""}`}
        label={t("title")}
      />
      <PageHeader title={t("past.title")} />
      {place && read ? (
        <>
          <PlacePicker
            href={`/${slug}/cash/closes`}
            places={places}
            current={place.id}
          />
          <CloseList
            slug={slug}
            placeId={place.id}
            closes={read.closes}
            older={read.older}
            paged={before !== null}
            people={people}
          />
        </>
      ) : (
        <p className="rounded-lg border bg-card p-4">{t("unavailable")}</p>
      )}
    </>
  );
}
