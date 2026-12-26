"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { revertChoices } from "@/lib/order-page";
import type { OrderView } from "@/lib/order-view";
import { Footer } from "./dialog-bits";
import { OrderSheet } from "./sheet";

export function RevertDialog({
  open,
  ...rest
}: {
  open: boolean;
  order: OrderView;
  pending: boolean;
  onClose: () => void;
  onConfirm: (choice: { rentalId: string; step: "pickup" | "return" }) => void;
}) {
  const t = useTranslations("OrderActions.revert");
  return (
    <OrderSheet open={open} onClose={rest.onClose} title={t("title")}>
      {open && <RevertForm {...rest} />}
    </OrderSheet>
  );
}

function RevertForm({
  order,
  pending,
  onClose,
  onConfirm,
}: {
  order: OrderView;
  pending: boolean;
  onClose: () => void;
  onConfirm: (choice: { rentalId: string; step: "pickup" | "return" }) => void;
}) {
  const t = useTranslations("OrderActions.revert");
  const choices = revertChoices(order.rentals);
  const [picked, setPicked] = useState(0);
  const choice = choices[picked];
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (choice) onConfirm(choice);
      }}
    >
      <p className="mb-3 text-sm text-muted-foreground">{t("intro")}</p>
      {order.charges.some((c) => c.kind === "staff_charge" && c.status.kind !== "void") && (
        <p className="mb-3 text-sm" data-testid="revert-charges-stay">
          {t("chargesStay")}
        </p>
      )}
      <fieldset className="flex flex-col gap-1">
        <legend className="sr-only">{t("title")}</legend>
        {choices.map((c, i) => (
          <label key={c.rentalId} className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="radio"
              name="revert"
              checked={picked === i}
              onChange={() => setPicked(i)}
            />
            {t(c.step, { name: c.productName })}
            {c.plate && <span className="font-mono text-xs">{c.plate}</span>}
          </label>
        ))}
      </fieldset>
      <Footer pending={pending} onClose={onClose} confirm={t("confirm")} disabled={!choice} />
    </form>
  );
}
