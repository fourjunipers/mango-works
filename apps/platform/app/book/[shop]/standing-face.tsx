"use client";

import { useLocale, useTranslations } from "next-intl";
import type { PageRead } from "@mango/booking/booking-page";
import type { PageStanding } from "@mango/booking/page-pay";
import { Button } from "@/components/ui/button";
import { pageMoney } from "@/lib/booking-page-words";
import { AskLink } from "./ask-link";
import { Done } from "./done";

/** Screen 3 after paying: how the booking stands, in the customer's words. */
export function StandingFace({
  standing,
  slow,
  currency,
  place,
  again = false,
  onPay,
  onAgain,
  busy = false,
  noPage = false,
}: {
  standing: PageStanding;
  /** Still not known after two minutes. */
  slow: boolean;
  currency: string;
  place: PageRead["place"];
  again?: boolean;
  /** "Go to payment" and "Start again", while nothing was paid yet. */
  onPay?: () => void;
  onAgain?: () => void;
  /** One of them was pressed. */
  busy?: boolean;
  /** The payment page didn't open. */
  noPage?: boolean;
}) {
  const t = useTranslations("Book");
  const locale = useLocale();
  if (standing.state === "not_found") return null;
  if (standing.state === "booked") return <Done booked={standing} currency={currency} place={place} again={again} />;
  if (standing.state === "waiting")
    return (
      <section role="status" className="space-y-3 rounded-lg border p-4">
        <h2 className="text-lg font-semibold">{t("pay.waiting")}</h2>
        {noPage && <p role="alert">{t("pay.no_page")}</p>}
        <Button type="button" className="h-12 w-full text-base" disabled={busy} onClick={onPay}>
          {t("pay.goPay")}
        </Button>
        <Button type="button" variant="outline" className="h-12 w-full text-base" disabled={busy} onClick={onAgain}>
          {t("pay.startAgain")}
        </Button>
      </section>
    );
  if (standing.state === "checking" || standing.state === "asking")
    return (
      <section role="status" className="space-y-2 rounded-lg border p-4">
        <h2 className="text-lg font-semibold">{t("pay.checking")}</h2>
        {standing.state === "checking" && <p className="font-semibold">{t("pay.dontPay")}</p>}
        {slow && <p>{t("pay.slow", { code: standing.code })}</p>}
      </section>
    );
  const title = { too_late: "pay.tooLateTitle", canceled: "pay.canceledTitle", changed: "pay.changedTitle", not_paid: null } as const;
  const heading = title[standing.state];
  return (
    <section
      role="alert"
      className="space-y-2 rounded-lg border border-highlight-border bg-highlight p-4 text-highlight-foreground"
    >
      {heading && <h2 className="text-lg font-semibold">{t(heading)}</h2>}
      <p>
        {standing.state === "too_late"
          ? t("pay.tooLate", { amount: pageMoney(standing.now, currency, locale) })
          : t(`pay.${standing.state}`)}
      </p>
      <AskLink place={place} label="WhatsApp" />
    </section>
  );
}
