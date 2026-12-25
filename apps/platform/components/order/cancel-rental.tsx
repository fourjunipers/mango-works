"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { ShownCancel } from "@/lib/cancel-figures";
import { isOnlineChannel, type RefusalAnswer } from "@/lib/order-refusals";
import type { OrderView } from "@/lib/order-view";
import type { LeftBehind } from "@/lib/remove-line";
import { Plate } from "./bits";
import { useOrderFormat } from "./format";
import { RefusalMessage } from "./refusal";

/** Refused whatever the figures would be: pricing it again changes nothing. */
const FINAL = ["rental_canceled", "last_rental", "not_cancellable", "not_found", "not_allowed"];

export type CancelRentalViewProps = {
  order: OrderView;
  /** The preview's figures; null while it is on its way, or when it was refused. */
  shown: ShownCancel | null;
  /** The extras canceled with the rental, by name. */
  extras: string[];
  /** The preview's own refusal. */
  refused: RefusalAnswer | null;
  /** Confirm's refusal: its words are the dialog's (ChangeDialogs). */
  said: RefusalAnswer | null;
  /** A card hold for this rental's deposit stays open. */
  holdOpen: boolean;
  busy: boolean;
  /** Another call of the page is on its way: Confirm waits for it. */
  pending: boolean;
  onPriceAgain: () => void;
  onConfirm: () => void;
  onBack: () => void;
} & LeftBehind;

/**
 * Cancel rental, shown before it is stored (24 Dec 2026): the whole order's
 * total before and after, each bike that stays and then costs something
 * else with the reason, the coupon, what is owed or stays as credit (it is
 * refunded from Payments, never here), and the deposit when what is asked
 * changes. No Confirm without the figures.
 */
export function CancelRentalView(p: CancelRentalViewProps) {
  const t = useTranslations("OrderChanges");
  const words = useTranslations("OrderPage.cancel");
  const again = useTranslations("NewOrderForm");
  const f = useOrderFormat(p.order.currency, p.order.timeZone);
  // Canceled already: what was shown is no longer true.
  const over = p.said !== null && FINAL.includes(p.said.reason);
  const x = over ? null : p.shown;
  const retry =
    (p.refused !== null && !FINAL.includes(p.refused.reason)) || p.said?.reason === "charges_changed";
  const fromTo = (before: number, after: number) =>
    t("cancelRental.fromTo", { before: f.money(before), after: f.money(after) });
  return (
    <>
      <p className="text-sm text-muted-foreground">{t("cancelRental.intro")}</p>
      {p.extras.length > 0 && (
        <p className="text-sm">{t("cancelRental.extras", { names: p.extras.join(", ") })}</p>
      )}
      {!p.shown && !p.refused && (
        <p className="text-sm text-muted-foreground" role="status">
          {t("cancelRental.pricing")}
        </p>
      )}
      {x && (
        <div data-testid="cancel-rental-preview" className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
          <Figure label={t("dates.was")} value={f.money(x.before)} testId="cancel-before" />
          <Figure label={t("dates.now")} value={f.money(x.total)} strong testId="cancel-total" />
          {x.total > x.before && (
            <p className="font-medium text-destructive" data-testid="cancel-dearer">
              {t("cancelRental.dearer", { amount: f.money(x.total - x.before) })}
            </p>
          )}
          {x.changed.length > 0 && (
            <div className="border-t pt-2" data-testid="cancel-changed">
              <p className="font-medium">{t("cancelRental.changed")}</p>
              <ul className="mt-1 flex flex-col gap-2">
                {x.changed.map((c) => {
                  const bike = p.order.rentals.find((r) => r.id === c.rentalId);
                  return (
                    <li key={c.rentalId}>
                      <div className="flex flex-wrap justify-between gap-x-3 gap-y-0.5">
                        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                          {bike?.productName} {bike?.plate && <Plate>{bike.plate}</Plate>}
                        </span>{" "}
                        <span className="ml-auto tabular-nums">{fromTo(c.before, c.after)}</span>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {c.why.map((why) => t(`cancelRental.why.${why}`)).join(" ")}
                      </p>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {x.couponOff && (
            <p data-testid="cancel-coupon-off">
              {x.couponOff === "returning" ? t("dates.couponOff") : t("cancelRental.couponOff")}
            </p>
          )}
          {x.taxChanged && <p>{t("cancelRental.tax")}</p>}
          {x.balance > 0 && (
            <p data-testid="cancel-owed">{t("cancelRental.owed", { amount: f.money(x.balance) })}</p>
          )}
          {x.balance < 0 && (
            <p data-testid="cancel-credit" className="rounded-lg bg-highlight px-3 py-2.5 text-highlight-foreground">
              {words("credit", { amount: f.money(-x.balance) })}
            </p>
          )}
          {x.deposit.before !== x.deposit.after && (
            <Figure
              label={t("cancelRental.deposit")}
              value={fromTo(x.deposit.before, x.deposit.after)}
              testId="cancel-deposit"
            />
          )}
        </div>
      )}
      {x && p.staffCharge && (
        <p className="rounded-lg bg-muted px-3 py-2.5 text-sm" data-testid="cancel-staff-charge">
          {t("cancelRental.staffCharge", {
            count: p.staffCharge.count,
            amount: f.money(p.staffCharge.amount),
          })}
          {p.staffCharge.removable && ` ${t("cancelRental.staffChargeRemove", { count: p.staffCharge.count })}`}
        </p>
      )}
      {x && p.depositBack > 0 && (
        <p className="rounded-lg bg-muted px-3 py-2.5 text-sm" data-testid="cancel-deposit-back">
          {t("cancelRental.depositBack", { amount: f.money(p.depositBack) })}
        </p>
      )}
      {x && p.holdOpen && (
        <p className="rounded-lg bg-muted px-3 py-2.5 text-sm">
          {x.deposit.after > 0
            ? t("cancelRental.holdStays", { amount: f.money(x.deposit.after) })
            : words("holdOpen")}
        </p>
      )}
      {p.refused &&
        (p.refused.reason === "no_answer" ? (
          // Nothing was asked for but the figures: nothing can have been saved.
          <p
            role="alert"
            data-testid="refusal"
            data-reason="no_answer"
            className="rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
          >
            {t("cancelRental.noFigures")}
          </p>
        ) : (
          <RefusalMessage
            refusal={p.refused}
            currency={p.order.currency}
            timeZone={p.order.timeZone}
            action="cancel_rental"
            online={isOnlineChannel(p.order.channel)}
            status={p.order.status}
          />
        ))}
      {retry && (
        <Button
          type="button"
          variant="outline"
          className="h-11 self-start sm:h-9"
          data-testid="price-again"
          onClick={p.onPriceAgain}
        >
          {again("priceAgain")}
        </Button>
      )}
      <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" className="h-11 sm:h-9" onClick={p.onBack}>
          {t("back")}
        </Button>
        <Button
          type="button"
          variant="destructive"
          className="h-11 sm:h-9"
          disabled={!x || p.busy || p.pending}
          onClick={p.onConfirm}
          data-testid="cancel-rental-confirm"
        >
          {p.busy ? t("working") : t("cancelRental.confirm")}
        </Button>
      </div>
    </>
  );
}

function Figure({ label, value, strong, testId }: { label: string; value: string; strong?: boolean; testId: string }) {
  return (
    <div
      className={strong ? "flex justify-between gap-3 font-semibold" : "flex justify-between gap-3"}
      data-testid={testId}
    >
      <span>{label}</span> <span className="tabular-nums">{value}</span>
    </div>
  );
}
