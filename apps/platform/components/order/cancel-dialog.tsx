"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useOrderFormat } from "./format";
import { OrderSheet } from "./sheet";

/** What happens to the money that is paid. */
type Money = "refund" | "keep" | "later";

export type CancelChoice = {
  money: Money;
  /** The deposit's window opens next. */
  giveBack: boolean;
  /** Why, in the shop's own words; null when nothing was typed. */
  note: string | null;
};

export type CancelFormProps = {
  /** A bike is held or reserved, so it is free again. */
  freesBikes: boolean;
  currency: string;
  timeZone: string;
  /** What is paid on the order; a deposit is never in it. */
  paid: number;
  /** Deposit money that is still with the shop. */
  deposit: number;
  /** Whether a card hold is released by the cancel. */
  releasesHold: boolean;
  /** The shop's two switches, for this person. */
  mayRefund: boolean;
  mayKeep: boolean;
  /** Another call of the page is on its way: Confirm waits for it. */
  pending?: boolean;
  onConfirm: (choice: CancelChoice) => void;
  onBack: () => void;
};

/**
 * Cancel order: one question, nothing required (Mark, 25 Dec 2026; before,
 * it asked who cancelled and why). With money on the order, what happens to
 * it; a deposit is not that money, so it is named apart, with an offer to
 * give it back. A reason only if they want to give one. No fixed "who" and
 * "why" is sent: cancel_order() fills in its own.
 */
export function CancelForm(p: CancelFormProps) {
  const t = useTranslations("OrderPage.cancel");
  const tPaid = useTranslations("OrderPage.paidTooMuch");
  const f = useOrderFormat(p.currency, p.timeZone);
  const name = useId();
  const [money, setMoney] = useState<Money>(p.mayRefund ? "refund" : "later");
  const [giveBack, setGiveBack] = useState(true);
  const [note, setNote] = useState("");
  const amount = f.money(p.paid);
  const choices: Money[] = [
    ...(p.mayRefund ? (["refund"] as const) : []),
    ...(p.mayKeep ? (["keep"] as const) : []),
    "later",
  ];

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (p.pending) return;
        p.onConfirm({
          money: p.paid > 0 ? money : "later",
          giveBack: p.deposit > 0 && giveBack,
          note: note.trim() || null,
        });
      }}
    >
      {p.freesBikes && <p className="text-sm text-muted-foreground">{t("bikesFree")}</p>}
      {p.paid > 0 &&
        (choices.length > 1 ? (
          <fieldset className="mt-3">
            <legend className="text-sm">{t("paid", { amount })}</legend>
            {choices.map((c) => (
              <label
                key={c}
                className={cn(
                  "mt-2 flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border p-2.5",
                  money === c && "border-primary bg-highlight",
                )}
              >
                <input
                  type="radio"
                  name={name}
                  value={c}
                  className="mt-1"
                  checked={money === c}
                  onChange={() => setMoney(c)}
                />
                <span>
                  {t(c, { amount })}
                  <span className="block text-xs text-muted-foreground">
                    {t(`${c}Help`, { amount })}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        ) : (
          <p className="mt-3 text-sm">
            {t("paidOnly", { amount })} {t("laterHelp")} {tPaid("askManager")}
          </p>
        ))}
      {p.deposit > 0 && (
        <div
          data-testid="cancel-deposit-held"
          className="mt-3 rounded-lg bg-muted px-3 py-2.5 text-sm"
        >
          <p>
            {t("deposit", { amount: f.money(p.deposit) })}
            {p.paid > 0 && ` ${t("depositApart", { paid: amount })}`}
          </p>
          <label className="mt-1 flex min-h-11 cursor-pointer items-center gap-2.5 font-medium">
            <input
              type="checkbox"
              checked={giveBack}
              onChange={(e) => setGiveBack(e.target.checked)}
            />
            {t("giveBack")}
          </label>
        </div>
      )}
      {p.releasesHold && (
        <p className="mt-3 rounded-lg bg-muted px-3 py-2.5 text-sm">{t("holdReleased")}</p>
      )}
      <label className="mt-3 block text-sm">
        {t("reason")}
        <input
          type="text"
          className="mt-1 h-11 w-full rounded-md border bg-background px-3 text-base sm:h-9 sm:text-sm"
          maxLength={500}
          autoComplete="off"
          placeholder={t("reasonExample")}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" className="h-11 sm:h-9" onClick={p.onBack}>
          {t("back")}
        </Button>
        <Button
          type="submit"
          variant="destructive"
          className="h-11 sm:h-9"
          disabled={p.pending}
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
  /** None yet on a draft. */
  number: number | null;
}) {
  const t = useTranslations("OrderPage.cancel");
  return (
    <OrderSheet
      open={open}
      onClose={onClose}
      title={number === null ? t("titleDraft") : t("titleOrder", { number })}
    >
      <CancelForm {...form} onBack={onClose} />
    </OrderSheet>
  );
}
