import Link from "next/link";
import { useTranslations } from "next-intl";
import { momentText } from "@/lib/report-format";
import { owedPages, reportHref, type ReportQuery } from "@/lib/report-query";
import type { MoneyOwed, OwedRow, Read } from "@/lib/sales-data";
import { dayAt } from "@/lib/sales-period";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Figure, ReadFailed, ReportSection, useReportText } from "./bits";

const HEADING = "owed-total";
const owe = ["due_now", "due_later"] as const;
const hold = ["credit", "deposits_held"] as const;

function Sums({
  data,
  title,
  parts,
}: {
  data: MoneyOwed;
  title: string;
  parts: readonly (typeof owe | typeof hold)[number][];
}) {
  const t = useTranslations("Reports.owed");
  const { money } = useReportText();
  return (
    <div>
      <h3 className="text-sm font-medium text-muted-foreground">{title}</h3>{" "}
      <div className="divide-y">
        {parts.map((part) => (
          <div key={part} data-testid={`owed-${part}`}>
            <Figure
              strong={part === "due_now"}
              label={t(part)}
              value={money(data.totals[part], data.currency)}
              sub={t("orders", { count: data.orders[part] })}
            />{" "}
          </div>
        ))}
      </div>
    </div>
  );
}

function Row({
  slug,
  row,
  currency,
  timezone,
  asOf,
  manyPlaces,
}: {
  slug: string;
  row: OwedRow;
  currency: string;
  /** The day it was read, there. */
  asOf: string;
  timezone: string;
  manyPlaces: boolean;
}) {
  const t = useTranslations("Reports");
  const { money, day, date } = useReportText();
  const onDay = (at: string) => {
    const on = dayAt(new Date(at), timezone);
    // Another year's day says which.
    return on.slice(0, 4) === asOf.slice(0, 4) ? day(on) : date(on);
  };
  const when = {
    due_now: row.due_since && t("owed.since", { day: onDay(row.due_since) }),
    due_later: row.next_due && t("owed.next", { day: onDay(row.next_due) }),
    credit: null,
    deposits_held: null,
  };
  return (
    <li data-testid="owed-row">
      <Link
        href={`/${slug}/orders/${row.order_id}`}
        className="-mx-2 grid min-h-11 gap-x-6 gap-y-1 rounded-md px-2 py-3 hover:bg-muted/50 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]"
      >
        <span className="min-w-0 break-words">
          <span className="font-medium">
            {t("list.order", { number: String(row.order_number) })}
          </span>{" "}
          {row.customer_name ?? t("list.noCustomer")}{" "}
          {manyPlaces && row.location_name && (
            <span className="block text-sm text-muted-foreground">
              {row.location_name}
            </span>
          )}
        </span>{" "}
        <span className="grid gap-y-0.5 text-sm">
          {[...owe, ...hold]
            .filter((part) => row[part] !== 0)
            .map((part) => (
              <span
                key={part}
                className={cn(
                  "flex items-baseline justify-between gap-3",
                  part === "due_now"
                    ? "text-base font-medium"
                    : "text-muted-foreground",
                )}
              >
                <span className="min-w-0">
                  {t(`owed.${part}`)}{" "}
                  {when[part] && (
                    <span className="text-sm font-normal text-muted-foreground">
                      · {when[part]}
                    </span>
                  )}
                </span>{" "}
                <span className="shrink-0 tabular-nums">
                  {money(row[part], currency)}
                </span>{" "}
              </span>
            ))}
        </span>
      </Link>
    </li>
  );
}

/**
 * Money owed (sales plan, section 4): money_owed()'s sums, which cover every
 * order whatever the page, and the orders 50 at a time.
 */
export function OwedView({
  slug,
  query,
  read,
  timezone,
  manyPlaces,
}: {
  slug: string;
  query: ReportQuery;
  read: Read<MoneyOwed>;
  timezone: string;
  manyPlaces: boolean;
}) {
  const t = useTranslations("Reports.owed");
  const { locale, count } = useReportText();
  if (read.kind !== "ready")
    return (
      <ReportSection id={HEADING} title={t("title")}>
        <ReadFailed kind={read.kind} heading={HEADING} />
      </ReportSection>
    );
  const { data } = read;
  const { pages, beyond, before, after } = owedPages(
    data.page,
    data.page_size,
    data.total,
  );
  const link = (page: number) => reportHref(slug, "owed", query, { page });
  const step = cn(buttonVariants({ variant: "outline" }), "h-11 px-4");
  return (
    <div className="grid gap-4">
      <ReportSection id={HEADING} title={t("title")}>
        <p className="text-sm text-muted-foreground" data-testid="owed-as-of">
          {t("asOf", { when: momentText(data.as_of, timezone, locale) })}
        </p>{" "}
        <div className="mt-3 grid gap-x-8 gap-y-4 lg:grid-cols-2">
          <Sums data={data} title={t("customersOwe")} parts={owe} />{" "}
          <Sums data={data} title={t("shopHolds")} parts={hold} />
        </div>{" "}
        <p className="mt-3 text-sm text-muted-foreground">{t("holds")}</p>
      </ReportSection>{" "}
      <ReportSection id="owed-list" title={t("list")}>
        {beyond ? (
          <div className="space-y-3">
            <p>{t("noneHere")}</p>
            <Link href={link(1)} className={step}>
              {t("first")}
            </Link>
          </div>
        ) : data.rows.length === 0 ? (
          <p>{t("none")}</p>
        ) : (
          <ul className="divide-y">
            {data.rows.map((row) => (
              <Row
                key={row.order_id}
                slug={slug}
                row={row}
                currency={data.currency}
                timezone={timezone}
                asOf={dayAt(new Date(data.as_of), timezone)}
                manyPlaces={manyPlaces}
              />
            ))}
          </ul>
        )}{" "}
        {pages > 1 && !beyond && (
          <nav
            aria-label={t("pages")}
            className="mt-3 flex flex-wrap items-center gap-3 border-t pt-3"
          >
            {before && (
              <Link href={link(before)} className={step}>
                {t("newer")}
              </Link>
            )}{" "}
            <span className="text-sm text-muted-foreground">
              {t("page", { page: count(data.page), pages: count(pages) })}
            </span>{" "}
            {after && (
              <Link href={link(after)} className={step}>
                {t("older")}
              </Link>
            )}
          </nav>
        )}
      </ReportSection>
    </div>
  );
}
