"use client";

import { useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { PrintToSign, ShowAgreementPdf } from "@/components/agreement/agreement-pdf-links";
import { Chip, OrderCard } from "@/components/order/bits";
import { usePersonName } from "@/components/person-name";
import { Button } from "@/components/ui/button";
import type { Language } from "@/lib/agreement/form";
import { amount, moment } from "@/lib/agreement/show";
import { agreementPaths, countingAgreement, type OrderAgreements, type SignedAgreement } from "@/lib/agreement/signed";

/**
 * The rental agreement on an order: the Agreement card, and one line in the
 * pickup form. Both need only this, so any order page can place them. A shop
 * that never saved terms (`agreements` null) sees nothing of it.
 */
export type OrderAgreementProps = {
  slug: string;
  orderId: string;
  /** The shop's: a signature's time is shown in it. */
  timeZone: string;
  agreements: OrderAgreements | null;
  /** Opens "Add customer"; left out when the order can't get one. */
  onAddCustomer?: () => void;
  /** A bike of it was handed over: why no customer can be added. */
  pickedUp: boolean;
};

export function AgreementCard(props: OrderAgreementProps) {
  const { agreements, slug, orderId } = props;
  const t = useTranslations("Agreements");
  if (!agreements) return null;
  if (!agreements.read)
    return (
      <OrderCard title={t("title")}>
        <p className="text-sm text-destructive">{t("unread")}</p>
      </OrderCard>
    );
  const newest = countingAgreement(agreements);
  const older = agreements.agreements.filter((one) => one !== newest);
  const paths = agreementPaths(slug, orderId);
  return (
    <div data-testid="agreement-card">
      <OrderCard title={t("title")}>
        {newest ? (
          <Signed signed={newest} timeZone={props.timeZone} />
        ) : (
          <p className="text-sm">{t("notSigned")}</p>
        )}
        {newest && (
          <div className="mt-2 flex flex-wrap gap-2">
            <LinkButton href={paths.view(newest.id)}>{t("open")}</LinkButton>
            {newest.to_check && <LinkButton href={paths.check(newest.id)}>{t("check")}</LinkButton>}
            <ShowAgreementPdf slug={slug} orderId={orderId} agreementId={newest.id} />
          </div>
        )}
        <Give {...props} />
        {!newest && (
          <div className="mt-2 empty:hidden">
            <PrintToSign slug={slug} orderId={orderId} languages={agreements.languages} />
          </div>
        )}
        {older.length > 0 && (
          <section aria-label={t("older")} className="mt-4 border-t pt-3">
            <h3 className="text-sm font-medium">{t("older")}</h3>
            <ul className="mt-1 divide-y">
              {older.map((one) => (
                <li key={one.id} className="flex items-center justify-between gap-3 py-1">
                  <Signed signed={one} timeZone={props.timeZone} short />
                  <span className="flex flex-wrap justify-end gap-1">
                    <LinkButton href={paths.view(one.id)}>{t("open")}</LinkButton>
                    <ShowAgreementPdf slug={slug} orderId={orderId} agreementId={one.id} />
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </OrderCard>
    </div>
  );
}

const LinkButton = ({ href, children }: { href: string; children: string }) => (
  <Link
    href={href}
    className="inline-flex min-h-11 shrink-0 items-center rounded-lg border px-3 text-sm font-medium hover:bg-muted sm:min-h-9"
  >
    {children}
  </Link>
);

function Signed({ signed, timeZone, short = false }: { signed: SignedAgreement; timeZone: string; short?: boolean }) {
  const t = useTranslations("Agreements");
  const locale = useLocale() as Language;
  const givenBy = usePersonName()(signed.given_by_name);
  const at = (iso: string) => moment(iso, timeZone, locale);
  return (
    <div className="min-w-0 text-sm">
      <p className="font-medium wrap-anywhere">
        {t("signedBy", { name: signed.signed_by })} {/* Only the newest counts, so only it is still to check. */}
        {!short && signed.to_check && <Chip tone="highlight">{t("toCheck")}</Chip>}
      </p>
      <p className="text-muted-foreground">{t("at", { time: at(signed.signed_at) })}</p>
      {!short && (
        <>
          {givenBy && <p className="text-muted-foreground">{t("givenBy", { name: givenBy })}</p>}
          {signed.starts_at && signed.ends_at && (
            <p className="mt-1">{t("dates", { from: at(signed.starts_at), to: at(signed.ends_at) })}</p>
          )}
          <p>{t("total", { amount: amount(signed.total, signed, locale) })}</p>
          <Cover signed={signed} />
          {(signed.drive === "not_there" || signed.drive === "coming") && (
            <p data-testid="agreement-drive" className="mt-1 text-muted-foreground">
              {t(signed.drive === "coming" ? "driveComing" : "driveNot")}
            </p>
          )}
        </>
      )}
    </div>
  );
}

function Cover({ signed }: { signed: SignedAgreement }) {
  const t = useTranslations("Agreements.cover");
  return signed.answer === "not_asked" ? null : (
    <p data-testid="agreement-cover" className="font-medium">
      {t(signed.answer)}
    </p>
  );
}

/** Give to customer; or Add customer in its place; or why it can't be. */
function Give({ slug, orderId, agreements, onAddCustomer, pickedUp }: OrderAgreementProps) {
  const t = useTranslations("Agreements");
  const [asks, setAsks] = useState(false);
  if (!agreements?.read) return null;
  const { refused, noPlate } = agreements;
  const button = "h-11 sm:h-9";
  if (refused === "no_customer")
    return onAddCustomer ? (
      <div className="mt-3">
        <p className="text-sm text-muted-foreground">{t("noCustomer")}</p>
        <Button type="button" variant="outline" className={`mt-2 ${button}`} data-testid="agreement-add-customer" onClick={onAddCustomer}>
          {t("addCustomer")}
        </Button>
      </div>
    ) : (
      <p className="mt-2 text-sm text-muted-foreground">{t(pickedUp ? "cantAdd" : "noneCantAdd")}</p>
    );
  if (refused)
    return (
      <p data-testid="agreement-refused" className="mt-2 text-sm text-muted-foreground">
        {refused === "order_canceled" || refused === "customer_deleted" || refused === "hold_expired"
          ? t(`refused.${refused}`)
          : t("refused.other")}
      </p>
    );
  // A full page load: Back, reload and closing then all leave the filled page, and the browser asks.
  const give = () => window.location.assign(agreementPaths(slug, orderId).give);
  if (asks)
    return (
      <div role="alert" className="mt-3 rounded-lg border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground">
        <p>{t("noPlate", { names: [...new Set(noPlate)].join(", ") })}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button type="button" className={button} onClick={give}>
            {t("giveAnyway")}
          </Button>
          <Button type="button" variant="outline" className={button} onClick={() => setAsks(false)}>
            {t("back")}
          </Button>
        </div>
      </div>
    );
  return (
    <Button
      type="button"
      variant="outline"
      className={`mt-3 ${button}`}
      data-testid="give-agreement"
      onClick={() => (noPlate.length > 0 ? setAsks(true) : give())}
    >
      {t("give")}
    </Button>
  );
}

/** One line at the top of the pickup form. A warning only: it stops no pickup. */
export function PickupAgreement(props: OrderAgreementProps) {
  const t = useTranslations("Agreements");
  const { agreements } = props;
  if (!agreements) return null;
  const newest = countingAgreement(agreements);
  if (newest)
    return (
      <div data-testid="pickup-agreement" className="mb-4 rounded-lg border p-3 text-sm">
        <p className="font-medium wrap-anywhere">{t("signedBy", { name: newest.signed_by })}</p>
        <Cover signed={newest} />
      </div>
    );
  return (
    <div
      data-testid="pickup-agreement"
      className="mb-4 rounded-lg border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground"
    >
      <p className="font-medium">{t(agreements.read ? "pickupNone" : "unread")}</p>
      <Give {...props} />
    </div>
  );
}
