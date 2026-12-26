"use client";

import { Menu } from "@base-ui/react/menu";
import { Ellipsis } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { SheetMain, SheetMenuItem, SheetSum, UnsavedMain } from "@/lib/order-sheet";
import { cn } from "@/lib/utils";
import type { OrderFormat } from "../format";

export type SheetBarProps = {
  main: SheetMain | UnsavedMain | null;
  menu: SheetMenuItem[];
  /** The sum's largest number: on a phone it stands beside the button. */
  total: SheetSum["total"] | null;
  /** When a hold made now ends, by the shop's clock: "Hold until 15:40". */
  holdEnds: string;
  f: OrderFormat;
  /** A call is on its way: the button waits. */
  pending?: boolean;
  /** Where the shop's tab bar is on a phone (its cookie): the bar stands above it. */
  tabBar?: "bottom" | "top";
  /**
   * Why the button is grey: beside it, on a phone where "To pay" stands, and
   * read out when it changes. Null: it isn't; left out: this page says none.
   */
  why?: string | null;
  /** The button's own id for the tests: an order not saved yet has another one. */
  testId?: string;
  onMain?: (main: SheetMain | UnsavedMain) => void;
  onMenu?: (item: SheetMenuItem) => void;
};

/**
 * The one filled button and the dots (one-order-page.md, sections 2 and 7).
 * There is one of each on the page: beside the order's number from 1024 px,
 * and below that at the phone's bottom edge, above the tab bar, with "To pay"
 * beside them. So it must stand in nothing that holds `fixed` (a transform, a
 * container query).
 */
export function SheetBar({ main, menu, total, holdEnds, f, pending = false, tabBar = "bottom", why, testId = "main-action", onMain, onMenu }: SheetBarProps) {
  const t = useTranslations("OrderPage");
  const words = useBarWords(f, holdEnds);
  if (!main && menu.length === 0) return null;
  // Not said twice: a button with the amount on it stands alone.
  const saysAmount = main && (("notPaid" in main && main.notPaid > 0) || ("amount" in main && main.action !== "take_payment"));
  const shown = total && total.amount > 0 && !saysAmount ? total : null;
  return (
    <div
      data-testid="sheet-bar"
      className={cn(
        "flex items-center gap-2 print:hidden",
        "max-lg:fixed max-lg:inset-x-0 max-lg:z-20 max-lg:border-t max-lg:bg-card max-lg:px-4 max-lg:py-2",
        tabBar === "bottom" ? "max-lg:bottom-[calc(3.5rem+env(safe-area-inset-bottom,0px))]" : "max-lg:bottom-0 max-lg:pb-safe",
      )}
    >
      {/* There before it has words, or a screen reader says nothing of them. */}
      {why !== undefined && (
        <span role="status" className="sr-only">
          {why}
        </span>
      )}
      {why ? (
        <p aria-hidden id="main-why" data-testid="main-why" className="min-w-0 flex-1 text-sm leading-tight break-words text-muted-foreground lg:max-w-64 lg:text-right">
          {why}
        </p>
      ) : shown ? (
        <p className="min-w-0 flex-1 leading-tight lg:hidden">
          <span className="block text-xs text-muted-foreground">{words.total(shown.kind)}</span>
          <span className="text-lg font-bold tabular-nums">{f.money(shown.amount)}</span>
        </p>
      ) : (
        !main && <span className="flex-1 lg:hidden" />
      )}
      {main && (
        <Button
          className={cn("h-auto min-h-11 px-4 py-1.5 whitespace-normal lg:min-h-9", !shown && !why && "max-lg:flex-1")}
          data-testid={testId}
          aria-describedby={why ? "main-why" : undefined}
          data-action={main.action}
          disabled={pending || ("waitsFor" in main && main.waitsFor !== null)}
          onClick={() => onMain?.(main)}
        >
          {words.main(main)}
        </Button>
      )}
      {menu.length > 0 && (
        <Menu.Root>
          <Menu.Trigger
            render={<Button variant="outline" className="size-11 lg:size-9" aria-label={t("header.more")} />}
          >
            <Ellipsis aria-hidden />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner align="end" sideOffset={6} className="z-50">
              <Menu.Popup className="min-w-56 rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg outline-none">
                {menu.map((item) => (
                  <Menu.Item
                    key={item.action}
                    data-testid={`menu-${item.action}`}
                    onClick={() => onMenu?.(item)}
                    className="flex min-h-11 cursor-default items-center rounded-md px-2.5 py-2 text-sm outline-none select-none data-highlighted:bg-muted lg:min-h-9"
                  >
                    {words.item(item)}
                  </Menu.Item>
                ))}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      )}
    </div>
  );
}

/** The words of the button, the dots and the largest number. */
export function useBarWords(f: OrderFormat, holdEnds: string) {
  const t = useTranslations("OrderSheet");
  const tPage = useTranslations("OrderPage");
  const tNew = useTranslations("NewOrderForm");

  const main = (m: SheetMain | UnsavedMain): string => {
    switch (m.action) {
      case "reserve":
        return "short" in m && m.short > 0 ? tNew("reserveShort", { count: m.short }) : tPage("main.reserve");
      // A hold becomes an order by the same word as a draft.
      case "confirm":
        return tPage("main.reserve");
      case "pick_up": {
        const amount = f.money(m.notPaid);
        if (m.productName)
          return m.notPaid > 0
            ? t("pickUpNamedNotPaid", { name: m.productName, amount })
            : tPage("main.pick_upNamed", { name: m.productName });
        return m.notPaid > 0 ? t("pickUpNotPaid", { amount }) : tPage("main.pick_up");
      }
      case "return":
        return m.productName ? tPage("main.returnNamed", { name: m.productName }) : tPage("main.return");
      case "take_payment":
        return tPage("payments.take");
      case "keep_deposit":
        return t("keepDeposit", { amount: f.money(m.amount) });
      case "give_back":
        return tPage("depositRule.giveBack", { amount: f.money(m.amount) });
      case "refund":
        return tPage("cancel.refund", { amount: f.money(m.amount) });
    }
  };

  const item = (i: SheetMenuItem): string => {
    switch (i.action) {
      case "hold":
        return tNew("hold", { time: holdEnds });
      case "save_draft":
        return tNew("draft");
      case "coupon":
        return t("addDiscount");
      case "return":
      case "return_early":
        return tPage(`rentalAction.${i.action}`);
      case "give_back":
        return tPage("depositRule.giveBack", { amount: f.money(i.amount) });
      case "revert":
        return i.step === "both" ? tPage("more.revert") : t(i.step === "pickup" ? "undoPickup" : "undoReturn");
      case "restore":
        return tPage("main.restore");
      default:
        return tPage(`more.${i.action}`);
    }
  };

  const total = (kind: SheetSum["total"]["kind"]) =>
    kind === "to_pay" ? tPage("depositRule.toPay") : kind === "too_much" ? tPage("paidTooMuch.label") : t("toGiveBack");

  return { main, item, total };
}
