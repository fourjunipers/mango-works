"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  datesEditable,
  defaultTimeStep,
  type LineView,
  type OrderView,
  type RemoveTarget,
  type RentalActionKey,
  type RentalStage,
  type RentalView,
} from "@/lib/order-view";
import type { SavedPencil } from "@/lib/line-price-words";
import { cn } from "@/lib/utils";
import { Chip, OrderCard, Plate, When, type Tone } from "./bits";
import { useChargeWords } from "./charge-words";
import { ChooseBike } from "./choose-bike";
import { DateTimePicker } from "./date-time-picker";
import { useOrderFormat, type OrderFormat } from "./format";
import { RemoveButton, type LineRemoval } from "./line-remove";

export const stageTone: Record<RentalStage, Tone> = {
  held: "highlight",
  draft: "neutral",
  reserved: "info",
  out: "highlight",
  returned: "ok",
  canceled: "bad",
};

/** Changing a line's dates (New order, or a reserved rental): the page keeps the values. */
export type LineDateEdit = {
  /** The shop's time step (`tenants.time_step_minutes`); default 15. */
  stepMinutes?: number;
  onChange: (
    rentalId: string,
    dates: { pickupAt: string; returnAt: string },
  ) => void;
  /** "Apply to all": the page copies this line's dates to every other editable line. */
  onApplyToAll: (rentalId: string) => void;
};

/**
 * The invoice-style lines (§9.1): one block per vehicle (one rental each),
 * its pickup and return first and largest (§9.2 › Layout), then the vehicle,
 * its plate and stage, its actions and its total; under it the rental's
 * charge lines (month periods, extras, fees), each with its charge's status.
 * Lines on no rental come last. A table from 42 rem of the card's own width,
 * stacked below it with the dates on top.
 */
export function OrderLines({
  order,
  dateEdit,
  onRentalAction,
  productAside,
  rentalBelow,
  removal,
  linePrice,
  note,
}: {
  order: OrderView;
  dateEdit?: LineDateEdit;
  onRentalAction?: (rentalId: string, action: RentalActionKey) => void;
  /** Beside each vehicle's name: stage 9 puts the other-orders hover card here. */
  productAside?: (rental: RentalView) => ReactNode;
  /** Under a rental's lines: the page's Check-out / Check-in block. */
  rentalBelow?: (rental: RentalView) => ReactNode;
  /** The X at the end of the lines that can go. */
  removal?: LineRemoval;
  /** The price of a line with a pencil (LinePriceSaved). */
  linePrice?: (pencil: SavedPencil) => ReactNode;
  /** Under the lines: what was just removed. */
  note?: ReactNode;
}) {
  const t = useTranslations("OrderPage.lines");
  const f = useOrderFormat(order.currency, order.timeZone);
  const editable = order.rentals.filter((r) => datesEditable(r.stage));

  return (
    <OrderCard className="@container" title={t("title")}>
      <div
        aria-hidden
        className="hidden gap-3 border-b px-1 pb-1.5 text-[0.7rem] tracking-wider text-muted-foreground uppercase @xl:grid @xl:grid-cols-[minmax(15rem,1.6fr)_minmax(0,1.3fr)_minmax(0,1.2fr)_9rem]"
      >
        <span>{t("colDates")}</span>
        <span>{t("colVehicle")}</span>
        <span>{t("colActions")}</span>
        <span className="text-right">{t("colTotal")}</span>
      </div>
      {order.rentals.map((r) => (
        <RentalBlock
          key={r.id}
          order={order}
          rental={r}
          f={f}
          dateEdit={dateEdit && datesEditable(r.stage) ? dateEdit : undefined}
          showApplyToAll={
            Boolean(dateEdit) && editable.length > 1 && editable[0].id === r.id
          }
          onRentalAction={onRentalAction}
          aside={productAside?.(r)}
          below={rentalBelow?.(r)}
          removal={removal}
          linePrice={linePrice}
        />
      ))}
      {order.looseLines.length > 0 && (
        <div className="pt-2" aria-label={t("other")}>
          {order.looseLines.map((l) => (
            <SubLine key={l.id} order={order} line={l} f={f} rental={null} />
          ))}
        </div>
      )}
      {note}
    </OrderCard>
  );
}

