import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { CashToday } from "@/components/cash/cash-today";
import { PlacePicker } from "@/components/cash/place-picker";
import { PageHeader } from "@/components/page";
import { RefreshButton } from "@/components/refresh-button";
import {
  getDetails,
  getPeople,
  getPreview,
  getVoidedToday,
} from "@/lib/cash-data";
import { cashPage } from "@/lib/cash-place";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Cash");
  return { title: t("title") };
}

/** The cash drawer today (SPEC › Daily close): owners, managers and staff. */
export default async function CashPage({
  params,
  searchParams,
}: PageProps<"/[tenant]/cash">) {
  const [{ tenant: slug }, query] = await Promise.all([params, searchParams]);
  const { user, membership, places, place } = await cashPage(slug, query.place);
  const tenantId = membership.tenant.id;
  const t = await getTranslations("Cash");
  const read = place
    ? await getPreview(tenantId, place.id)
    : ({ kind: "failed" } as const);
  const ready = read.kind === "ready" ? read.preview : null;
  const [people, details, voided] =
    ready && place
      ? await Promise.all([
          getPeople(tenantId),
          getDetails([...ready.rows, ...ready.dated_ahead]),
          getVoidedToday(tenantId, place.id, ready),
        ])
      : [[], {}, []];
  return (
    <>
      <PageHeader
        title={t("title")}
        intro={t("intro")}
        actions={<RefreshButton />}
      />
      {place && (
        <PlacePicker
          href={`/${slug}/cash`}
          places={places}
          current={place.id}
        />
      )}
      <CashToday
        // Another location is another drawer: nothing said carries over.
        key={place?.id}
        slug={slug}
        role={membership.role}
        me={user.id}
        people={people}
        place={place ?? { id: "", name: "" }}
        read={read}
        details={details}
        voided={voided}
      />
    </>
  );
}
