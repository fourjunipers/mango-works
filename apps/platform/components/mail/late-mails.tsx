"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { LateMail } from "@/lib/order-mail";
import { SendMail } from "./order-mail";

/**
 * On the Dashboard's Late tab: whose rental is past its end and can be
 * reminded by email. Read anew with the page; nothing goes by itself, and a
 * customer who was reminded is on it no more.
 */
export function LateMails({ slug, mails }: { slug: string; mails: LateMail[] }) {
  const t = useTranslations("OrderMail");
  if (mails.length === 0) return null;
  return (
    <section aria-label={t("lateList.title")} data-testid="late-mails" className="mb-3 min-w-0 rounded-lg border bg-card p-4">
      <h3 className="font-medium">
        {t("lateList.title")} · {mails.length}
      </h3>
      <ul className="mt-2 divide-y">
        {mails.map((mail) => (
          <li key={mail.key} className="flex flex-wrap items-center justify-between gap-x-4 py-1.5">
            <Link href={`/${slug}/orders/${mail.order_id}`} className="min-h-11 min-w-0 py-1 text-sm hover:underline">
              <span className="block wrap-anywhere">
                {[mail.name, t("lateList.order", { number: mail.order_number })].filter(Boolean).join(" · ")}
              </span>
              <span className="block wrap-anywhere text-muted-foreground">
                {[
                  mail.days === null ? t("lateList.ended") : t("lateList.days", { days: mail.days }),
                  ...mail.rentals.map((r) => [r.product_name, r.plate].filter(Boolean).join(" ")),
                ].join(" · ")}
              </span>
            </Link>
            <SendMail
              slug={slug}
              orderId={mail.order_id}
              timeZone={mail.timezone}
              mails={mail}
              offer={{ ...mail, refused: null }}
              what={`${t(`kind.${mail.kind as "end_of_rental" | "overdue_customer"}`)}, ${t("lateList.order", { number: mail.order_number })}`}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
