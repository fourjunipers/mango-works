"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { SlidersHorizontal } from "lucide-react";
import { Field, inputClass } from "@/components/form";
import { OrderSheet } from "@/components/order/sheet";
import { usePersonName } from "@/components/person-name";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  reportHref,
  salesMethods,
  type ReportQuery,
} from "@/lib/report-query";
import { cn } from "@/lib/utils";

/** Beside the total: which filters are on, and what they leave out. */
export function FilterNote({
  parts,
  method = false,
  whole = "sales",
}: {
  parts: string[];
  /** A method is chosen: rows that have none are not in the figures. */
  method?: boolean;
  whole?: "sales" | "shop";
}) {
  const t = useTranslations("Reports.filters");
  if (parts.length === 0) return null;
  return (
    <div
      data-testid="report-filtered"
      className="space-y-1 rounded-md border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground"
    >
      <p>
        {t(whole === "sales" ? "on" : "onOwed", { filters: parts.join(", ") })}
      </p>{" "}
      {method && <p>{t("methodNote")}</p>}
    </div>
  );
}

/**
 * Location, method and who recorded it, in a sheet. An ordinary form that
 * asks for the page again, so the filters are in the address: ids and a
 * method, never a name.
 */
export function SalesFilterSheet({
  slug,
  query,
  places,
  people,
}: {
  slug: string;
  query: ReportQuery;
  places: { id: string; name: string }[];
  /** Null: the team could not be read. */
  people: { id: string; name: string }[] | null;
}) {
  const t = useTranslations("Reports");
  const named = usePersonName();
  const [open, setOpen] = useState(false);
  const manyPlaces = places.length > 1;
  const on = [query.place, query.method, query.who].filter(Boolean);
  // Someone who left the team stays chosen, though the list lacks them.
  const gone = query.who && !people?.some((p) => p.id === query.who);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="h-11 px-4"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <SlidersHorizontal aria-hidden />
        {on.length > 0
          ? t("filters.count", { count: on.length })
          : t("filters.open")}
      </Button>
      <OrderSheet
        open={open}
        onClose={() => setOpen(false)}
        title={t("filters.open")}
      >
        <form action={`/${slug}/reports/sales`} className="space-y-4">
          <input type="hidden" name="period" value={query.period} />
          {query.period === "own" && (
            <>
              <input type="hidden" name="from" value={query.from} />
              <input type="hidden" name="to" value={query.to} />
            </>
          )}
          {manyPlaces && (
            <Field id="filter-place" label={t("filters.place")}>
              <select
                id="filter-place"
                name="place"
                defaultValue={query.place ?? ""}
                className={inputClass}
              >
                <option value="">{t("filters.anyPlace")}</option>
                {places.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field id="filter-method" label={t("filters.method")}>
            <select
              id="filter-method"
              name="method"
              defaultValue={query.method ?? ""}
              className={inputClass}
            >
              <option value="">{t("filters.anyMethod")}</option>
              {salesMethods.map((m) => (
                <option key={m} value={m}>
                  {t(`method.${m}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field
            id="filter-who"
            label={t("filters.who")}
            help={people ? undefined : t("filters.noPeople")}
          >
            <select
              id="filter-who"
              name="who"
              defaultValue={query.who ?? ""}
              aria-describedby={people ? undefined : "filter-who-help"}
              className={inputClass}
            >
              <option value="">{t("filters.anyone")}</option>
              {gone && query.who && (
                <option value={query.who}>{t("filters.someone")}</option>
              )}
              {people?.map((p) => (
                <option key={p.id} value={p.id}>
                  {named(p.name)}
                </option>
              ))}
            </select>
          </Field>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              className={cn(buttonVariants(), "h-11 flex-1 px-5")}
            >
              {t("filters.apply")}
            </button>
            {on.length > 0 && (
              <Link
                href={reportHref(slug, "sales", query, {
                  place: null,
                  method: null,
                  who: null,
                })}
                onClick={() => setOpen(false)}
                className={cn(
                  buttonVariants({ variant: "outline" }),
                  "h-11 flex-1 px-5",
                )}
              >
                {t("filters.clear")}
              </Link>
            )}
          </div>
        </form>
      </OrderSheet>
    </>
  );
}
