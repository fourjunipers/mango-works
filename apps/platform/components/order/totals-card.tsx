import { useTranslations } from "next-intl";
import type { OrderTotals } from "@/lib/order-view";
import { OrderCard } from "./bits";
import { useOrderFormat } from "./format";

/**
 * The totals, bottom right (§9.2 › Layout): total, net and VAT once (answer
 * 6); list prices, price changes, a coupon and credits only when there are
 * any. Paid and due are in Payments, not here. The deposit is one quiet line,
 * never added to the total; its status lives in the Security deposit card.
 */
export function TotalsCard({
  totals,
  currency,
  timeZone,
}: {
  totals: OrderTotals;
  currency: string;
  timeZone: string;
}) {
  const t = useTranslations("OrderPage.totals");
  const f = useOrderFormat(currency, timeZone);
  const row = (label: string, value: string, className?: string) => (
    <>
      <dt className={className}>{label}</dt>
      <dd className={`text-right ${className ?? ""}`}>{value}</dd>
    </>
  );
  const adjusted =
    totals.priceChanges !== null ||
    totals.coupon !== null ||
    totals.credits !== null;
  return (
    <OrderCard title={t("title")}>
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 tabular-nums">
        {totals.listTotal !== null &&
          row(t("subtotal"), f.money(totals.listTotal))}
        {totals.priceChanges !== null &&
          row(t("priceChanges"), f.money(totals.priceChanges))}
        {totals.coupon !== null && row(t("coupon"), f.money(totals.coupon))}
        {totals.credits !== null && row(t("credits"), f.money(totals.credits))}
        {adjusted && <div className="col-span-2 my-1 border-t" />}
        {row(t("total"), f.money(totals.total), "text-lg font-bold")}
        {row(t("net"), f.money(totals.net), "text-muted-foreground")}
        {totals.vat.map((v) => (
          <div key={v.rateBp} className="contents">
            {row(
              t(totals.taxInclusive ? "vatIncluded" : "vatAdded", {
                rate: f.percent(v.rateBp),
              }),
              f.money(v.amount),
              "text-muted-foreground",
            )}
          </div>
        ))}
      </dl>
      {totals.deposit > 0 && (
        <p
          className="mt-3 flex justify-between gap-2 border-t border-dashed border-highlight-border pt-2.5 text-sm text-muted-foreground"
          data-testid="totals-deposit"
        >
          <span>{t("deposit")}</span>
          <span className="tabular-nums">{f.money(totals.deposit)}</span>
        </p>
      )}
    </OrderCard>
  );
}
