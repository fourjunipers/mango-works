"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { usePersonName } from "@/components/person-name";
import {
  sheetDates, sheetLines, sheetMain, sheetMenu, sheetSum,
  type SheetInput, type SheetMain, type SheetMenuItem, type UnsavedMain,
} from "@/lib/order-sheet";
import { isOnlineHold } from "@/lib/order-refusals";
import type { OrderView, RentalActionKey, RentalView } from "@/lib/order-view";
import type { CustomerCardProfile } from "../customer-card";
import type { OrderFormat } from "../format";
import { useSheetFormat } from "./sheet-format";
import type { LineRemoval } from "../line-remove";
import { SheetBar } from "./sheet-bar";
import { OrderHead } from "./sheet-head";
import { SheetLines } from "./sheet-lines";
import { SheetSide } from "./sheet-side";
import { SheetSum, type SumHandlers } from "./sheet-sum";
import { SheetWho, WhoCustomer, WhoDates } from "./sheet-who";

/**
 * The sheet: one white surface, divided by thin lines and space. A saved
 * order and one not saved yet are put on the same one. Below 1024 px it is
 * one column and leaves room for SheetBar at the bottom edge; what takes the
 * focus there stops above the bar, also with a phone's keyboard up.
 */
export function SheetFrame({
  head, note, who, lines, sum, side,
}: {
  head: ReactNode;
  /** Under the head: a refusal, a cancel, a hold that ran out. */
  note?: ReactNode;
  who: ReactNode;
  lines: ReactNode;
  sum: ReactNode;
  side?: ReactNode;
}) {
  return (
    <div data-testid="order-sheet" className="rounded-lg bg-card px-4 py-4 max-lg:-mx-4 max-lg:mb-8 max-lg:rounded-none max-lg:[&_:is(a,button,input)]:scroll-mb-36 lg:px-7 lg:py-6">
      {head}
      {note && <div className="mt-3 flex flex-col gap-2 text-sm empty:hidden">{note}</div>}
      <div className="mt-4 border-t pt-4 lg:grid lg:grid-cols-[minmax(0,1fr)_17.5rem] lg:gap-x-8">
        <div className="min-w-0">
          {who}
          <div className="mt-4 border-t pt-4">{lines}</div>
          {sum && <div className="border-t pt-3">{sum}</div>}
        </div>
        {side && <div className="min-w-0 max-lg:mt-4 lg:border-l lg:pl-6">{side}</div>}
      </div>
    </div>
  );
}

export type SheetHandlers = SumHandlers & {
  onMain?: (main: SheetMain) => void;
  /** Every item of the dots, Cancel order too: its window is the page's. */
  onMenu?: (item: SheetMenuItem) => void;
  /** Also the dates and Extend at the top, for an order's only bike. */
  onRentalAction?: (rentalId: string, action: RentalActionKey) => void;
  onAddCustomer?: () => void;
};

/**
 * A saved order on the sheet (one-order-page.md, sections 2 and 15.2).
 * Presentational: what shows is worked out by lib/order-sheet.ts, and every
 * press calls what is handed in, which opens today's windows.
 */
export function OrderSheetView({
  input, handlers = {}, holdEnds, pending = false, tabBar, profile, search, removal, linesNote,
  rentalBelow, banner, agreement, history, paperUnder, depositPapers,
}: {
  input: SheetInput;
  handlers?: SheetHandlers;
  /** When a hold made now ends, by the shop's clock (a draft's "Hold until"). */
  holdEnds: string;
  pending?: boolean;
  tabBar?: "bottom" | "top";
  profile?: CustomerCardProfile | null;
  /** ProductSearch; shown only while products can be added. */
  search?: ReactNode;
  removal?: LineRemoval;
  linesNote?: ReactNode;
  rentalBelow?: (rental: RentalView) => ReactNode;
  banner?: ReactNode;
  agreement?: ReactNode;
  history?: ReactNode;
  paperUnder?: (paymentId: string) => ReactNode;
  depositPapers?: ReactNode;
}) {
  const t = useTranslations("OrderPage");
  const { order } = input;
  const f = useSheetFormat(order.currency, order.timeZone);
  const h = handlers;
  const main = sheetMain(input);
  const sum = sheetSum(input);
  const dates = sheetDates(input);
  const step = (rentalId: string | null, action: RentalActionKey) =>
    rentalId && h.onRentalAction ? () => h.onRentalAction?.(rentalId, action) : undefined;
  return (
    <SheetFrame
      head={
        <OrderHead
          order={order}
          now={input.now}
          bar={
            <SheetBar
              main={main}
              menu={sheetMenu(input)}
              total={sum.total}
              holdEnds={holdEnds}
              f={f}
              pending={pending}
              tabBar={tabBar}
              onMain={(pressed: SheetMain | UnsavedMain) => {
                if (!("waitsFor" in pressed)) h.onMain?.(pressed);
              }}
              onMenu={h.onMenu}
            />
          }
        />
      }
      note={
        (banner || order.cancel || isOnlineHold(order)) && (
          <>
            {banner}
            {isOnlineHold(order) && <p data-testid="online-hold">{t("onlineHold")}</p>}
            {order.cancel && <Canceled cancel={order.cancel} f={f} />}
          </>
        )
      }
      who={
        <SheetWho
          customer={<WhoCustomer customer={order.customer} profile={profile} onAdd={h.onAddCustomer} />}
          dates={
            <WhoDates
              order={order}
              change={step(dates.change, "change_dates")}
              extend={step(dates.extend, "extend")}
            />
          }
        />
      }
      lines={
        <SheetLines
          order={order}
          lines={sheetLines(input)}
          search={search}
          removal={removal}
          note={linesNote}
          rentalBelow={rentalBelow}
          onRentalAction={h.onRentalAction}
        />
      }
      sum={<SheetSum sum={sum} totals={order.totals} main={main} f={f} handlers={h} archived={order.status === "archived"} />}
      side={
        <SheetSide
          payments={order.payments}
          f={f}
          notes={order.notes}
          agreement={agreement}
          history={history}
          paperUnder={paperUnder}
          depositPapers={depositPapers}
        />
      }
    />
  );
}

/** When, by whom and why. "Shop request" is what is stored when staff say nothing: no reason. */
function Canceled({ cancel, f }: { cancel: NonNullable<OrderView["cancel"]>; f: OrderFormat }) {
  const t = useTranslations("OrderPage.canceled");
  const recordedBy = usePersonName()(cancel.recordedBy);
  return (
    <>
      <p role="status">
        {cancel.by === "shop" && cancel.reason === "shop_request"
          ? t("plain", { time: f.when(cancel.at) })
          : t("banner", {
              time: f.when(cancel.at),
              who: t(`who.${cancel.by}`),
              reason: t(`reason.${cancel.reason}`),
            })}
        {recordedBy && ` ${t("recordedBy", { name: recordedBy })}`}
      </p>
      {cancel.note && (
        <p data-testid="cancel-note" className="break-words whitespace-pre-line">
          {t("note", { note: cancel.note })}
        </p>
      )}
    </>
  );
}
