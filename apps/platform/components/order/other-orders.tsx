"use client";

import { Popover } from "@base-ui/react/popover";
import { useTranslations } from "next-intl";
import { CalendarRange } from "lucide-react";
import type { OtherOrderView } from "@/lib/order-view";
import { Chip, Plate } from "./bits";
import { useOrderFormat } from "./format";
import { stageTone } from "./order-lines";

/**
 * A product's other orders over a line's dates (§9.1 › Mapping: stage 7's
 * read). `orders` undefined while it is being read; the page reads it when
 * the card first opens (`onOpen`). `orderHref` makes each order a link.
 */
export function OtherOrdersList({
  orders,
  currency,
  timeZone,
  orderHref,
}: {
  orders: OtherOrderView[] | undefined;
  currency: string;
  timeZone: string;
  orderHref?: (orderId: string) => string;
}) {
  const t = useTranslations("OrderPage");
  const f = useOrderFormat(currency, timeZone);
  if (orders === undefined)
    return (
      <p className="text-sm text-muted-foreground">
        {t("otherOrders.loading")}
      </p>
    );
  if (orders.length === 0)
    return (
      <p className="text-sm text-muted-foreground">{t("otherOrders.none")}</p>
    );
  return (
    <ul className="flex flex-col gap-2">
      {orders.map((o) => {
        const number =
          o.number === null
            ? t("otherOrders.unnumbered")
            : t("otherOrders.number", { number: o.number });
        return (
          <li key={o.orderId} className="text-sm" data-testid="other-order">
            <div className="flex flex-wrap items-center gap-1.5">
              {orderHref ? (
                <a
                  href={orderHref(o.orderId)}
                  className="font-semibold text-primary-text underline-offset-2 hover:underline"
                >
                  {number}
                </a>
              ) : (
                <span className="font-semibold">{number}</span>
              )}
              <span>{o.customerName ?? t("otherOrders.noCustomer")}</span>
              {o.plate && <Plate>{o.plate}</Plate>}
              <Chip tone={stageTone[o.stage]}>{t(`stage.${o.stage}`)}</Chip>
            </div>
            <p className="text-xs text-muted-foreground tabular-nums">
              {f.when(o.pickupAt)} → {f.when(o.returnAt)}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The hover card: opens on hover with a pointer, on a tap on a phone, and
 * with Enter or Space from the keyboard.
 */
export function OtherOrdersHoverCard({
  productName,
  onOpen,
  ...list
}: Parameters<typeof OtherOrdersList>[0] & {
  productName: string;
  onOpen?: () => void;
}) {
  const t = useTranslations("OrderPage.otherOrders");
  return (
    <Popover.Root
      onOpenChange={(open) => {
        if (open) onOpen?.();
      }}
    >
      <Popover.Trigger
        openOnHover
        delay={250}
        className="inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-xs text-primary-text underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <CalendarRange aria-hidden className="size-3.5" />
        {t("trigger")}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={6} className="z-50">
          <Popover.Popup className="w-[min(22rem,calc(100vw-2rem))] rounded-lg border bg-popover p-3 text-popover-foreground shadow-lg outline-none">
            <Popover.Title className="mb-2 text-sm font-semibold">
              {t("title", { name: productName })}
            </Popover.Title>
            <OtherOrdersList {...list} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
