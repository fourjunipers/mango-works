"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { PrintToSign, ShowAgreementPdf } from "@/components/agreement/agreement-pdf-links";
import { SendByEmail } from "@/components/mail/order-mail";
import { Chip, OrderCard } from "@/components/order/bits";
import { usePersonName } from "@/components/person-name";
import { Button } from "@/components/ui/button";
import type { Language } from "@/lib/agreement/form";
import { cn } from "@/lib/utils";
import { EraseSigned, LinkStanding, SendLink } from "./send-link";
import { amount, moment } from "@/lib/agreement/show";
import { agreementPaths, countingAgreement, otherName, type OrderAgreements, type SignedAgreement } from "@/lib/agreement/signed";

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
          <Signed signed={newest} timeZone={props.timeZone} nameOnOrder={agreements.nameOnOrder} />
        ) : (
          <p className="text-sm">{t("notSigned")}</p>
        )}
        {newest && (
          <div className="mt-2 flex flex-wrap gap-2">
            <LinkButton href={paths.view(newest.id)}>{t("open")}</LinkButton>
            {newest.to_check && <LinkButton href={paths.check(newest.id)}>{t("check")}</LinkButton>}
            <ShowAgreementPdf slug={slug} orderId={orderId} agreementId={newest.id} />
            <SendByEmail mailKey={`agreement:${newest.id}`} what={t("signedTitle")} />
          </div>
        )}
        {newest?.way === "link" && agreements.mayErase && (
          <EraseSigned key={newest.id} slug={slug} orderId={orderId} agreementId={newest.id} />
        )}
        <Give {...props} sends={agreements.sends && !props.pickedUp} />
        {agreements.sends && agreements.link && (
          <LinkStanding slug={slug} orderId={orderId} link={agreements.link} timeZone={props.timeZone} />
        )}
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
                  <Signed signed={one} timeZone={props.timeZone} nameOnOrder={agreements.nameOnOrder} short />
                  {!one.withdrawn_at && (
                    <span className="flex flex-wrap justify-end gap-1">
                      <LinkButton href={paths.view(one.id)}>{t("open")}</LinkButton>
                      <ShowAgreementPdf slug={slug} orderId={orderId} agreementId={one.id} />
                    </span>
                  )}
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

/** Who signed; in red, with the name on the order, when it was by link and under another one. */
function SignedBy({ signed, nameOnOrder, children }: { signed: SignedAgreement; nameOnOrder: string | null; children?: ReactNode }) {
  const t = useTranslations("Agreements");
  const other = otherName(signed, nameOnOrder);
  return (
    <p data-testid="signed-by" className={cn("font-medium wrap-anywhere", other !== null && "text-destructive")}>
      {other === null
        ? t("signedBy", { name: signed.signed_by ?? "" })
        : other
          ? t("otherName", { order: other, name: signed.signed_by ?? "" })
          : t("noNameOnOrder", { name: signed.signed_by ?? "" })}
      {children}
    </p>
  );
}

function Signed({
  signed,
  timeZone,
  nameOnOrder,
  short = false,
}: {
  signed: SignedAgreement;
  timeZone: string;
  nameOnOrder: string | null;
  short?: boolean;
}) {
  const t = useTranslations("Agreements");
  const locale = useLocale() as Language;
  const personName = usePersonName();
  const givenBy = personName(signed.given_by_name);
  const at = (iso: string) => moment(iso, timeZone, locale);
  if (signed.withdrawn_at) {
    const by = personName(signed.withdrawn_by_name);
    const time = at(signed.withdrawn_at);
    return (
      <p className="min-w-0 text-sm text-muted-foreground wrap-anywhere">
        {by ? t("withdrawnBy", { time, name: by }) : t("withdrawn", { time })}
      </p>
    );
  }
  return (
    <div className="min-w-0 text-sm">
      <SignedBy signed={signed} nameOnOrder={nameOnOrder}>
        {/* Only the newest counts, so only it is still to check. */}
        {!short && signed.to_check && (
          <>
            {" "}
            <Chip tone="highlight">{t("toCheck")}</Chip>
          </>
        )}
      </SignedBy>
      <p className="text-muted-foreground">{t("at", { time: at(signed.signed_at) })}</p>
      {!short && (
        <>
          {givenBy && <p className="text-muted-foreground">{t("givenBy", { name: givenBy })}</p>}
          {signed.starts_at && signed.ends_at && (
            <p className="mt-1">{t("dates", { from: at(signed.starts_at), to: at(signed.ends_at) })}</p>
          )}
          <p>{t("total", { amount: amount(signed.total, signed, locale) })}</p>
          <Cover signed={signed} />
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

/** Give to customer, and beside it Send to the customer's phone; or Add customer in their place; or why it can't be. */
function Give({ slug, orderId, timeZone, agreements, onAddCustomer, pickedUp, sends = false }: OrderAgreementProps & { sends?: boolean }) {
  const t = useTranslations("Agreements");
  /** What was pressed while a bike has no plate yet. */
  const [asks, setAsks] = useState<"give" | "send" | null>(null);
  /** A new number for each press of Send. */
  const [sending, setSending] = useState(0);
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
  const send = () => {
    setAsks(null);
    setSending((n) => n + 1);
  };
  const press = (what: "give" | "send") => (noPlate.length > 0 ? setAsks(what) : what === "give" ? give() : send());
  if (asks)
    return (
      <div role="alert" className="mt-3 rounded-lg border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground">
        <p>{t(asks === "give" ? "noPlate" : "noPlateSend", { names: [...new Set(noPlate)].join(", ") })}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button type="button" className={button} onClick={asks === "give" ? give : send}>
            {t(asks === "give" ? "giveAnyway" : "sendAnyway")}
          </Button>
          <Button type="button" variant="outline" className={button} onClick={() => setAsks(null)}>
            {t("back")}
          </Button>
        </div>
      </div>
    );
  return (
    <>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" variant="outline" className={button} data-testid="give-agreement" onClick={() => press("give")}>
          {t("give")}
        </Button>
        {sends && (
          <Button type="button" variant="outline" className={button} data-testid="send-agreement" onClick={() => press("send")}>
            {t("link.send")}
          </Button>
        )}
      </div>
      {sends && sending > 0 && (
        <SendLink key={sending} slug={slug} orderId={orderId} timeZone={timeZone} current={agreements.link?.state === "open" ? agreements.link.id : null} />
      )}
    </>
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
        <SignedBy signed={newest} nameOnOrder={agreements.read ? agreements.nameOnOrder : null} />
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