function RentalBlock({
  order,
  rental: r,
  f,
  dateEdit,
  showApplyToAll,
  onRentalAction,
  aside,
  below,
  removal,
  linePrice,
}: {
  order: OrderView;
  rental: RentalView;
  f: OrderFormat;
  dateEdit?: LineDateEdit;
  showApplyToAll: boolean;
  onRentalAction?: (rentalId: string, action: RentalActionKey) => void;
  aside?: ReactNode;
  below?: ReactNode;
  removal?: LineRemoval;
  linePrice?: (pencil: SavedPencil) => ReactNode;
}) {
  const t = useTranslations("OrderPage");
  const step = dateEdit?.stepMinutes ?? defaultTimeStep;
  return (
    <div
      className={cn("border-b last:border-b-0", removal?.leaving === r.id && "opacity-50")}
      aria-busy={removal?.leaving === r.id || undefined}
      data-testid={`rental-${r.id}`}
      data-stage={r.stage}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 px-1 pt-3.5 pb-2 @xl:grid-cols-[minmax(15rem,1.6fr)_minmax(0,1.3fr)_minmax(0,1.2fr)_9rem]">
        <div className="col-span-2 flex flex-wrap items-end gap-x-5 gap-y-2 @xl:col-span-1">
          {dateEdit ? (
            <>
              <DateTimePicker
                id={`${r.id}-pickup`}
                label={t("header.pickup")}
                value={r.pickupAt}
                timeZone={order.timeZone}
                stepMinutes={step}
                onChange={(pickupAt) =>
                  dateEdit.onChange(r.id, { pickupAt, returnAt: r.returnAt })
                }
              />
              <DateTimePicker
                id={`${r.id}-return`}
                label={t("header.return")}
                value={r.returnAt}
                timeZone={order.timeZone}
                stepMinutes={step}
                onChange={(returnAt) =>
                  dateEdit.onChange(r.id, { pickupAt: r.pickupAt, returnAt })
                }
              />
              {showApplyToAll && (
                <Button
                  variant="link"
                  className="h-11 px-0 sm:h-8"
                  onClick={() => dateEdit.onApplyToAll(r.id)}
                >
                  {t("lines.applyToAll")}
                </Button>
              )}
            </>
          ) : (
            <>
              <When
                label={t("header.pickup")}
                value={f.short(r.pickupAt)}
                sub={
                  r.pickedUpAt
                    ? t("lines.out", { time: f.short(r.pickedUpAt) })
                    : null
                }
              />
              <When
                label={t("header.return")}
                value={f.short(r.returnAt)}
                sub={
                  r.returnedAt
                    ? t("lines.back", { time: f.short(r.returnedAt) })
                    : null
                }
              />
            </>
          )}
          <span className="basis-full text-xs text-muted-foreground">
            {t("lines.days", { count: r.days })}
          </span>
        </div>
        <div className="col-span-2 min-w-0 @xl:col-span-1">
          <p className="flex flex-wrap items-center gap-1.5 font-semibold">
            {r.productName}
            {/* Listed only on a canceled order, whose head says it. */}
            {r.stage !== "canceled" && (
              <Chip tone={stageTone[r.stage]}>{t(`stage.${r.stage}`)}</Chip>
            )}
            {r.overdue && <Chip tone="bad">{t("lines.overdue")}</Chip>}
            {r.atRisk && <Chip tone="bad">{t("lines.atRisk")}</Chip>}
            {r.shortage && <Chip tone="bad">{t("lines.shortage")}</Chip>}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {onRentalAction && r.actions.some((a) => a.action === "assign_unit") ? (
              <ChooseBike plate={r.plate} onPress={() => onRentalAction(r.id, "assign_unit")} />
            ) : r.plate ? (
              <Plate>{r.plate}</Plate>
            ) : (
              <span className="text-xs text-muted-foreground">
                {t("lines.noUnit")}
              </span>
            )}
            {aside}
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap content-start gap-1.5">
          {r.actions.map((a, i) => a.action !== "assign_unit" && (
            <Button
              key={a.action}
              size="sm"
              variant={i === 0 && !a.disabledReason ? "default" : "outline"}
              className="h-9 sm:h-7"
              disabled={Boolean(a.disabledReason)}
              title={
                a.disabledReason ? t(`why.${a.disabledReason}`) : undefined
              }
              onClick={() => onRentalAction?.(r.id, a.action)}
            >
              {t(`rentalAction.${a.action}`)}
            </Button>
          ))}
        </div>
        <div className="flex items-center justify-end self-end font-semibold tabular-nums @xl:self-start">
          {f.money(r.total)}
          <LineEnd target={r.remove} removal={removal} order={order} />
        </div>
      </div>
      <div className="pb-2">
        {r.lines.map((l) => (
          <SubLine key={l.id} order={order} line={l} f={f} rental={r} removal={removal} linePrice={linePrice} />
        ))}
      </div>
      {below}
    </div>
  );
}

