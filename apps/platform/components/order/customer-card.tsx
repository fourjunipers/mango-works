import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import type { CustomerView } from "@/lib/order-view";
import { Chip, OrderCard } from "./bits";

/** The country's name in the viewer's language; the code if it has none. */
function countryName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * What the customer card adds from the customer's profile (customer profiles
 * PR 2): the address the name opens, and "Do not rent" with its reason.
 */
export type CustomerCardProfile = {
  href: string;
  /** Null when it could not be read: the card says so. */
  doNotRent: boolean | null;
  reason: string | null;
};

/**
 * The customer card, top left (§9.1): name, contacts, earlier orders. With a
 * profile, the name opens it and a red "Do not rent" chip shows the reason:
 * a warning, nothing on the order is blocked. Without one, the card is
 * only the order's own.
 */
export function CustomerCard({
  customer,
  profile = null,
}: {
  customer: CustomerView | null;
  profile?: CustomerCardProfile | null;
}) {
  const t = useTranslations("OrderPage.customer");
  const locale = useLocale();
  return (
    <OrderCard title={t("title")}>
      {!customer ? (
        <>
          <p className="text-sm">{t("none")}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t("noneHelp")}</p>
        </>
      ) : (
        <div>
          <p className="text-[1.05rem] font-semibold break-words">
            {profile ? (
              <Link
                href={profile.href}
                className="inline-flex min-h-11 items-center underline underline-offset-4 sm:min-h-0"
              >
                {customer.name}
              </Link>
            ) : (
              customer.name
            )}
          </p>
          {profile?.doNotRent && (
            <p data-testid="do-not-rent" className="mt-1 text-sm">
              <Chip tone="bad">{t("doNotRent")}</Chip>{" "}
              <span className="break-words">{profile.reason}</span>
            </p>
          )}
          {profile?.doNotRent === null && (
            <p data-testid="do-not-rent-unread" className="mt-1 text-sm text-destructive">
              {t("flagUnread")}
            </p>
          )}
          <dl className="mt-1.5 mb-2.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
            {customer.phone && (
              <>
                <dt className="text-muted-foreground">{t("phone")}</dt>
                <dd className="break-words">
                  <a href={`tel:${customer.phone.replace(/[^\d+]/g, "")}`}>
                    {customer.phone}
                  </a>
                </dd>
              </>
            )}
            {customer.email && (
              <>
                <dt className="text-muted-foreground">{t("email")}</dt>
                <dd className="break-all">{customer.email}</dd>
              </>
            )}
            {customer.countryCode && (
              <>
                <dt className="text-muted-foreground">{t("country")}</dt>
                <dd>{countryName(customer.countryCode, locale)}</dd>
              </>
            )}
          </dl>
          <div className="flex flex-wrap gap-1.5">
            <Chip>{t("earlierOrders", { count: customer.earlierOrders })}</Chip>
            {customer.depositWaived && (
              <Chip tone="ok">{t("depositWaived")}</Chip>
            )}
            {customer.note && <Chip>{customer.note}</Chip>}
          </div>
        </div>
      )}
    </OrderCard>
  );
}
