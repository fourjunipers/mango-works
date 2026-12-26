"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { parseMoney } from "@/lib/money";
import { useSuggestedAmount } from "./use-suggested-amount";
import type { DepositSource } from "@/lib/order-page";
import type { ChargeView } from "@/lib/order-view";
import { AmountField, Footer, MethodField, type Money } from "./dialog-bits";
import { useOrderFormat } from "./format";
import { OrderSheet } from "./sheet";

export type SettledDeposit = Money & {
  kind: "deposit_out" | "deposit_capture";
  sourceId: string;
};

type Props = {
  /**
   * The extra charge it was opened from: "keep" is chosen, with what is open
   * on that charge. Null: opened from the deposit itself.
   */
  keep: ChargeView | null;
  /** The one thing it is opened for; without it both can be chosen. */
  only?: SettledDeposit["kind"];
  /** The amount on what was pressed; at most what the oldest deposit has left. */
  suggested?: number;
  currency: string;
  timeZone: string;
  pending: boolean;
  onClose: () => void;
  onConfirm: (money: SettledDeposit) => void;
};

/** A held deposit given back or kept: the oldest one first, when there are two. */
export function SettleDepositDialog({
  open,
  sources,
  lost,
  ...rest
}: Props & {
  open: boolean;
  sources: DepositSource[];
  /** One sent and not surely answered: shown in place of the form. */
  lost?: ReactNode;
}) {
  const t = useTranslations("OrderActions.deposit");
  return (
    <OrderSheet open={open} onClose={rest.onClose} title={t("title")}>
      {open && (lost ?? (sources[0] && <SettleDepositForm source={sources[0]} {...rest} />))}
    </OrderSheet>
  );
}

/** What is still open on a charge: nothing once it is paid. */
const openOn = (c: ChargeView) =>
  c.status.kind === "due" ? (c.status.left ?? c.total) : 0;

export function SettleDepositForm({
  source,
  keep,
  only,
  suggested,
  currency,
  timeZone,
  pending,
  onClose,
  onConfirm,
}: Props & { source: DepositSource }) {
  const t = useTranslations("OrderActions.deposit");
  const tM = useTranslations("OrderActions.money");
  const f = useOrderFormat(currency, timeZone);
  const [kind, setKind] = useState<SettledDeposit["kind"]>(
    only ?? (keep === null ? "deposit_out" : "deposit_capture"),
  );
  const [amount, setAmount] = useSuggestedAmount(
    Math.min(source.left, keep === null ? (suggested ?? source.left) : openOn(keep)),
    currency,
  );
  const [method, setMethod] = useState<Money["method"]>("cash");
  const [key] = useState(() => crypto.randomUUID());
  const minor = parseMoney(amount, currency);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!minor || minor <= 0) return;
        onConfirm({
          kind,
          sourceId: source.id,
          amount: minor,
          method,
          note: null,
          idempotencyKey: key,
        });
      }}
    >
      <p className="mb-3 text-sm text-muted-foreground">
        {t("held", { amount: f.money(source.left), date: f.date(source.at) })}
      </p>
      <fieldset>
        <legend className="mb-1 text-sm font-medium">{t("what")}</legend>
        {(only ? [only] : (["deposit_out", "deposit_capture"] as const)).map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="radio"
              name="deposit-kind"
              checked={kind === k}
              onChange={() => setKind(k)}
            />
            {t(k)}
          </label>
        ))}
      </fieldset>
      <AmountField
        id="deposit-amount"
        label={tM("amount")}
        value={amount}
        onChange={setAmount}
        invalid={amount !== "" && (!minor || minor <= 0)}
      />
      {kind === "deposit_out" && <MethodField value={method} onChange={setMethod} />}
      {kind === "deposit_capture" && (
        <>
          <p className="mt-2 text-xs text-muted-foreground">{t("keptBecomesPayment")}</p>
          {/* Not on the charge it was opened from, then: said before the press. */}
          {keep?.olderOpen && (
            <p
              data-testid="deposit-oldest-first"
              className="mt-2 rounded-lg border border-highlight-border bg-highlight px-3 py-2.5 text-sm font-medium text-highlight-foreground"
            >
              {t("oldestFirst")}
            </p>
          )}
        </>
      )}
      <Footer
        pending={pending}
        onClose={onClose}
        confirm={t(`confirm.${kind}`)}
        disabled={!minor || minor <= 0}
      />
    </form>
  );
}
