"use client";

import { useTranslations } from "next-intl";

/** On an online booking whose "Booked" never reached the customer. */
export function BookedMailFailed() {
  return (
    <p
      data-testid="booked-mail-failed"
      className="mb-3 rounded-lg bg-highlight px-3 py-2.5 text-sm text-highlight-foreground"
    >
      {useTranslations("OrderPage")("bookedMailFailed")}
    </p>
  );
}
