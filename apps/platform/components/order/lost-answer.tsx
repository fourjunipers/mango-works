"use client";

import { useMemo, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { Shown } from "@/lib/lost-answer";
import { Footer, type Money } from "./dialog-bits";
import { useOrderFormat } from "./format";
import { RefusalMessage } from "./refusal";
import type { SettledDeposit } from "./settle-deposit";
import type { UndoMoney } from "./undo-payment";

export type RefundMoney = Money & { paymentId?: string | null; owedAgain?: number };

/** Money as a dialog sent it: `kind` is the dialog's own. Money taken is lib/take-money.ts's. */
export type MoneySent =
  | { kind: "refund"; money: RefundMoney }
  | { kind: "deposit_settle"; money: SettledDeposit }
  | { kind: "undo_payment"; money: UndoMoney };

/** What it was: "Refund", "Give it back", … */
function useWhat() {
  const tM = useTranslations("OrderActions.money");
  const tD = useTranslations("OrderActions.deposit");
  const tU = useTranslations("OrderActions.undo");
  return (sent: MoneySent) => {
    switch (sent.kind) {
      case "refund":
        return tM("refundTitle");
      case "deposit_settle":
        return tD(sent.money.kind);
      case "undo_payment":
        return tU(sent.money.deposit ? "whatDeposit" : "what");
    }
  };
}

type Common = { currency: string; timeZone: string };

/**
 * In place of the dialog's form once an answer was lost, or while the money
 * is on its way and the dialog was opened again: what was sent, to be read
 * and not changed, and the press that sends the very same again. A new one
 * is started only from a dialog opened again, after a look at the order.
 */
export function LostAnswer({
  waiting: { sent, lost, reopened, reason },
  payments,
  currency,
  timeZone,
  pending,
  onClose,
  onAgain,
  onNew,
}: Common & {
  waiting: Shown<MoneySent>;
  /** The order's payments, to name the one a refund is of. */
  payments: { id: string; amount: number; receivedAt: string }[];
  pending: boolean;
  onClose: () => void;
  onAgain: () => void;
  onNew: () => void;
}) {
  const t = useTranslations("OrderActions.lost");
  const tM = useTranslations("OrderActions.money");
  const tMethod = useTranslations("OrderPage.payments.method");
  const f = useOrderFormat(currency, timeZone);
  const what = useWhat();
  // A new object for each answer: the message takes the focus again.
  const refusal = useMemo(
    () => ({ ok: false as const, reason: "no_answer", pending }),
    [pending],
  );
  const { money } = sent;
  const of =
    sent.kind === "refund" ? payments.find((p) => p.id === sent.money.paymentId) : undefined;
  const owedAgain = sent.kind === "refund" ? (sent.money.owedAgain ?? 0) : 0;
  const kept = sent.kind === "deposit_settle" && sent.money.kind === "deposit_capture";
  return (
    <form
      data-testid="lost-answer"
      className="flex flex-col gap-3 text-sm"
      onSubmit={(e) => e.preventDefault()}
    >
      {lost ? (
        <RefusalMessage refusal={refusal} action="money" currency={currency} timeZone={timeZone} />
      ) : (
        <p role="status" className="text-muted-foreground">
          {t("sending")}
        </p>
      )}
      {lost && reason === "not_allowed" && (
        <RefusalMessage
          refusal={{ ok: false, reason }}
          quiet
          currency={currency}
          timeZone={timeZone}
        />
      )}
      <dl className="rounded-lg border px-3 py-1">
        <Row label={t("what")}>{what(sent)}</Row>
        <Row label={tM("amount")}>
          <span className="font-semibold tabular-nums">{f.money(money.amount)}</span>
        </Row>
        {!kept && <Row label={tM("method")}>{tMethod(money.method)}</Row>}
        {of && (
          <Row label={tM("refundOf")}>
            {f.money(of.amount)} · {f.short(of.receivedAt)}
          </Row>
        )}
        {money.note && <Row label={t("note")}>{money.note}</Row>}
      </dl>
      {owedAgain > 0 && <p>{tM("refundOwedWarning", { amount: f.money(owedAgain) })}</p>}
      {reopened && lost && (
        <>
          <p>{t("look")}</p>
          <Button
            type="button"
            variant="outline"
            className="h-11 self-start sm:h-9"
            data-testid="lost-new"
            disabled={pending}
            onClick={onNew}
          >
            {t("startNew")}
          </Button>
        </>
      )}
      <Footer pending={pending} onClose={onClose} confirm={t("again")} onConfirm={onAgain} />
    </form>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 py-1.5">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/** At the top of the page while no dialog shows it: which money, and the way back to it. */
export function LostNotice({
  sent,
  currency,
  timeZone,
  onOpen,
}: Common & { sent: MoneySent; onOpen: () => void }) {
  const t = useTranslations("OrderActions.lost");
  const f = useOrderFormat(currency, timeZone);
  const what = useWhat();
  return (
    <div
      role="alert"
      data-testid="lost-notice"
      className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
    >
      <p>{t("notice", { what: what(sent), amount: f.money(sent.money.amount) })}</p>
      <Button type="button" variant="outline" className="h-11 sm:h-9" onClick={onOpen}>
        {t("open")}
      </Button>
    </div>
  );
}
