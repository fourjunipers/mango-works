"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Check, Search } from "lucide-react";
import { inputClass } from "@/components/form";
import { findPlates, type BikeRow, type Kept } from "@/lib/bike-list";
import { searchKeys } from "@/lib/list-keys";
import { cn } from "@/lib/utils";
import { useOrderFormat } from "./format";

type Links = {
  /** The shop's: every time is shown by its clock. */
  timeZone: string;
  orderHref: (orderId: string) => string;
  /** The order's page opens beside this one: what was typed here stays. */
  newTab?: boolean;
};

/** What keeps a bike, in a few words; the order's number leads to it. */
export function KeptWords({ kept, timeZone, orderHref, newTab = false }: Links & { kept: Kept }) {
  const t = useTranslations("BikeList");
  // Only times are written here: the currency is never used.
  const f = useOrderFormat("USD", timeZone);
  const linkTo = (orderId: string, number: number) => {
    const OrderLink = (chunks: ReactNode) => (
      <Link
        href={orderHref(orderId)}
        aria-label={t(newTab ? "openOrderNewTab" : "openOrder", { number })}
        className="font-medium text-primary underline underline-offset-2"
        {...(newTab ? { target: "_blank", rel: "noopener" } : {})}
      >
        {chunks}
      </Link>
    );
    return OrderLink;
  };
  switch (kept.what) {
    case "order":
      return kept.until === null
        ? t.rich("orderOpen", { number: kept.number, link: linkTo(kept.orderId, kept.number) })
        : t.rich("order", {
            number: kept.number,
            time: f.short(kept.until),
            link: linkTo(kept.orderId, kept.number),
          });
    case "late":
      return (
        <>
          {t.rich("late", {
            number: kept.number,
            date: f.date(kept.due),
            link: linkTo(kept.orderId, kept.number),
          })}{" "}
          <span className="font-medium text-destructive">{t("lateWord")}</span>
        </>
      );
    case "workshop":
      return kept.until === null ? t("workshop") : t("workshopUntil", { date: f.date(kept.until) });
    case "this_order":
      return t("thisOrder");
    case "other_line":
      return t("otherLine");
    case "transfer":
      return t("notAvailable");
  }
}

/** The tick, with its room kept on every row so that the plates stand in line. */
function Tick({ on }: { on: boolean }) {
  return (
    <span aria-hidden className="flex size-5 shrink-0 items-center justify-center text-leaf">
      {on && <Check data-testid="bike-tick" className="size-5" />}
    </span>
  );
}

const rowClass = "flex min-h-11 w-full items-center gap-2 px-1 py-2 text-left text-sm";
const pressClass =
  "hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset";

/**
 * The bikes of one model at one place, one row each (one-order-page.md,
 * section 20.2): the free ones first and one press sets one; the others grey
 * with what keeps them. The search for the plate stays on top while the list
 * is moved. What to do with a press is the caller's.
 */
