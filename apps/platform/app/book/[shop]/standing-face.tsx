"use client";

import { useLocale, useTranslations } from "next-intl";
import type { PageRead } from "@mango/booking/booking-page";
import type { PageStanding } from "@mango/booking/page-pay";
import { pageMoney } from "@/lib/booking-page-words";
import { AskLink } from "./ask-link";
import { Done } from "./done";

/** The states with a face of their own. The two others go back to screens 1 and 2. */
export type Faced = Exclude<PageStanding, { state: "not_found" | "not_paid" }>;

/** Screen 3 after paying: how the booking stands, in the customer's words. */
export function StandingFace({
  standing,
  slow,
  currency,
  place,
  again = false,
}: {
  standing: PageStanding;
  /** Still checking after two minutes. */
  slow: boolean;
  currency: string;
  place: PageRead["place"];
  again?: boolean;
}) {
  const t = useTranslations("Book");
  const locale = useLocale();
  if (standing.state === "not_found" || standing.state === "not_paid") return null;
  if (standing.state === "booked") return <Done booked={standing} currency={currency} place={place} again={again} />;
  if (standing.state === "waiting" || standing.state === "checking")
    return (
      <section role="status" className="space-y-2 rounded-lg border p-4">
        <h2 className="text-lg font-semibold">{t("pay.checking")}</h2>
        <p className="font-semibold">{t("pay.dontPay")}</p>
        {slow && <p>{t("pay.slow", { code: standing.code })}</p>}
      </section>
    );
  const late = standing.state === "too_late";
  return (
    <section
      role="alert"
      className="space-y-2 rounded-lg border border-highlight-border bg-highlight p-4 text-highlight-foreground"
    >
      <h2 className="text-lg font-semibold">{t(late ? "pay.tooLateTitle" : "pay.canceledTitle")}</h2>
      <p>
        {standing.state === "too_late"
          ? t("pay.tooLate", { amount: pageMoney(standing.now, currency, locale) })
          : t("pay.canceled")}
      </p>
      <AskLink place={place} label="WhatsApp" />
    </section>
  );
}
