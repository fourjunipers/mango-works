"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { PaymentMethod } from "@/lib/order-view";
import type { Undoable } from "@/lib/undo-payment";
import { Footer } from "./dialog-bits";
import { useOrderFormat } from "./format";
import { OrderSheet } from "./sheet";

/** An undo as it was sent; what isn't its id or its key is for the words alone. */
export type UndoMoney = {
  paymentId: string;
  deposit: boolean;
  amount: number;
  method: PaymentMethod;
  receivedAt: string;
  hasPaper: boolean;
  note: null;
  idempotencyKey: string;
};

/** The one word on a payment's own row; `rowId` is the row it is about. */
export function UndoButton({ rowId, onClick }: { rowId: string; onClick: () => void }) {
  const t = useTranslations("OrderActions.undo");
  return (
    <Button
      type="button"
      variant="ghost"
      className="-ml-3 h-11 px-3 sm:h-8"
      aria-describedby={rowId}
      onClick={onClick}
    >
      {t("undo")}
    </Button>
  );
}

type Props = {
  currency: string;
  timeZone: string;
  pending: boolean;
  onClose: () => void;
  onConfirm: (sent: UndoMoney) => void;
};

/**
 * "Take back ฿5,000, cash, 14:02?": the question is the window's title. Under
 * it only what staff must still do by hand: the bank's terminal, a printed paper.
 */
export function UndoPaymentDialog({ payment, ...rest }: Props & { payment: Undoable }) {
  const t = useTranslations("OrderActions.undo");
  const f = useOrderFormat(rest.currency, rest.timeZone);
  return (
    <OrderSheet
      open
      onClose={rest.onClose}
      title={t(payment.kind === "deposit_in" ? "askDeposit" : "ask", {
        amount: f.money(payment.amount),
        way: t(`way.${payment.method}`),
        time: f.time(payment.receivedAt),
      })}
    >
      <Ask payment={payment} {...rest} />
    </OrderSheet>
  );
}

function Ask({ payment, pending, onClose, onConfirm }: Props & { payment: Undoable }) {
  const t = useTranslations("OrderActions.undo");
  // One key for as long as the window is open: a second press is the same undo.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  return (
    <>
      {payment.method === "terminal" && <p className="mb-2">{t("bank")}</p>}
      {payment.hasPaper && <p className="mb-2">{t("paper")}</p>}
      <Footer
        pending={pending}
        onClose={onClose}
        confirm={t("undo")}
        onConfirm={() =>
          onConfirm({
            paymentId: payment.id,
            deposit: payment.kind === "deposit_in",
            amount: payment.amount,
            method: payment.method,
            receivedAt: payment.receivedAt,
            hasPaper: payment.hasPaper,
            note: null,
            idempotencyKey,
          })
        }
      />
    </>
  );
}
