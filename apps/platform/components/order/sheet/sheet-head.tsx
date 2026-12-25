"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { usePersonName } from "@/components/person-name";
import { holdRanOut } from "@/lib/order-page";
import { isOnlineChannel } from "@/lib/order-refusals";
import type { OrderStatus, OrderView } from "@/lib/order-view";
import { cn } from "@/lib/utils";
import { useSheetFormat } from "./sheet-format";

/** Colour is state: grey not yet, blue reserved, amber out or waiting, green done. */
const pill: Record<OrderStatus | "unsaved", string> = {
  unsaved: "border-dashed border-muted-foreground text-muted-foreground",
  draft: "border-muted-foreground text-muted-foreground",
  requested: "border-muted-foreground text-muted-foreground",
  held: "border-amber-700 text-amber-700 dark:border-amber-400 dark:text-amber-400",
  reserved: "border-transparent bg-info text-card",
  picked_up: "border-transparent bg-amber-700 text-card dark:bg-amber-400",
  mixed: "border-transparent bg-amber-700 text-card dark:bg-amber-400",
  returned: "border-transparent bg-leaf text-card",
  archived: "border-muted-foreground text-muted-foreground",
  canceled: "border-transparent bg-muted-foreground text-card",
};

/** The number, the page's one pill, the button and the dots; under them one grey line. */
export function SheetHead({
  title,
  status,
  statusText,
  bar,
  children,
}: {
  title: string;
  status: OrderStatus | "unsaved";
  statusText: string;
  /** SheetBar: beside the number, or at a phone's bottom edge. */
  bar: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-xl font-semibold tracking-tight lg:text-2xl">{title}</h1>
          <span
            data-testid="order-status"
            data-status={status}
            className={cn("inline-flex min-h-7 items-center rounded-full border px-3 text-sm font-semibold", pill[status])}
          >
            {statusText}
          </span>
        </div>
        {children}
      </div>
      {bar}
    </header>
  );
}

/** A saved order's head. */
export function OrderHead({ order, now, bar }: { order: OrderView; now: Date; bar: ReactNode }) {
  const t = useTranslations("OrderPage");
  const personName = usePersonName();
  const f = useSheetFormat(order.currency, order.timeZone);
  const parts = (["out", "reserved", "returned"] as const)
    .filter((k) => order.stageCounts[k] > 0)
    .map((k) =>
      t(({ out: "status.mixedOut", reserved: "status.mixedReserved", returned: "status.mixedReturned" } as const)[k], {
        count: order.stageCounts[k],
      }),
    );
  const statusText =
    order.status === "mixed"
      ? new Intl.ListFormat(f.locale, { type: "unit" }).format(parts)
      : t(`status.${order.status}`);
  const meta = [
    order.locationName,
    order.returnLocationName && t("header.returnTo", { place: order.returnLocationName }),
    t(`channel.${order.channel}`),
    order.createdBy !== null
      ? t("header.madeBy", { when: f.when(order.createdAt), name: personName(order.createdBy) ?? "" })
      : t("header.madeOnline", { when: f.when(order.createdAt) }),
  ].filter(Boolean);
  return (
    <SheetHead
      title={order.number === null ? t("header.unnumbered") : t("header.title", { number: order.number })}
      status={order.status}
      statusText={statusText}
      bar={bar}
    >
      <p className="mt-1 text-sm text-muted-foreground" data-testid="order-meta">
        {meta.join(" · ")}
      </p>
      {order.status === "held" && order.holdExpiresAt && !holdRanOut(order, now) && (
        <p className="mt-1 text-sm" data-testid="held-until">
          {t(isOnlineChannel(order.channel) ? "header.heldCanceled" : "header.heldDraft", {
            time:
              f.date(order.holdExpiresAt) === f.date(now.toISOString())
                ? f.time(order.holdExpiresAt)
                : f.when(order.holdExpiresAt),
          })}
        </p>
      )}
    </SheetHead>
  );
}
