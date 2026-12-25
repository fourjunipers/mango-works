"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { SheetBike, SheetLines as Lines, SheetRow } from "@/lib/order-sheet";
import type { LineView, OrderView, RemoveTarget, RentalActionKey, RentalView } from "@/lib/order-view";
import { cn } from "@/lib/utils";
import { Plate } from "../bits";
import { ChooseBike } from "../choose-bike";
import type { OrderFormat } from "../format";
import { useSheetFormat } from "./sheet-format";
import { RemoveButton, type LineRemoval } from "../line-remove";
import { Flat, Word } from "./sheet-bits";

/**
 * The lines: the search on top while products can be added, then one line for
 * each bike with its plate, days, sum and X, and under it only what is its
 * own (an extra, a month, dates that differ). A state is a coloured word,
 * never a pill. No pencil: a saved line's price has no function to change it.
 */
export function SheetLines({
  order,
  lines,
  search,
  removal,
  note,
  rentalBelow,
  onRentalAction,
}: {
  order: OrderView;
  lines: Lines;
  /** The one product search (../product-search.tsx). */
  search?: ReactNode;
  removal?: LineRemoval;
  /** What was just removed. */
  note?: ReactNode;
  /** Under a bike: how many are free, its check-out record. */
  rentalBelow?: (rental: RentalView) => ReactNode;
  onRentalAction?: (rentalId: string, action: RentalActionKey) => void;
}) {
  const t = useTranslations("OrderPage.lines");
  const f = useSheetFormat(order.currency, order.timeZone);
  // The X's room, so that the amounts stay under each other.
  const room =
    removal !== undefined &&
    lines.bikes.some((b) => b.rental.remove || b.rows.some((r) => r.kind === "line" && r.line.remove));
  const end = (target?: RemoveTarget) =>
    !room ? null : target && removal ? (
      <RemoveButton target={target} removal={removal} />
    ) : (
      <span aria-hidden className="w-11 shrink-0" />
    );
  return (
    <section aria-label={t("title")}>
      {lines.search && search && <div className="mb-2">{search}</div>}
      <ul className="divide-y">
        {lines.bikes.map((b) => (
          <li
            key={b.rental.id}
            data-testid={`rental-${b.rental.id}`}
            data-stage={b.rental.stage}
            aria-busy={removal?.leaving === b.rental.id || undefined}
            className={cn("py-3", removal?.leaving === b.rental.id && "opacity-50")}
          >
            <Bike order={order} bike={b} days={lines.bikes.length > 1 || b.ownDates} f={f} end={end} leaving={removal?.leaving ?? null} onRentalAction={onRentalAction} />
            {rentalBelow && <Flat className="empty:hidden">{rentalBelow(b.rental)}</Flat>}
          </li>
        ))}
        {lines.loose.length > 0 && (
          <li className="py-3" aria-label={t("other")}>
            <ul>
              {lines.loose.map((line) => (
                <Row key={line.id} row={{ kind: "line", line }} f={f} end={end} />
              ))}
            </ul>
          </li>
        )}
      </ul>
      {note}
    </section>
  );
}

type End = (target?: RemoveTarget) => ReactNode;

function Bike({
  order, bike, days, f, end, leaving, onRentalAction,
}: {
  order: OrderView;
  bike: SheetBike;
  /** Not for an order's only bike with the order's dates: they stand at the dates. */
  days: boolean;
  f: OrderFormat;
  end: End;
  leaving: string | null;
  onRentalAction?: (rentalId: string, action: RentalActionKey) => void;
}) {
  const t = useTranslations("OrderPage");
  const tSheet = useTranslations("OrderSheet");
  const { rental: r } = bike;
  // A bike's one price stands on its own line; months and bikes before a swap below it.
  const periods = bike.rows.filter((x) => x.kind === "months" || x.line.kind === "period");
  const only = periods.length === 1 ? periods[0] : null;
  const own = only?.kind === "line" && !only.line.otherVehicle && !only.line.closedAt && !only.line.period?.n ? only.line : null;
  const rows = bike.rows.filter((x) => x.kind !== "line" || x.line !== own);
  const state = [
    r.overdue && { text: t("lines.overdue"), bad: true },
    r.atRisk && { text: t("lines.atRisk"), bad: true },
    r.shortage && { text: t("lines.shortage"), bad: true },
    // The head's pill says it for an order with one state.
    order.status === "mixed" && { text: t(`stage.${r.stage}`), bad: false },
  ].filter((x) => x !== false);
  const words = onRentalAction ? bike.words : [];
  return (
    <>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className={cn("flex flex-wrap items-center gap-x-2 font-semibold", r.stage === "canceled" && "line-through")}>
            <span className="break-words">{r.productName}</span>
            {onRentalAction && bike.assign ? (
              <ChooseBike plate={r.plate} onPress={() => onRentalAction(r.id, "assign_unit")} />
            ) : (
              r.plate && <Plate>{r.plate}</Plate>
            )}
          </p>
          <p className="flex flex-wrap gap-x-2 text-sm text-muted-foreground empty:hidden">
            {bike.ownDates && (
              <span className="tabular-nums">
                {f.short(r.pickupAt)} → {f.short(r.returnAt)}
              </span>
            )}
            {days && <span>{t("lines.days", { count: r.days })}</span>}
            {r.returnedAt && <span>{t("lines.back", { time: f.short(r.returnedAt) })}</span>}
            {state.map((s) => (
              <span key={s.text} className={s.bad ? "font-medium text-destructive" : "font-medium text-foreground"}>
                {s.text}
              </span>
            ))}
            {own && <ListPrice line={own} f={f} />}
          </p>
        </div>
        <span
          className={cn(
            "flex min-h-7 items-center font-medium tabular-nums",
            // As high as the plate that opens the bike list is on a phone.
            onRentalAction && bike.assign && "max-lg:min-h-11",
          )}
          data-testid={own ? `line-${own.id}` : undefined}
        >
          {own && <span className={own.void ? "line-through" : undefined}>{f.money(own.amount)}</span>}
          {end(r.remove)}
        </span>
      </div>
      {rows.length > 0 && (
        <ul>
          {rows.map((row) => (
            <Row
              key={row.kind === "line" ? row.line.id : row.state}
              row={row}
              f={f}
              end={end}
              leaving={row.kind === "line" && row.line.remove !== undefined && row.line.remove.rentalId === leaving}
            />
          ))}
        </ul>
      )}
      {words.length > 0 && (
        <p className="flex flex-wrap gap-x-5">
          {words.map((a) => (
            <Word key={a} data-testid={`rental-${r.id}-${a}`} onClick={() => onRentalAction?.(r.id, a)}>
              {a === "extend" || a === "swap" ? tSheet(a) : t(`rentalAction.${a}`)}
            </Word>
          ))}
        </p>
      )}
    </>
  );
}

