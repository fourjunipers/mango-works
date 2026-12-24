"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { minorExponent, parseMoney } from "@/lib/money";
import {
  STAFF_TEXT_MAX,
  staffChargeReasons,
  type StaffChargeReason,
  type TypedCharge,
} from "@/lib/staff-charges";
import { field } from "./dialog-bits";

/**
 * What for, how much and the note: the same three on the order page's sheet
 * and on the mechanic's (extra charges, 20270101002950). One request key for
 * the whole time the sheet is open, so pressing again after a lost answer is
 * the same press and never a second charge.
 */
export function useChargeFields(currency: string) {
  const [reason, setReason] = useState<StaffChargeReason | null>(null);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const minor = parseMoney(amount, currency);
  const typedNote = note.trim() || null;
  /** What to send for this vehicle; null while something is still missing. */
  const typed = (unitId: string | null): TypedCharge | null =>
    unitId && reason && minor !== null && minor > 0 && (reason !== "other" || typedNote)
      ? { unitId, reason, amount: minor, note: typedNote, idempotencyKey }
      : null;
  return {
    reason,
    setReason,
    amount,
    setAmount,
    amountInvalid: amount !== "" && (minor === null || minor <= 0),
    note,
    setNote,
    typed,
  };
}

export function ChargeFields({
  fields: f,
  currency,
}: {
  fields: ReturnType<typeof useChargeFields>;
  currency: string;
}) {
  const t = useTranslations("StaffCharges");
  const tMoney = useTranslations("OrderActions.money");
  const needed = f.reason === "other";
  return (
    <>
      <fieldset>
        <legend className="mb-1 text-sm font-medium">{t("what")}</legend>
        <div className="flex flex-wrap gap-2">
          {staffChargeReasons.map((r) => (
            <label
              key={r}
              className="flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm has-checked:border-primary"
            >
              <input
                type="radio"
                name="charge-reason"
                value={r}
                checked={f.reason === r}
                onChange={() => f.setReason(r)}
              />
              {t(`reason.${r}`)}
            </label>
          ))}
        </div>
      </fieldset>
      <div>
        <label htmlFor="charge-amount" className="mb-1 block text-sm font-medium">
          {t("amount", { currency })}
        </label>
        <input
          id="charge-amount"
          inputMode={minorExponent(currency) > 0 ? "decimal" : "numeric"}
          autoComplete="off"
          className={field}
          value={f.amount}
          aria-invalid={f.amountInvalid || undefined}
          aria-describedby={f.amountInvalid ? "charge-amount-error" : undefined}
          onChange={(e) => f.setAmount(e.target.value)}
        />
        {f.amountInvalid && (
          <p id="charge-amount-error" className="mt-1 text-xs text-destructive">
            {tMoney("amountInvalid")}
          </p>
        )}
      </div>
      <TextBox
        id="charge-note"
        label={needed ? t("noteNeeded") : t("note")}
        value={f.note}
        onChange={f.setNote}
        required={needed}
      />
    </>
  );
}

/** A few lines of free text; Enter starts a new line and never saves. */
export function TextBox({
  id,
  label,
  value,
  onChange,
  required,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {label}
      </label>
      <textarea
        id={id}
        rows={2}
        className={`${field} h-auto min-h-16 py-2`}
        value={value}
        maxLength={STAFF_TEXT_MAX}
        aria-required={required || undefined}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}
