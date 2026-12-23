"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { moreSales } from "@/app/[tenant]/reports/sales/actions";
import { FocusedAlert } from "@/components/focused-alert";
import { Chip } from "@/components/order/bits";
import { usePersonName } from "@/components/person-name";
import { Button } from "@/components/ui/button";
import { personIn } from "@/lib/member-name";
import { answered } from "@/lib/no-answer";
import { momentText } from "@/lib/report-format";
import type {
  Read,
  ReadProblem,
  SalesFilters,
  SalesPage,
  SalesRow,
  SalesSummary,
} from "@/lib/sales-data";
import { cn } from "@/lib/utils";
import { Figure, ReadFailed, ReportSection, useReportText } from "./bits";

const HEADING = "sales-list";
const lost: Read<SalesPage> = { kind: "failed" };

/**
 * One row of the ledger: a card of two lines on a phone, one line from
 * 1024 px, and a link to its order as a whole. What is no sale is marked,
 * and its amount stands in a column of its own on a wide screen.
 */
function Row({
  slug,
  row,
  currency,
  manyPlaces,
}: {
  slug: string;
  row: SalesRow;
  currency: string;
  manyPlaces: boolean;
}) {
  const t = useTranslations("Reports");
  const { money, day, locale } = useReportText();
  const who = usePersonName()(
    personIn(row.recorded_by_name, row.recorded_by !== null),
  );
  const what = [
    t(`line.${row.line}`),
    // Kept from a deposit: its method, "From a deposit", says it again.
    row.method &&
      row.line !== "kept_from_deposit" &&
      t(`method.${row.method}`),
    who,
    manyPlaces && row.location_name,
  ].filter(Boolean);
  const when = momentText(row.at, row.timezone, locale);
  return (
    <li data-testid="sales-row">
      <Link
        href={`/${slug}/orders/${row.order_id}`}
        className="-mx-2 grid min-h-11 grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 rounded-md px-2 py-2.5 hover:bg-muted/50 lg:grid-cols-[8rem_minmax(0,1fr)_minmax(0,1fr)_8rem_8rem] lg:items-center"
      >
        <span className="hidden text-sm text-muted-foreground tabular-nums lg:order-1 lg:block">
          {when}
        </span>{" "}
        <span className="order-1 min-w-0 break-words lg:order-2">
          <span className="font-medium">
            {t("list.order", { number: String(row.order_number) })}
          </span>{" "}
          {row.customer_name ?? t("list.noCustomer")}
        </span>{" "}
        <span className="order-3 col-span-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground lg:order-3 lg:col-span-1">
          <span className="min-w-0 break-words">
            <span className="tabular-nums lg:hidden">{when} · </span>
            {what.join(" · ")}
          </span>{" "}
          {row.entered_day !== row.day && (
            <Chip tone="highlight">
              {t("list.entered", { day: day(row.entered_day) })}
            </Chip>
          )}{" "}
          {!row.is_sale && <Chip>{t("list.notASale")}</Chip>}
        </span>{" "}
        <span
          className={cn(
            "order-2 text-right tabular-nums lg:order-4",
            row.is_sale
              ? "font-medium lg:col-start-4"
              : "text-muted-foreground lg:col-start-5",
          )}
        >
          {money(row.amount, currency)}
        </span>
      </Link>
    </li>
  );
}

/** The four sums, of every row of the period, as the database gave them. */
function Sums({
  totals,
  currency,
}: {
  totals: SalesSummary["totals"];
  currency: string;
}) {
  const t = useTranslations("Reports.list");
  const { money } = useReportText();
  return (
    <div className="mt-3 border-t pt-3" data-testid="sales-sums">
      <h3 className="text-sm font-medium">{t("sums", { count: totals.rows })}</h3>{" "}
      <p className="text-sm text-muted-foreground">{t("sumsHelp")}</p>{" "}
      <div className="mt-1 divide-y lg:ml-auto lg:max-w-md">
        <Figure strong label={t("sales")} value={money(totals.sales, currency)} />{" "}
        <Figure
          muted
          label={t("deposits")}
          value={money(totals.deposits, currency)}
        />{" "}
        <Figure
          muted
          label={t("credit")}
          value={money(totals.credit_kept, currency)}
        />{" "}
        <Figure
          muted
          label={t("tax")}
          value={money(totals.tax_withheld, currency)}
        />
      </div>
    </div>
  );
}

