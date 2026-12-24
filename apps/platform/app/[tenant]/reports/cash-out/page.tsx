import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import {
  FilterProblem,
  PlaceLinks,
  ReadFailed,
  ReportSection,
} from "@/components/reports/bits";
import { CashOutView } from "@/components/reports/cash-out-view";
import { FilterNote } from "@/components/reports/filters";
import { PeriodBar, PeriodLine } from "@/components/reports/period-bar";
import { ReportPage } from "@/components/reports/report-page";
import { getReportPlaces, requireReports } from "@/lib/report-access";
import { parseReportQuery, reportHref } from "@/lib/report-query";
import { chosenPlace, todayAt } from "@/lib/report-view";
import { cashOutByKind } from "@/lib/sales-data";
import { resolvePeriod } from "@/lib/sales-period";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Reports");
  return { title: t("tabs.cash-out") };
}

/** Cash paid out by kind (sales plan, section 4): owners and managers. */
export default async function CashOutPage({
  params,
  searchParams,
}: PageProps<"/[tenant]/reports/cash-out">) {
  const { tenant: slug } = await params;
  const { db, tenantId, timezone } = await requireReports(slug);
  const query = parseReportQuery(await searchParams);
  const [t, places] = await Promise.all([
    getTranslations("Reports"),
    getReportPlaces(tenantId),
  ]);
  const page = {
    slug,
    report: "cash-out",
    query,
    title: t("cashOut.title"),
    intro: t("cashOut.intro"),
  } as const;

  if (query.problem)
    return (
      <ReportPage {...page}>
        <FilterProblem slug={slug} report="cash-out" />
      </ReportPage>
    );
  const place = places && chosenPlace(query, places);
  if (!places || place === undefined)
    return (
      <ReportPage {...page}>
        <ReportSection id="cash-out-total" title={t("cashOut.total")}>
          <ReadFailed
            kind={places ? "not_found" : "failed"}
            heading="cash-out-total"
          />
        </ReportSection>
      </ReportPage>
    );
  const [today, earliest] = todayAt(place, places, timezone, new Date());
  const period = resolvePeriod(query.period, today, query, earliest);
  const bar = (
    <>
      <PeriodBar
        slug={slug}
        report="cash-out"
        query={query}
        period={period}
        today={today}
      />
      <PlaceLinks
        label={t("filters.place")}
        all={t("filters.anyPlace")}
        places={places}
        current={query.place}
        href={(id) => reportHref(slug, "cash-out", query, { place: id })}
      />
    </>
  );
  if ("problem" in period) return <ReportPage {...page}>{bar}</ReportPage>;
  const read = await cashOutByKind(db, tenantId, {
    from: period.from,
    to: period.to,
    ...(place && { location_id: place.id }),
  });
  return (
    <ReportPage {...page}>
      {bar}
      <PeriodLine period={period} />
      <FilterNote parts={place ? [place.name] : []} whole="shop" />
      <CashOutView slug={slug} query={query} period={period} read={read} />
    </ReportPage>
  );
}