/** The X, or its room, so that the amounts stay under each other. */
function LineEnd({
  target,
  removal,
  order,
}: {
  target?: RemoveTarget;
  removal?: LineRemoval;
  order: OrderView;
}) {
  if (!removal) return null;
  if (target) return <RemoveButton target={target} removal={removal} />;
  const any = order.rentals.some((r) => r.remove || r.lines.some((l) => l.remove));
  return any ? <span aria-hidden className="w-11 shrink-0" /> : null;
}

function SubLine({
  order,
  line: l,
  f,
  rental,
  removal,
  linePrice,
}: {
  order: OrderView;
  line: LineView;
  f: OrderFormat;
  rental: RentalView | null;
  removal?: LineRemoval;
  linePrice?: (pencil: SavedPencil) => ReactNode;
}) {
  // The price with its pencil says the list price itself.
  const priced = l.pencil && linePrice ? linePrice(l.pencil) : null;
  const leaving = l.remove !== undefined && removal?.leaving === l.remove.rentalId;
  const t = useTranslations("OrderPage");
  const tChanges = useTranslations("OrderChanges");
  const words = useChargeWords(f);
  const charge = order.charges.find((c) => c.id === l.chargeId);
  // An extra charge typed by staff: named by what it is for, as in Charges.
  const staffCharge = charge?.kind === "staff_charge" ? charge : null;
  const chip = l.void && !staffCharge?.staff?.removed
    ? { tone: "neutral" as const, text: t("chargeStatus.void") }
    : l.kind === "credit"
      ? { tone: "ok" as const, text: t("chargeStatus.credit") }
      : charge
        ? words.status(charge)
        : null;
  const label =
    l.kind === "period"
      ? l.period?.n
        ? t("lines.month", { n: l.period.n })
        : t("lines.period")
      : l.kind === "marketplace_fee"
        ? t("lines.marketplaceFee")
        : l.reversal
          ? t("lines.creditReversed")
          : (l.name ?? (staffCharge ? words.name(staffCharge) : ""));

  return (
    <div
      className={cn(
        "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 px-1 py-1 text-[0.82rem] @xl:grid-cols-[minmax(0,1fr)_auto_minmax(7.5rem,auto)]",
        leaving && "opacity-50",
        (l.void || l.closedAt) && "text-muted-foreground",
      )}
      aria-busy={leaving || undefined}
      data-testid={`line-${l.id}`}
    >
      <span
        className={cn(
          "flex min-w-0 flex-wrap items-center gap-1.5",
          rental && "border-l-2 pl-3.5",
          l.void && "line-through",
        )}
      >
        <span className={l.kind === "period" ? "font-semibold" : undefined}>
          {label}
          {l.quantity > 1 && ` ${t("lines.quantity", { count: l.quantity })}`}
        </span>
        {l.period && (
          <span className="tabular-nums">
            {f.short(l.period.startsAt)} → {f.short(l.period.endsAt)}
          </span>
        )}
        {l.otherVehicle && (
          <span>
            · {l.otherVehicle.productName}{" "}
            {l.otherVehicle.plate && <Plate>{l.otherVehicle.plate}</Plate>}
          </span>
        )}
        {chip && <Chip tone={chip.tone}>{chip.text}</Chip>}
        {l.closedAt && (
          <Chip>{t("lines.closed", { time: f.short(l.closedAt) })}</Chip>
        )}
      </span>
      <span className="col-span-2 row-start-2 text-xs text-muted-foreground @xl:col-span-1 @xl:row-start-auto">
        {l.lateHours && (
          <span className="mr-1" data-testid="late-hours">
            {l.lateHours.capped
              ? tChanges("return.lateHoursCapped", {
                  hours: l.lateHours.hours,
                  amount: f.money(l.lateHours.dayPrice),
                })
              : tChanges("return.lateHours", {
                  hours: l.lateHours.hours,
                  hourly: f.money(l.lateHours.hourly),
                })}
            {l.listPrice !== null && " · "}
          </span>
        )}
        {priced}
        {priced && l.overrideReason}
        {!priced && l.listPrice !== null && (
          <>
            {t.rich("lines.list", {
              amount: f.money(l.listPrice),
              strike: (chunks) => (
                <span className="line-through">{chunks}</span>
              ),
            })}
            {l.overrideReason && ` · ${l.overrideReason}`}
          </>
        )}
      </span>
      <span
        className={cn(
          "col-start-2 row-start-1 flex items-center justify-end tabular-nums @xl:col-start-3",
          l.amount < 0 && "text-leaf",
        )}
      >
        {f.money(l.amount)}
        <LineEnd target={l.remove} removal={removal} order={order} />
      </span>
    </div>
  );
}