function Row({ row, f, end, leaving = false }: { row: SheetRow; f: OrderFormat; end: End; leaving?: boolean }) {
  const t = useTranslations("OrderPage");
  const tSheet = useTranslations("OrderSheet");
  const base = "flex min-h-7 items-center gap-2 text-sm";
  if (row.kind === "months")
    return (
      <li className={cn(base, "text-muted-foreground")} data-testid={`months-${row.state}`}>
        <span className="min-w-0 flex-1">
          {row.months.length === 1
            ? t("lines.month", { n: row.months[0] })
            : tSheet("months", { list: monthList(row.months) })}
          {" · "}
          {t(row.state === "paid" ? "payments.paid" : "payments.dueLater")}
        </span>
        <span className="flex items-center tabular-nums">
          {f.money(row.amount)}
          {end()}
        </span>
      </li>
    );
  const l = row.line;
  const label =
    l.kind === "period"
      ? l.period?.n
        ? t("lines.month", { n: l.period.n })
        : t("lines.period")
      : l.kind === "marketplace_fee"
        ? t("lines.marketplaceFee")
        : l.reversal
          ? t("lines.creditReversed")
          : (l.name ?? "");
  return (
    <li
      className={cn(base, (l.void || l.closedAt) && "text-muted-foreground", leaving && "opacity-50")}
      aria-busy={leaving || undefined}
      data-testid={`line-${l.id}`}
    >
      <span className="flex min-w-0 flex-1 flex-wrap gap-x-2">
        <span className={cn("break-words", l.void && "line-through")}>
          {label}
          {l.quantity > 1 && ` ${t("lines.quantity", { count: l.quantity })}`}
        </span>
        {l.otherVehicle && <span className="text-muted-foreground">{l.otherVehicle.productName}</span>}
        {l.period && (
          <span className="text-muted-foreground tabular-nums">
            {f.date(l.period.startsAt)} → {f.date(l.period.endsAt)}
          </span>
        )}
        <LateHours line={l} f={f} />
        <ListPrice line={l} f={f} />
      </span>
      <span className={cn("flex items-center tabular-nums", l.amount < 0 && "text-leaf")}>
        <span className={l.void ? "line-through" : undefined}>{f.money(l.amount)}</span>
        {end(l.remove)}
      </span>
    </li>
  );
}

function LateHours({ line: l, f }: { line: LineView; f: OrderFormat }) {
  const t = useTranslations("OrderChanges.return");
  if (!l.lateHours) return null;
  return (
    <span className="text-muted-foreground" data-testid="late-hours">
      {l.lateHours.capped
        ? t("lateHoursCapped", { hours: l.lateHours.hours, amount: f.money(l.lateHours.dayPrice) })
        : t("lateHours", { hours: l.lateHours.hours, hourly: f.money(l.lateHours.hourly) })}
    </span>
  );
}

/** A price somebody changed: what it was, and why. */
function ListPrice({ line: l, f }: { line: LineView; f: OrderFormat }) {
  const t = useTranslations("OrderPage.lines");
  if (l.listPrice === null) return null;
  return (
    <span className="text-muted-foreground">
      {t.rich("list", {
        amount: f.money(l.listPrice),
        strike: (chunks) => <span className="line-through">{chunks}</span>,
      })}
      {l.overrideReason && ` · ${l.overrideReason}`}
    </span>
  );
}

/** "1–6" for months in a row, "1, 3" for others: alike in every language. */
export function monthList(months: readonly number[]): string {
  const row = months.length > 1 && months.every((n, i) => i === 0 || n === months[i - 1] + 1);
  return row ? `${months[0]}–${months[months.length - 1]}` : months.join(", ");
}
