import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import {
  FilterProblem,
  PlaceLinks,
  ReadFailed,
  ReportSection,
} from "@/components/reports/bits";
import { FilterNote } from "@/components/reports/filters";
import { OwedView } from "@/components/reports/owed-view";
import { ReportPage } from "@/components/reports/report-page";
import { getReportPlaces, requireReports } from "@/lib/report-access";
import { parseReportQuery, reportHref } from "@/lib/report-query";
import { chosenPlace } from "@/lib/report-view";
import { moneyOwed } from "@/lib/sales-data";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Reports");
  return { title: t("tabs.owed") };
}

/** Money owed (sales plan, section 4): owners and managers. */
export default async function OwedPage({
  params,
  searchParams,
}: PageProps<"/[tenant]/reports/owed">) {
  const { tenant: slug } = await params;
  const { db, tenantId, timezone } = await requireReports(slug);
  const query = parseReportQuery(await searchParams);
  const [t, places] = await Promise.all([
    getTranslations("Reports"),
    getReportPlaces(tenantId),
  ]);
  const page = {
    slug,
    report: "owed",
    query,
    title: t("owed.title"),
    intro: t("owed.intro"),
  } as const;

  if (query.problem)
    return (
      <ReportPage {...page}>
        <FilterProblem slug={slug} report="owed" />
      </ReportPage>
    );
  const place = places && chosenPlace(query, places);
  if (!places || place === undefined)
    return (
      <ReportPage {...page}>
        <ReportSection id="owed-total" title={t("owed.title")}>
          <ReadFailed
            kind={places ? "not_found" : "failed"}
            heading="owed-total"
          />
        </ReportSection>
      </ReportPage>
    );
  const read = await moneyOwed(db, tenantId, {
    page: query.page,
    page_size: 50,
    ...(place && { location_id: place.id }),
  });
  return (
    <ReportPage {...page}>
      <PlaceLinks
        label={t("filters.place")}
        all={t("filters.anyPlace")}
        places={places}
        current={query.place}
        href={(id) => reportHref(slug, "owed", query, { place: id, page: 1 })}
      />
      <FilterNote parts={place ? [place.name] : []} whole="shop" />
      <OwedView
        slug={slug}
        query={query}
        read={read}
        timezone={place?.timezone ?? timezone}
        manyPlaces={places.length > 1 && !place}
      />
    </ReportPage>
  );
}
