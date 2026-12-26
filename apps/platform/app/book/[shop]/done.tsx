"use client";

import { useEffect, useRef } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { PageRead } from "@mango/booking/booking-page";
import type { Booked } from "@/lib/booking-page-memory";
import { pageMoney, pageTime } from "@/lib/booking-page-words";
import { AskLink } from "./ask-link";

/** Screen 3: the code, when, what is due at pickup, and where. */
export function Done({
  booked,
  currency,
  place,
  again = false,
}: {
  booked: Booked;
  currency: string;
  place: PageRead["place"];
  /** Shown again on a later visit: on top of the page, without taking the focus. */
  again?: boolean;
}) {
  const t = useTranslations("Book");
  const locale = useLocale();
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (again) return;
    window.scrollTo(0, 0);
    top.current?.focus();
  }, [again]);
  const money = (minor: string) => pageMoney(minor, currency, locale);
  return (
    <section aria-label={t("done.title")} className="space-y-4 rounded-lg border p-4">
      <div ref={top} tabIndex={-1} role="status" className="outline-none">
        <h2 className="text-lg font-semibold">{t("done.title")}</h2>
        <p className="mt-1">{t("done.code")}</p>
        <p className="mt-1 text-4xl font-bold tracking-widest" data-code>
          {booked.code}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">{t("done.picture")}</p>
      </div>
      <div>
        <p className="font-medium break-words">
          {booked.bikes > 1 && `${booked.bikes} × `}
          {booked.bike}
        </p>
        <p>{t("done.from", { when: pageTime(booked.from, locale) })}</p>
        <p>{t("done.to", { when: pageTime(booked.to, locale) })}</p>
      </div>
      <Sums sums={booked} money={money} />
      <div>
        {place.address && <p className="break-words whitespace-pre-line">{place.address}</p>}
        <p className="flex flex-wrap gap-x-5">
          {place.maps_url && (
            <a
              href={place.maps_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-11 items-center text-sm font-medium text-primary-text underline underline-offset-4"
            >
              {t("done.map")}
            </a>
          )}
          {place.whatsapp && <AskLink place={place} label="WhatsApp" />}
          {place.phone && <AskLink place={{ ...place, whatsapp: null }} label="" />}
        </p>
      </div>
    </section>
  );
}

/**
 * Total, deposit and what is due at pickup; the two last only where there is a deposit.
 * Where something is paid when booking: that, what is left, and what is due at
 * pickup. Every figure comes from the server; nothing is added up here.
 */
export function Sums({
  sums,
  money,
}: {
  sums: Pick<Booked, "total" | "deposit" | "bring" | "now" | "rest">;
  money: (minor: string) => string;
}) {
  const t = useTranslations("Book");
  const row = (label: string, value: string, strong = false) => (
    <div className={`flex justify-between gap-4 ${strong ? "font-semibold" : ""}`}>
      <dt>{label}</dt>
      <dd>{money(value)}</dd>
    </div>
  );
  return (
    <dl className="space-y-1">
      {row(t("sums.total"), sums.total, true)}
      {sums.now !== undefined && sums.rest !== undefined && (
        <>
          {row(t("sums.now"), sums.now)}
          {sums.deposit !== "0" && row(t("sums.rest"), sums.rest)}
          {sums.deposit !== "0" && row(t("sums.deposit"), sums.deposit)}
          {row(t("sums.due"), sums.bring, true)}
        </>
      )}
      {sums.now === undefined && sums.deposit !== "0" && (
        <>
          {row(t("sums.deposit"), sums.deposit)}
          {row(t("sums.bring"), sums.bring, true)}
        </>
      )}
    </dl>
  );
}
