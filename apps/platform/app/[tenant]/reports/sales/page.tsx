import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import {
  FilterProblem,
  PlaceLinks,
  ReadFailed,
  ReportSection,
} from "@/components/reports/bits";
import {
  CashCheckCard,
  CashOneDay,
  CashUnknownPlace,
} from "@/components/reports/cash-check";
import { CsvButton } from "@/components/reports/csv-button";
import { FilterNote, SalesFilterSheet } from "@/components/reports/filters";
import { PeriodBar, PeriodLine } from "@/components/reports/period-bar";
import { ReportPage } from "@/components/reports/report-page";
import { SalesFigures } from "@/components/reports/sales-figures";
import { SalesList } from "@/components/reports/sales-list";
import {
  getReportPeople,
  getReportPlaces,
  requireReports,
} from "@/lib/report-access";
import { parseReportQuery, reportHref } from "@/lib/report-query";
import {
  cashBox,
  chosenPlace,
  salesFilters,
  todayAt,
} from "@/lib/report-view";
import { salesCashCheck, salesRows, salesSummary } from "@/lib/sales-data";
import { resolvePeriod } from "@/lib/sales-period";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Reports");
  return { title: t("tabs.sales") };
}

/** Sales (docs plan of 23 Dec 2026, section 3): owners and managers. */
export default async function SalesPage({
  params,
  searchParams,
}: PageProps<"/[tenant]/reports/sales">) {
  const { tenant: slug } = await params;
  const { db, tenantId, timezone, currency } = await requireReports(slug);
  const query = parseReportQuery(await searchParams);
  const [t, tTeam, places, people] = await Promise.all([
    getTranslations("Reports"),
    getTranslations("Team"),
    getReportPlaces(tenantId),
    getReportPeople(tenantId),
  ]);
  const page = { slug, report: "sales", query, title: t("tabs.sales") } as const;

  if (query.problem)
    return (
      <ReportPage {...page}>
        <FilterProblem slug={slug} report="sales" />
      </ReportPage>
    );
  const place = places && chosenPlace(query, places);
  // Without the locations nobody knows which day "today" is there, nor
  // whether the one asked for is this shop's.
  if (!places || place === undefined)
    return (
      <ReportPage {...page}>
        <ReportSection id="sales-total" title={t("sales.total")}>
          <ReadFailed
            kind={places ? "not_found" : "failed"}
            heading="sales-total"
          />
        </ReportSection>
      </ReportPage>
    );

  const [today, earliest] = todayAt(place, places, timezone, new Date());
  const period = resolvePeriod(query.period, today, query, earliest);
  const bar = (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <PeriodBar
        slug={slug}
        report="sales"
        query={query}
        period={period}
        today={today}
      />
      <SalesFilterSheet
        slug={slug}
        query={query}
        places={places}
        people={people}
      />
    </div>
  );
  if ("problem" in period) return <ReportPage {...page}>{bar}</ReportPage>;

  const filters = salesFilters(period, query);
  const box = cashBox(query, period, places);
  const [summary, rows, check] = await Promise.all([
    salesSummary(db, tenantId, filters),
    salesRows(db, tenantId, filters, null, 50),
    box?.kind === "day"
      ? salesCashCheck(db, tenantId, box.place.id, period.from)
      : null,
  ]);
  const who = people?.find((p) => p.id === query.who);
  const on = [
    place?.name,
    query.method && t(`method.${query.method}`),
    query.who &&
      t("filters.recordedBy", {
        who: who ? who.name || tTeam("noName") : t("filters.someone"),
      }),
  ].filter((part) => typeof part === "string");

  const drawers = (current: string | null) => (
    <PlaceLinks
      label={t("cash.place")}
      places={places}
      current={current}
      href={(drawer) => reportHref(slug, "sales", query, { drawer })}
    />
  );
  return (
    <ReportPage {...page}>
      {bar}
      <PeriodLine period={period} />
      <FilterNote parts={on} method={query.method !== null} />
      <SalesFigures slug={slug} query={query} period={period} read={summary} />
      {box?.kind === "days" && <CashOneDay />}
      {box?.kind === "unknown" && (
        <CashUnknownPlace>{drawers(null)}</CashUnknownPlace>
      )}
      {box?.kind === "day" && check && (
        <CashCheckCard
          slug={slug}
          read={check}
          place={box.place.name}
          day={period.from}
        >
          {box.choose && drawers(box.place.id)}
        </CashCheckCard>
      )}
      <CsvButton
        // Another period is another file: nothing said carries over.
        key={JSON.stringify(filters)}
        href={reportHref(slug, "sales/export", query, {
          period: "own",
          from: period.from,
          to: period.to,
          drawer: null,
          page: 1,
        })}
      />
      <SalesList
        slug={slug}
        filters={filters}
        currency={currency}
        manyPlaces={places.length > 1 && !place}
        first={rows}
        totals={
          summary.kind === "ready"
            ? { kind: "ready", data: summary.data.totals }
            : summary
        }
      />
    </ReportPage>
  );
}
