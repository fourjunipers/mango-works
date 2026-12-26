"use client";

import { Menu } from "@base-ui/react/menu";
import { useTranslations } from "next-intl";
import { usePersonName } from "@/components/person-name";
import { Ellipsis } from "lucide-react";
import { Button } from "@/components/ui/button";
import type {
  MainAction,
  MoreActionKey,
  OrderStatus,
  OrderView,
} from "@/lib/order-view";
import { holdRanOut } from "@/lib/order-page";
import { isOnlineChannel, reservedAgain } from "@/lib/order-refusals";
import { withoutHiddenMore } from "@/lib/pilot-hide";
import { Chip, When, type Tone } from "./bits";
import { useOrderFormat } from "./format";

export const statusTone: Record<OrderStatus, Tone> = {
  held: "highlight",
  draft: "neutral",
  requested: "info",
  reserved: "info",
  picked_up: "highlight",
  returned: "ok",
  mixed: "highlight",
  archived: "neutral",
  canceled: "bad",
};

/**
 * The order page's header (§9.1, §9.2 › Layout): number and status, then the
 * order's pickup and return as the strongest thing on the page (with several
 * vehicles, the first pickup and the last return), then one quiet line with
 * the location, who made the order and the channel, a read-only badge. The
 * main action for the status on the right, the rest in "…".
 */
export function OrderHeader({
  order,
  now,
  pending = false,
  onMainAction,
  onMoreAction,
}: {
  order: OrderView;
  now: Date;
  /** A call is on its way: the main button waits. */
  pending?: boolean;
  onMainAction?: (main: MainAction) => void;
  onMoreAction?: (action: MoreActionKey) => void;
}) {
  const t = useTranslations("OrderPage");
  const personName = usePersonName();
  const f = useOrderFormat(order.currency, order.timeZone);
  const several =
    order.rentals.filter((r) => r.stage !== "canceled").length > 1;
  const { main } = order;
  // The pilot switch ("coupons") takes Change coupon out of the menu.
  const more = withoutHiddenMore(order.more);

  const statusText =
    order.status === "mixed"
      ? t("status.mixed", {
          parts: new Intl.ListFormat(f.locale, { type: "unit" }).format(
            (
              [
                ["out", "status.mixedOut"],
                ["reserved", "status.mixedReserved"],
                ["returned", "status.mixedReturned"],
              ] as const
            )
              .filter(([k]) => order.stageCounts[k] > 0)
              .map(([k, key]) => t(key, { count: order.stageCounts[k] })),
          ),
        })
      : t(`status.${order.status}`);

  const mainLabel = main
    ? (main.action === "pick_up" || main.action === "return") &&
      main.productName
      ? t(`main.${main.action}Named`, { name: main.productName })
      : t(`main.${main.action === "restore" && reservedAgain(order) ? "restoreOnline" : main.action}`)
    : null;

  return (
    <header className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0 flex-[1_1_22rem]">
        <p className="mb-0.5 text-xs text-muted-foreground">
          {t("header.orders")} ›
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">
            {order.number === null
              ? t("header.unnumbered")
              : t("header.title", { number: order.number })}
          </h1>
          <Chip tone={statusTone[order.status]} data-testid="order-status">
            {statusText}
          </Chip>
        </div>
        <div className="mt-2.5 flex flex-wrap items-end gap-x-5 gap-y-1.5">
          <When
            size="header"
            label={t(several ? "header.firstPickup" : "header.pickup")}
            value={f.when(order.firstPickupAt)}
          />
          <span
            aria-hidden
            className="pb-0.5 text-lg text-muted-foreground max-[420px]:hidden"
          >
            →
          </span>
          <When
            size="header"
            label={t(several ? "header.lastReturn" : "header.return")}
            value={f.when(order.lastReturnAt)}
          />
        </div>
        <p
          className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.78rem] text-muted-foreground [&>span+span]:before:mr-2 [&>span+span]:before:content-['·']"
          data-testid="order-meta"
        >
          <span>{order.locationName}</span>
          {order.returnLocationName && (
            <span>
              {t("header.returnTo", { place: order.returnLocationName })}
            </span>
          )}
          <span>
            {order.createdBy !== null
              ? t("header.madeBy", {
                  when: f.when(order.createdAt),
                  name: personName(order.createdBy) ?? "",
                })
              : t("header.madeOnline", { when: f.when(order.createdAt) })}
          </span>
          <span>
            <span
              title={t("header.channelHelp")}
              data-testid="order-channel"
              className={
                order.channel === "marketplace"
                  ? "rounded-full bg-leaf-soft px-1.5 font-medium text-leaf"
                  : undefined
              }
            >
              {t(`channel.${order.channel}`)}
            </span>
          </span>
          {/* What the shop's own online customers get in place of the number. */}
          {order.channel === "booking_page" && (
            <span className="font-mono" data-testid="order-code">
              {order.code}
            </span>
          )}
        </p>
        {order.status === "held" && order.holdExpiresAt && !holdRanOut(order, now) && (
          <p className="mt-1.5 text-sm" data-testid="held-until">
            {t(isOnlineChannel(order.channel) ? "header.heldCanceled" : "header.heldDraft", {
              time:
                f.date(order.holdExpiresAt) === f.date(now.toISOString())
                  ? f.time(order.holdExpiresAt)
                  : f.when(order.holdExpiresAt),
            })}
          </p>
        )}
      </div>
      <div className="flex w-full gap-2 sm:w-auto">
        {main && mainLabel && (
          <Button
            className="h-11 flex-1 px-4 sm:h-9 sm:flex-none"
            variant={main.action === "restore" ? "outline" : "default"}
            data-testid="main-action"
            disabled={pending}
            onClick={() => onMainAction?.(main)}
          >
            {mainLabel}
          </Button>
        )}
        {more.length > 0 && (
          <Menu.Root>
            <Menu.Trigger
              render={
                <Button
                  variant="outline"
                  className="size-11 sm:size-9"
                  aria-label={t("header.more")}
                />
              }
            >
              <Ellipsis aria-hidden />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner align="end" sideOffset={6} className="z-50">
                <Menu.Popup className="min-w-56 rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg outline-none">
                  {more.map((m) => (
                    <Menu.Item
                      key={m.action}
                      disabled={Boolean(m.disabledReason)}
                      onClick={() => onMoreAction?.(m.action)}
                      className="flex cursor-default flex-col rounded-md px-2.5 py-2 text-sm outline-none select-none data-highlighted:bg-muted data-disabled:text-muted-foreground"
                    >
                      {t(`more.${m.action}`)}
                      {m.disabledReason && (
                        <span className="text-xs">
                          {t(`why.${m.disabledReason}`)}
                        </span>
                      )}
                    </Menu.Item>
                  ))}
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        )}
      </div>
    </header>
  );
}
