"use client";

import { useTranslations } from "next-intl";
import { useUnpaid } from "./typing";

/** Back from the payment page with nothing paid, and the bike no longer chosen: said on top. */
export function Unpaid() {
  const t = useTranslations("Book");
  const [unpaid] = useUnpaid();
  return unpaid ? (
    <p role="alert" className="rounded-md border border-highlight-border bg-highlight p-3 text-highlight-foreground">
      {t("pay.not_paid")}
    </p>
  ) : null;
}
