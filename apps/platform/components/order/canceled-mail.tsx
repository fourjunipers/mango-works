"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { CanceledMail } from "@/lib/canceled-mail";
import { useOrderFormat } from "./format";

/**
 * Under a canceled online booking: whether the customer was told by email,
 * and the button that tells them. It never goes by itself.
 */
export function CanceledMailNotice({
  mail,
  currency,
  timeZone,
  pending,
  onSend,
}: {
  mail: CanceledMail;
  currency: string;
  timeZone: string;
  pending: boolean;
  /** `again`: the last one may have arrived, and the line says so. */
  onSend: (again: boolean) => void;
}) {
  const t = useTranslations("OrderPage.canceled.mail");
  const f = useOrderFormat(currency, timeZone);
  const { state, at } = mail;
  const canSend = state === "offer" || state === "not_sent" || state === "unclear";
  return (
    <div
      data-testid="canceled-mail"
      className="-mt-1 mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border px-3 py-2.5 text-sm"
    >
      <p role="status" className="min-w-0">
        {state === "sent" ? t("sent", { time: at ? f.when(at) : "" }) : t(state)}
      </p>
      {canSend && (
        <Button type="button" variant="outline" className="h-11 sm:h-9" disabled={pending} onClick={() => onSend(state === "unclear")}>
          {t(state === "offer" ? "send" : "again")}
        </Button>
      )}
    </div>
  );
}
