"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  cancelReasonOptions,
  staffCancelledBy,
  type OrderChannel,
  type StaffCancelReason,
} from "@/lib/order-view";
import { cn } from "@/lib/utils";
import { useOrderFormat } from "./format";
import { OrderSheet } from "./sheet";

export type CancelChoice = {
  by: (typeof staffCancelledBy)[number];
  reason: StaffCancelReason;
};

export type CancelFormProps = {
  channel: OrderChannel;
  /** The order's first pickup time. */
  pickupAt: string;
  /** The shop's Moto Mangos no-show wait (tenants.no_show_wait_minutes). */
  noShowWaitMinutes: number;
  now: Date;
  currency: string;
  timeZone: string;
  /** What is already paid and stays on the order as credit (from the read). */
  paidStaysAsCredit: number;
  /** Whether a card hold is released by the cancel. */
  releasesHold: boolean;
  /** Another call of the page is on its way: Confirm waits for it. */
  pending?: boolean;
  onConfirm: (choice: CancelChoice) => void;
  onBack: () => void;
};

/**
 * The cancel form (§9.2 answer 9): staff pick who cancelled, customer or
 * shop ("system" is written only for a hold that ran out, never offered), and
 * the reason (customer request, shop request, no-show, other; "expired" is
 * never offered). A no-show can be marked at any time on the shop's own
 * orders, but on a Moto Mangos order only from the pickup time plus the
 * shop's no-show wait (3m-open-points point 3; its own setting from charge
 * rules CR2): before then it is shown, greyed out,
 * with the time it opens.
 *
 * This is Cancel order's form: cancel_order() stores the answers.
 * cancel_rental() saves none, so Cancel rental asks nothing and shows its
 * figures instead (cancel-rental.tsx), and neither dialog asks "What
 * happened" (issue 331 (a), Mark, 20 Dec 2026; saving them is a later
 * migration).
 */
export function CancelForm(p: CancelFormProps) {
  const t = useTranslations("OrderPage.cancel");
  const f = useOrderFormat(p.currency, p.timeZone);
  const ids = useId();
  const [reason, setReason] = useState<StaffCancelReason | null>(null);
  const [by, setBy] = useState<CancelChoice["by"] | null>(null);
  const options = cancelReasonOptions({
    channel: p.channel,
    pickupAt: p.pickupAt,
    noShowWaitMinutes: p.noShowWaitMinutes,
    now: p.now,
  });
  const ready = reason !== null && by !== null;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (p.pending) return;
        if (reason !== null && by !== null) p.onConfirm({ by, reason });
      }}
    >
      <p className="mb-3 text-sm text-muted-foreground">
        {t("introOrder")}
      </p>
      <fieldset>
        <legend className="mb-1 text-sm font-medium">{t("reason")}</legend>
        {options.map((o) => (
          <label
            key={o.reason}
            data-reason={o.reason}
            data-available={o.available}
            className={cn(
              "mt-2 flex items-start gap-2.5 rounded-lg border p-2.5",
              reason === o.reason && "border-primary bg-highlight",
              o.available
                ? "cursor-pointer"
                : "cursor-not-allowed opacity-60",
            )}
          >
            <input
              type="radio"
              name={`${ids}-reason`}
              value={o.reason}
              className="mt-1"
              disabled={!o.available}
              checked={reason === o.reason}
              onChange={() => setReason(o.reason)}
            />
            <span>
              {t(`reasons.${o.reason}`)}
              {o.reason === "no_show" && (
                <span className="block text-xs text-muted-foreground">
                  {p.channel !== "marketplace"
                    ? t("noShowAnyTime")
                    : o.from
                      ? t("noShowFrom", {
                          time: f.when(o.from.toISOString()),
                          minutes: p.noShowWaitMinutes,
                        })
                      : t("noShowNow")}
                </span>
              )}
            </span>
          </label>
        ))}
      </fieldset>
      <fieldset className="mt-4">
        <legend className="mb-1 text-sm font-medium">{t("by")}</legend>
        <div className="flex flex-wrap gap-2">
          {staffCancelledBy.map((b) => (
            <label
              key={b}
              data-by={b}
              className={cn(
                "flex h-11 cursor-pointer items-center gap-2 rounded-lg border px-3",
                by === b && "border-primary bg-highlight",
              )}
            >
              <input
                type="radio"
                name={`${ids}-by`}
                value={b}
                checked={by === b}
                onChange={() => setBy(b)}
              />
              {t(`byChoice.${b}`)}
            </label>
          ))}
        </div>
      </fieldset>
      {p.paidStaysAsCredit > 0 && (
        <p className="mt-3 rounded-lg bg-highlight px-3 py-2.5 text-sm text-highlight-foreground">
          {t("credit", { amount: f.money(p.paidStaysAsCredit) })}
        </p>
      )}
      {p.releasesHold && (
        <p className="mt-3 rounded-lg bg-muted px-3 py-2.5 text-sm">
          {t("holdReleased")}
        </p>
      )}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          className="h-11 sm:h-9"
          onClick={p.onBack}
        >
          {t("back")}
        </Button>
        <Button
          type="submit"
          variant="destructive"
          className="h-11 sm:h-9"
          disabled={!ready || p.pending}
        >
          {t("confirmOrder")}
        </Button>
      </div>
    </form>
  );
}

/** The cancel dialog: CancelForm in a sheet. */
export function CancelDialog({
  open,
  onClose,
  number,
  ...form
}: Omit<CancelFormProps, "onBack"> & {
  open: boolean;
  onClose: () => void;
  /** The order's number; none yet on a draft. */
  number: number | null;
}) {
  const t = useTranslations("OrderPage.cancel");
  return (
    <OrderSheet open={open} onClose={onClose} title={t("titleOrder", { number: number ?? "" })}>
      <CancelForm {...form} onBack={onClose} />
    </OrderSheet>
  );
}
