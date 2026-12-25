"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { inputClass } from "@/components/form";
import type { RefundWay } from "@/lib/refund-way";
import { cn } from "@/lib/utils";

/** The order page's dialog parts: the footer, and the money fields. */

export const field = cn(inputClass, "w-full");

export function Footer({
  pending,
  onClose,
  confirm,
  disabled,
  destructive,
  locked,
  onConfirm,
}: {
  pending: boolean;
  onClose: () => void;
  confirm: string;
  disabled?: boolean;
  /** A confirm that has consequences said above it (issue 130). */
  destructive?: boolean;
  /** It is sending and must not be left (OrderSheet's `locked`). */
  locked?: boolean;
  /** Given: only this button saves; Enter in a box of the form doesn't. */
  onConfirm?: () => void;
}) {
  const t = useTranslations("OrderActions");
  return (
    <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <Button
        type="button"
        variant="outline"
        className="h-11 sm:h-9"
        disabled={locked}
        onClick={onClose}
      >
        {t("back")}
      </Button>
      <Button
        type={onConfirm ? "button" : "submit"}
        onClick={onConfirm}
        variant={destructive ? "destructive" : "default"}
        className="h-11 sm:h-9"
        disabled={pending || disabled}
      >
        {confirm}
      </Button>
    </div>
  );
}

export type Money = {
  amount: number;
  /** "terminal": the bank's card terminal on the counter, never for a deposit. */
  method: RefundWay;
  note: string | null;
  idempotencyKey: string;
};

export function MethodField({
  terminal = false,
  value,
  onChange,
}: {
  /** Offers "Credit card". A deposit's windows leave it out: the terminal never holds one. */
  terminal?: boolean;
  value: Money["method"];
  onChange: (m: Money["method"]) => void;
}) {
  const t = useTranslations("OrderPage.payments.method");
  const tA = useTranslations("OrderActions.money");
  return (
    <fieldset className="mt-3">
      <legend className="mb-1 text-sm font-medium">{tA("method")}</legend>
      <div className="flex flex-wrap gap-2">
        {(["cash", "transfer", ...(terminal ? ["terminal" as const] : []), "other"] as const).map((m) => (
          <label
            key={m}
            className="flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm has-checked:border-primary"
          >
            <input
              type="radio"
              name="method"
              value={m}
              checked={value === m}
              onChange={() => onChange(m)}
            />
            {t(m)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function AmountField({
  id,
  label,
  value,
  onChange,
  invalid,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  invalid: boolean;
}) {
  const t = useTranslations("OrderActions.money");
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        className={field}
        value={value}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      {invalid && (
        <p className="mt-1 text-xs text-destructive">{t("amountInvalid")}</p>
      )}
    </div>
  );
}