/**
 * Every row behind the figures, 50 at a time (sales plan, section 3). The
 * next page's start goes back exactly as it came.
 */
export function SalesList({
  slug,
  filters,
  currency,
  manyPlaces,
  first,
  totals,
}: {
  slug: string;
  filters: SalesFilters;
  currency: string;
  manyPlaces: boolean;
  first: Read<SalesPage>;
  totals: Read<SalesSummary["totals"]>;
}) {
  const t = useTranslations("Reports");
  const { count, date } = useReportText();
  const start = (from: Read<SalesPage>) => ({
    from,
    rows: from.kind === "ready" ? from.data.rows : [],
    next: from.kind === "ready" ? from.data.next : null,
  });
  const [state, setState] = useState(() => start(first));
  const [failed, setFailed] = useState<{ kind: ReadProblem } | null>(null);
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  /** The first row that was asked for, until it is there. */
  const wanted = useRef<number | null>(null);
  // The page was read again: its first rows are the list's new start.
  if (state.from !== first) {
    setState(start(first));
    setFailed(null);
  }
  const { rows, next } = state;
  // The button may be gone: the keyboard goes on at the first new row.
  useEffect(() => {
    const at = wanted.current;
    if (at === null || rows.length <= at) return;
    wanted.current = null;
    list.current?.querySelectorAll<HTMLAnchorElement>("a")[at]?.focus();
  }, [rows.length]);

  const more = async () => {
    if (!next || busy) return;
    setBusy(true);
    const answer = await answered(() => moreSales(slug, filters, next), lost);
    setBusy(false);
    if (answer.kind !== "ready") return setFailed({ kind: answer.kind });
    setFailed(null);
    wanted.current = rows.length;
    setState((now) =>
      // Read again meanwhile: these rows belong to the older list.
      now.from === first && now.next === next
        ? {
            from: first,
            rows: [...now.rows, ...answer.data.rows],
            next: answer.data.next,
          }
        : now,
    );
  };

  const all = totals.kind === "ready" ? totals.data : null;
  // The rows and the sums are two reads: a payment between them shows here.
  const changed =
    all !== null &&
    first.kind === "ready" &&
    (rows.length > all.rows || (next === null && rows.length !== all.rows));
  return (
    <ReportSection id={HEADING} title={t("list.title")}>
      <p className="text-sm text-muted-foreground">
        {filters.from === filters.to
          ? t("list.onlyDay", { day: date(filters.from) })
          : t("list.only", { from: date(filters.from), to: date(filters.to) })}
      </p>{" "}
      {first.kind !== "ready" ? (
        <div className="mt-2">
          <ReadFailed kind={first.kind} heading={HEADING} />
        </div>
      ) : (
        <>
          {rows.length === 0 ? (
            <p className="mt-2">{t("list.none")}</p>
          ) : (
            <ul ref={list} className="mt-2 divide-y">
              {rows.map((row) => (
                <Row
                  key={`${row.payment_id} ${row.line}`}
                  slug={slug}
                  row={row}
                  currency={currency}
                  manyPlaces={manyPlaces}
                />
              ))}
            </ul>
          )}{" "}
          {all && rows.length > 0 && (
            <p className="mt-2 text-sm text-muted-foreground" role="status">
              {t("list.shown", {
                shown: count(rows.length),
                count: count(all.rows),
              })}
            </p>
          )}{" "}
          {failed && (
            <FocusedAlert
              answer={failed}
              className="mt-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
            >
              {failed.kind === "failed"
                ? t("list.moreFailed")
                : t(`problem.${failed.kind}`)}
            </FocusedAlert>
          )}{" "}
          {next && (
            <Button
              type="button"
              variant="outline"
              className="mt-3 h-11 w-full sm:w-auto sm:px-6"
              disabled={busy}
              focusableWhenDisabled
              onClick={() => void more()}
            >
              {t(busy ? "list.loading" : "list.more")}
            </Button>
          )}{" "}
          {changed && (
            <p
              role="alert"
              className="mt-2 rounded-md border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground"
            >
              {t("list.changed")}
            </p>
          )}
        </>
      )}{" "}
      {all ? (
        <Sums totals={all} currency={currency} />
      ) : (
        <p className="mt-3 border-t pt-3 text-sm text-destructive">
          {t("list.noSums")}
        </p>
      )}
    </ReportSection>
  );
}
