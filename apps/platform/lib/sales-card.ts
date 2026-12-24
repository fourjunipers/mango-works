import { parseReportQuery, reportHref } from "./report-query";
import { salesFilters, todayAt, type ReportPlace } from "./report-view";
import {
  salesSummary,
  type Read,
  type ReportDb,
  type SalesSummary,
} from "./sales-data";
import { resolvePeriod } from "./sales-period";

/** The periods on the Dashboard. Each leads to the Sales page with it. */
export const cardPeriods = ["today", "month"] as const;
export type CardPeriod = (typeof cardPeriods)[number];

const asked = (period: CardPeriod) => parseReportQuery({ period });
export const cardHref = (slug: string, period: CardPeriod) =>
  reportHref(slug, "sales", asked(period));

export type CardSales = {
  period: CardPeriod;
  /** Its last day: today at the default location. */
  today: string;
  read: Read<SalesSummary>;
};

/**
 * The Dashboard's sales, each asked for exactly as the page it leads to asks
 * (sales plan, section 5, "No figure in two places"): the same days, every
 * location, no filter, salesSummary(). Without the locations nobody knows
 * which day it is there, so nothing is asked.
 */
export function cardSales(
  db: ReportDb,
  tenantId: string,
  timezone: string,
  places: ReportPlace[] | null,
  now: Date,
): Promise<CardSales[]> {
  const [today, earliest] = todayAt(null, places ?? [], timezone, now);
  return Promise.all(
    cardPeriods.map(async (choice): Promise<CardSales> => {
      const query = asked(choice);
      const period = resolvePeriod(query.period, today, query, earliest);
      if (!places || "problem" in period)
        return { period: choice, today, read: { kind: "failed" } };
      return {
        period: choice,
        today,
        read: await salesSummary(db, tenantId, salesFilters(period, query)),
      };
    }),
  );
}
