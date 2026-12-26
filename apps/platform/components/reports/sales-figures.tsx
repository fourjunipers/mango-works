import Link from "next/link";
import { useTranslations } from "next-intl";
import { changePercent } from "@/lib/report-format";
import { reportHref, type ReportQuery } from "@/lib/report-query";
import type { Read, SalesSummary } from "@/lib/sales-data";
import { dayCount, monthWithin, type SalesPeriod } from "@/lib/sales-period";
import { Figure, ReadFailed, ReportSection, useReportText } from "./bits";
import { useRange } from "./period-bar";

type Shown = {
  slug: string;
  query: ReportQuery;
  period: SalesPeriod;
  data: SalesSummary;
};

function Total({ period, data }: Pick<Shown, "period" | "data">) {
  const t = useTranslations("Reports");
  const { money, count, day, locale } = useReportText();
  const amount = (minor: number) => money(minor, data.currency);
  const { totals, compare, change } = data;
  const range = useRange()(period.compareFrom, period.compareTo);
  const percent = changePercent(change, compare.sales, locale);
  const moved =
    change > 0
      ? t("compare.plus", { amount: amount(change) })
      : amount(change);
  return (
    <ReportSection id="sales-total" title={t("sales.total")}>
      <p
        className="text-3xl font-semibold tracking-tight tabular-nums"
        data-testid="sales-total-amount"
      >
        {amount(totals.sales)}
      </p>{" "}
      <p className="mt-1 text-sm text-muted-foreground">{t("sales.help")}</p>
      <div className="mt-2 divide-y">
        <Figure label={t("sales.vat")} value={amount(totals.vat)} />{" "}
        <Figure
          label={t("sales.beforeVat")}
          value={amount(totals.before_vat)}
        />{" "}
        <Figure
          label={t("sales.ordersPaid")}
          value={count(totals.orders_paid)}
        />{" "}
        <div data-testid="sales-compare">
          <Figure
            label={t("compare.with", {
              range: period.compareNote
                ? t("period.withNote", {
                    range,
                    note: t(`compare.note.${period.compareNote}`, {
                      day: day(period.compareTo),
                    }),
                  })
                : range,
            })}
            value={amount(compare.sales)}
          />{" "}
          <Figure
            label={t("compare.change")}
            value={
              percent === null
                ? moved
                : t("compare.percent", {
                    amount: moved,
                    percent,
                  })
            }
          />
        </div>
      </div>
    </ReportSection>
  );
}

/** The method the page is filtered by: rows without one are not in `data`. */
type Filtered = { data: SalesSummary; method: ReportQuery["method"] };

function ByMethod({ data, method }: Filtered) {
  const t = useTranslations("Reports");
  const { money } = useReportText();
  const amount = (minor: number) => money(minor, data.currency);
  const { by_method, kept, bank, totals } = data;
  return (
    <ReportSection id="sales-methods" title={t("byMethod.title")}>
      <div className="divide-y">
        {by_method.length === 0 && (
          <p className="py-2 text-sm text-muted-foreground">
            {t("byMethod.none")}
          </p>
        )}
        {by_method.map((row) => (
          <Figure
            key={row.method}
            label={t(`method.${row.method ?? "none"}`)}
            value={amount(row.net)}
            sub={t(row.undone ? "byMethod.movedUndone" : "byMethod.moved", {
              received: amount(row.received),
              refunded: amount(row.refunded),
              undone: amount(row.undone),
            })}
          />
        ))}{" "}
        {(!method || method === "deposit") && (
          <Figure
            label={t("byMethod.fromDeposits")}
            value={amount(kept.from_deposits)}
          />
        )}{" "}
        {kept.from_holds !== 0 && (
          <Figure
            label={t("byMethod.fromHolds")}
            value={amount(kept.from_holds)}
          />
        )}{" "}
        {/* The bank's rows have no method: nobody knows this line then. */}
        {!method && (
          <Figure
            label={t("byMethod.bank")}
            value={amount(bank.net)}
            sub={
              (bank.taken_back !== 0 || bank.returned !== 0) &&
              t("byMethod.bankMoved", {
                taken: amount(bank.taken_back),
                returned: amount(bank.returned),
              })
            }
          />
        )}{" "}
        <Figure
          strong
          label={t("byMethod.total")}
          value={amount(totals.sales)}
        />
      </div>
    </ReportSection>
  );
}

