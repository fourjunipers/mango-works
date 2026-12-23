import Link from "next/link";
import { useTranslations } from "next-intl";
import { reportHref, type ReportQuery } from "@/lib/report-query";
import type { CashOut, Read } from "@/lib/sales-data";
import type { SalesPeriod } from "@/lib/sales-period";
import { Figure, ReadFailed, ReportSection, useReportText } from "./bits";

const HEADING = "cash-out-total";
/** cash_expenses' own kinds. One the app does not know yet is shown as it is. */
const kinds = ["fuel", "parts", "supplies", "repair", "delivery", "other"] as const;

/** Cash paid out of the drawer, by kind and by day (sales plan, section 4). */
export function CashOutView({
  slug,
  query,
  period,
  read,
}: {
  slug: string;
  query: ReportQuery;
  period: SalesPeriod;
  read: Read<CashOut>;
}) {
  const t = useTranslations("Reports.cashOut");
  const { money, fullDay } = useReportText();
  if (read.kind !== "ready")
    return (
      <ReportSection id={HEADING} title={t("total")}>
        <ReadFailed kind={read.kind} heading={HEADING} />
      </ReportSection>
    );
  const { data } = read;
  const amount = (minor: number) => money(minor, data.currency);
  const kindName = (kind: string) => {
    const known = kinds.find((k) => k === kind);
    return known ? t(`kind.${known}`) : `${t("kind.unknown")} (${kind})`;
  };
  const days = [...data.by_day].sort((a, b) => (a.day < b.day ? 1 : -1));
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <div className="grid min-w-0 gap-4">
        <ReportSection id={HEADING} title={t("total")}>
          <p
            className="text-3xl font-semibold tracking-tight tabular-nums"
            data-testid="cash-out-amount"
          >
            {amount(data.total)}
          </p>{" "}
          <p className="mt-1 text-sm text-muted-foreground">
            {data.count === 0 ? t("none") : t("count", { count: data.count })}
          </p>{" "}
          <p className="mt-2 text-sm text-muted-foreground">{t("note")}</p>
        </ReportSection>{" "}
        <ReportSection id="cash-out-kinds" title={t("byKind")}>
          <div className="divide-y">
            {data.by_kind.map((row) => (
              <Figure
                key={row.kind}
                muted={row.count === 0}
                label={
                  <>
                    {kindName(row.kind)}{" "}
                    <span className="text-sm text-muted-foreground">
                      {t("count", { count: row.count })}
                    </span>
                  </>
                }
                value={amount(row.amount)}
              />
            ))}
          </div>
        </ReportSection>
      </div>{" "}
      {period.from !== period.to && days.length > 0 && (
        <ReportSection id="cash-out-days" title={t("byDay")}>
          <ul className="divide-y">
            {days.map((row) => (
              <li key={row.day}>
                <Link
                  href={reportHref(slug, "cash-out", query, {
                    period: "own",
                    from: row.day,
                    to: row.day,
                  })}
                  className="-mx-2 flex min-h-11 items-center justify-between gap-3 rounded-md px-2 py-2 hover:bg-muted/50"
                >
                  <span className="min-w-0">
                    {fullDay(row.day)}{" "}
                    <span className="text-sm text-muted-foreground">
                      {t("count", { count: row.count })}
                    </span>
                  </span>{" "}
                  <span className="shrink-0 tabular-nums">
                    {amount(row.amount)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </ReportSection>
      )}
    </div>
  );
}
