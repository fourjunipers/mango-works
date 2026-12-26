"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import type { OrderView } from "@/lib/order-view";
import { field, Footer } from "./dialog-bits";
import { useOrderFormat } from "./format";
import { OrderSheet } from "./sheet";

export type Step = "archive" | "unarchive" | "unreserve" | "restore" | "write_off";

export function StepDialog({
  open,
  ...rest
}: {
  open: Step | null;
  order: OrderView;
  archiveDays: number | null;
  pending: boolean;
  onClose: () => void;
  onConfirm: (step: Step, note: string | null) => void;
}) {
  const t = useTranslations("OrderActions.step");
  return (
    <OrderSheet open={open !== null} onClose={rest.onClose} title={open ? t(`${open}.title`) : ""}>
      {open && <StepForm step={open} {...rest} />}
    </OrderSheet>
  );
}

function StepForm({
  step,
  order,
  archiveDays,
  pending,
  onClose,
  onConfirm,
}: {
  step: Step;
  order: OrderView;
  archiveDays: number | null;
  pending: boolean;
  onClose: () => void;
  onConfirm: (step: Step, note: string | null) => void;
}) {
  const t = useTranslations("OrderActions.step");
  const f = useOrderFormat(order.currency, order.timeZone);
  const [note, setNote] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onConfirm(step, note.trim() || null);
      }}
    >
      <p className="text-sm text-muted-foreground">
        {t(`${step}.intro`, { amount: f.money(order.payments.credit) })}
      </p>
      {step === "unarchive" && archiveDays !== null && (
        <p className="mt-2 text-sm text-muted-foreground" data-testid="unarchive-days">
          {t("unarchive.again", { days: archiveDays })}
        </p>
      )}
      {step === "write_off" && (
        <div className="mt-3">
          <label htmlFor="write-off-note" className="mb-1 block text-sm font-medium">
            {t("write_off.note")}
          </label>
          <input
            id="write-off-note"
            className={field}
            value={note}
            maxLength={2000}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
      )}
      <Footer pending={pending} onClose={onClose} confirm={t(`${step}.confirm`, { amount: f.money(order.payments.credit) })}
      />
    </form>
  );
}
