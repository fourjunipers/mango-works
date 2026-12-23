import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Chip, Plate, type Tone } from "@/components/order/bits";
import { statusTone } from "@/components/order/order-header";
import { formatMoney } from "@/lib/money";
import { listWhen, type OrderListRow, type PaymentStatus } from "@/lib/order-list";

const paymentTone: Record<PaymentStatus, Tone> = {
  none: "neutral",
  unpaid: "bad",
  partly_paid: "highlight",
  paid: "ok",
  credit: "info",
};

/**
 * One order in a list: the Orders tab, and a customer's rental history
 * (customer_orders() answers order_list()'s own row). The history leaves the
 * customer's name out: the page is about them.
 */
export function OrderRow({
  row,
  slug,
  now,
  timeZone,
  showCustomer = true,
}: {
  row: OrderListRow;
  slug: string;
  now: Date;
  timeZone: string;
  showCustomer?: boolean;
}) {
  const t = useTranslations("Orders");
  const tOrder = useTranslations("OrderPage");
  const locale = useLocale();
  // The year only when it isn't this one (in the shop's zone): listWhen().
  const when = (iso: string) => listWhen(iso, now, timeZone, locale);
  return (
    <li data-testid="order-row" data-number={row.number}>
      <Link
        href={`/${slug}/orders/${row.id}`}
        className="grid gap-x-4 gap-y-1 px-4 py-3 hover:bg-muted/50 lg:grid-cols-[8rem_minmax(0,1fr)_minmax(0,13rem)_minmax(0,1fr)_13rem] lg:items-center"
      >
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="font-semibold tabular-nums">#{row.number}</span>
          <Chip tone={statusTone[row.status]}>
            {row.status === "mixed" ? t("mixed") : tOrder(`status.${row.status}`)}
          </Chip>
        </span>
        <span className="min-w-0">
          {showCustomer && (
            <span className="block truncate font-medium">
              {row.customer_name ?? t("noCustomer")}
            </span>
          )}
          <span className="flex flex-wrap gap-1 pt-0.5">
            <span className="text-xs text-muted-foreground">
              {tOrder(`channel.${row.channel}`)}
            </span>
            {row.overdue && <Chip tone="bad">{t("flags.overdue")}</Chip>}
            {row.at_risk && <Chip tone="bad">{t("flags.atRisk")}</Chip>}
            {row.shortage && <Chip tone="highlight">{t("flags.shortage")}</Chip>}
          </span>
        </span>
        <span className="text-sm tabular-nums">
          {row.first_pickup_at && row.last_return_at
            ? `${when(row.first_pickup_at)} → ${when(row.last_return_at)}`
            : "—"}
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-1 text-sm">
          {row.plates.map((p) => (
            <Plate key={p}>{p}</Plate>
          ))}
          <span className="truncate text-muted-foreground">
            {row.products.join(", ")}
          </span>
        </span>
        <span className="flex items-center gap-2 lg:flex-col lg:items-end lg:gap-0.5">
          <span className="font-semibold tabular-nums">
            {formatMoney(row.total, row.currency, locale)}
          </span>
          <Chip tone={paymentTone[row.payment_status]}>
            {row.payment_status === "unpaid" || row.payment_status === "partly_paid"
              ? t("owing", {
                  status: t(`payment.${row.payment_status}`),
                  amount: formatMoney(row.balance, row.currency, locale),
                })
              : t(`payment.${row.payment_status}`)}
          </Chip>
        </span>
      </Link>
    </li>
  );
}