function Deposits({ data, method }: Filtered) {
  const t = useTranslations("Reports");
  const { money } = useReportText();
  const amount = (minor: number) => money(minor, data.currency);
  const { deposits } = data;
  return (
    <ReportSection id="sales-deposits" title={t("deposits.title")}>
      <div className="divide-y">
        <Figure label={t("deposits.taken")} value={amount(deposits.taken)} />{" "}
        <Figure
          label={t("deposits.given_back")}
          value={amount(deposits.given_back)}
        />{" "}
        {deposits.undone !== 0 && (
          <Figure
            label={t("line.deposit_undone")}
            value={amount(deposits.undone)}
          />
        )}{" "}
        {deposits.returned !== 0 && (
          <Figure
            label={t("deposits.returned")}
            value={amount(deposits.returned)}
          />
        )}{" "}
        {/* Nor has what was kept from a deposit. */}
        {!method && (
          <Figure label={t("deposits.kept")} value={amount(deposits.kept)} />
        )}
      </div>{" "}
      {deposits.by_method.length > 0 && (
        <ul className="mt-2 space-y-1 border-t pt-2 text-sm text-muted-foreground tabular-nums">
          {deposits.by_method.map((row) => (
            <li key={row.method}>
              {t(`method.${row.method ?? "none"}`)}:{" "}
              {t(row.undone ? "deposits.movedUndone" : "deposits.moved", {
                taken: amount(row.taken),
                back: amount(row.given_back),
                undone: amount(row.undone),
              })}
            </li>
          ))}
        </ul>
      )}
    </ReportSection>
  );
}

function Beside({ data }: Pick<Shown, "data">) {
  const t = useTranslations("Reports.other");
  const { money } = useReportText();
  const { credit_kept, tax_withheld } = data.totals;
  if (credit_kept === 0 && tax_withheld === 0) return null;
  return (
    <ReportSection id="sales-beside" title={t("title")}>
      <div className="divide-y">
        {credit_kept !== 0 && (
          <Figure
            label={t("credit")}
            value={money(credit_kept, data.currency)}
            sub={t("creditHelp")}
          />
        )}{" "}
        {tax_withheld !== 0 && (
          <Figure
            label={t("tax")}
            value={money(tax_withheld, data.currency)}
            sub={t("taxHelp")}
          />
        )}
      </div>
    </ReportSection>
  );
}

/** Newest first. A day opens as a period of its own, with the same filters. */
function Days({ slug, query, period, data }: Shown) {
  const t = useTranslations("Reports.days");
  const { money, fullDay, month } = useReportText();
  if (period.from === period.to) return null;
  const months = dayCount(period.from, period.to) > 31;
  const rows = months
    ? data.by_month.map((row) => ({
        ...row,
        key: row.month,
        name: month(row.month),
        ...monthWithin(row.month, period),
      }))
    : data.by_day.map((row) => ({
        ...row,
        key: row.day,
        name: fullDay(row.day),
        from: row.day,
        to: row.day,
      }));
  rows.sort((a, b) => (a.key < b.key ? 1 : -1));
  return (
    <ReportSection id="sales-days" title={t(months ? "months" : "title")}>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("none")}</p>
      ) : (
        <>
          <ul className="divide-y" data-testid="sales-days">
            {rows.map((row) => (
              <li key={row.key}>
                <Link
                  href={reportHref(slug, "sales", query, {
                    period: "own",
                    from: row.from,
                    to: row.to,
                  })}
                  className="-mx-2 flex min-h-11 items-center justify-between gap-3 rounded-md px-2 py-2 hover:bg-muted/50"
                >
                  <span className="min-w-0">
                    <span className="underline-offset-4">{row.name}</span>{" "}
                    <span className="text-sm text-muted-foreground">
                      {t("rows", { count: row.rows })}
                    </span>
                  </span>{" "}
                  <span className="shrink-0 tabular-nums">
                    {money(row.sales, data.currency)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-sm text-muted-foreground">
            {t(months ? "leftOutMonths" : "leftOut")}
          </p>
        </>
      )}
    </ReportSection>
  );
}

/**
 * The figures of the Sales page, top to bottom (sales plan, section 3).
 * Every one of them is a figure of sales_summary()'s answer: nothing is
 * added up here (tests/reports-add-nothing.test.ts).
 */
export function SalesFigures({
  read,
  ...rest
}: Omit<Shown, "data"> & { read: Read<SalesSummary> }) {
  const t = useTranslations("Reports.sales");
  if (read.kind !== "ready")
    return (
      <ReportSection id="sales-total" title={t("total")}>
        <ReadFailed kind={read.kind} heading="sales-total" />
      </ReportSection>
    );
  const { data } = read;
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <div className="grid min-w-0 gap-4">
        <Total period={rest.period} data={data} />{" "}
        <ByMethod data={data} method={rest.query.method} />
      </div>{" "}
      <div className="grid min-w-0 gap-4">
        <Deposits data={data} method={rest.query.method} />{" "}
        <Beside data={data} />{" "}
        <Days {...rest} data={data} />
      </div>
    </div>
  );
}