export function BikeList({
  rows,
  first,
  gone = null,
  inWorkshop = false,
  form = false,
  message,
  sending = null,
  startAt = null,
  onPick,
  ...links
}: Links & {
  /** Null: still being read. */
  rows: BikeRow[] | null;
  /** The row above the bikes that names none: "The best free one". */
  first?: { label: string; ticked: boolean } | null;
  /** The plate of the order's own bike, no longer in the fleet ("" while it has none). */
  gone?: string | null;
  /** The order's own bike is in the workshop. */
  inWorkshop?: boolean;
  /** New order: the tick is what the form has, not an order's. */
  form?: boolean;
  /** Under the search: somebody was faster, no answer came. */
  message?: ReactNode;
  /** The press on its way: a bike's id, or "first". */
  sending?: string | null;
  /** The bike the list starts at (dropped on the calendar). */
  startAt?: string | null;
  onPick: (unitId: string | null, ticked: boolean) => void;
}) {
  const t = useTranslations("BikeList");
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const start = useRef<HTMLButtonElement>(null);
  const keys = searchKeys("bike-rows");
  const loaded = rows !== null;

  // Where typing starts, once the window is open: the search, or the bike
  // that was dropped. Not on a phone, where its keyboard would hide the list.
  useEffect(() => {
    if (!loaded) return;
    const id = setTimeout(() => {
      if (start.current) start.current.focus();
      else if (window.matchMedia("(pointer: fine)").matches) input.current?.focus();
    }, 0);
    return () => clearTimeout(id);
  }, [loaded]);

  const shown = rows ? findPlates(rows, query) : [];
  const searching = query.trim() !== "";
  const pick = (unitId: string | null, ticked: boolean) => {
    if (sending === null) onPick(unitId, ticked);
  };
  return (
    <div data-testid="bike-list" aria-busy={!loaded || sending !== null}>
      <div className="sticky top-0 z-10 flex flex-col gap-2 bg-card pt-1 pb-2">
        {gone !== null && (
          <p data-testid="bike-gone" className="text-sm text-destructive">
            {gone === "" ? t("goneNoPlate") : t("gone", { plate: gone })}
          </p>
        )}
        <label htmlFor="bike-search" className="sr-only">
          {t("search")}
        </label>
        <div className="relative">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <input
            ref={input}
            id="bike-search"
            type="search"
            autoComplete="off"
            autoCapitalize="characters"
            enterKeyHint="search"
            className={cn(inputClass, "w-full pl-9")}
            placeholder={t("search")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={keys.onInputKeyDown}
          />
        </div>
        {message}
      </div>
      <p role="status" className="sr-only">
        {loaded && searching ? t("found", { count: shown.length }) : ""}
      </p>
      {!loaded ? (
        !message && <p className="py-2 text-sm text-muted-foreground">{t("loading")}</p>
      ) : (
        <>
          {rows.length === 0 ? (
            <Note>{t("empty")}</Note>
          ) : shown.length === 0 ? (
            <Note>{t("noMatch")}</Note>
          ) : (
            !rows.some((r) => r.free) && <Note>{t("noneFree")}</Note>
          )}
          <ul
            id="bike-rows"
            aria-label={t("list")}
            className="divide-y"
            onKeyDown={(e) => keys.onListKeyDown(e, input.current)}
          >
            {first && !searching && (
              <li>
                <button
                  type="button"
                  data-testid="bike-first"
                  aria-pressed={first.ticked}
                  className={cn(rowClass, pressClass, sending === "first" && "opacity-60")}
                  onClick={() => pick(null, first.ticked)}
                >
                  <Tick on={first.ticked} />
                  <span className="font-medium">{first.label}</span>
                </button>
              </li>
            )}
            {shown.map((r) => {
              const plate = r.name ? (
                <span className="font-mono whitespace-nowrap">{r.name}</span>
              ) : (
                <span>{t("noPlate")}</span>
              );
              return (
                <li key={r.unitId} data-testid="bike-row" data-free={r.free}>
                  {r.free ? (
                    <button
                      ref={r.unitId === startAt ? start : undefined}
                      type="button"
                      data-testid={`assign-unit-${r.unitId}`}
                      aria-pressed={r.ticked}
                      className={cn(rowClass, pressClass, sending === r.unitId && "opacity-60")}
                      onClick={() => pick(r.unitId, r.ticked)}
                    >
                      <Tick on={r.ticked} />
                      <span className="font-semibold">{plate}</span>{" "}
                      <span className="min-w-0 text-muted-foreground">
                        {r.ticked ? t(form ? "chosen" : "onThisOrder") : t("free")}
                        {r.ticked && inWorkshop && (
                          <>
                            {" · "}
                            <span className="text-highlight-foreground">{t("workshop")}</span>
                          </>
                        )}
                      </span>
                    </button>
                  ) : (
                    <div className={cn(rowClass, "text-muted-foreground")}>
                      <Tick on={r.ticked} />
                      {plate}{" "}
                      <span className="min-w-0">
                        {r.kept && <KeptWords kept={r.kept} {...links} />}
                      </span>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="py-2 text-sm">{children}</p>;
}
