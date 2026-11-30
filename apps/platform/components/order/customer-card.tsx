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

/** The customer card, top left (§9.1): name, contacts, earlier orders. */
export function CustomerCard({ customer }: { customer: CustomerView | null }) {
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
          <p className="text-[1.05rem] font-semibold">{customer.name}</p>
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
