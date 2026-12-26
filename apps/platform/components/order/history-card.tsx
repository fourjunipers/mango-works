"use client";

import { useTranslations } from "next-intl";
import { usePersonName } from "@/components/person-name";
import { personIn } from "@/lib/member-name";
import { isStaffChargeReason } from "@/lib/staff-charges";
import { OrderCard } from "./bits";
import { useOrderFormat } from "./format";

/** One History entry as order_history() gives it (stage 7). */
export type HistoryEntry = {
  at: string;
  event: string;
  by: string | null;
  detail: Record<string, unknown>;
};

/** The events order_history() names; anything else is shown by its code. */
export const historyEvents = [
  "draft",
  "reserve",
  "add",
  "confirm",
  "save",
  "change_dates",
  "cancel",
  "cancel_rental",
  "unreserve",
  "restore",
  "swap_coupon",
  "assign",
  "move",
  "pick_up",
  "revert_pickup",
  "return",
  "revert_return",
  "extend",
  "swap",
  "return_early",
  "edit_return_time",
  "change_late_charge",
  "add_staff_charge",
  "void_staff_charge",
  "archive",
  "unarchive",
  "hold_expired",
  "expire",
  "payment",
  "refund",
  "withholding",
  "reversal",
  "chargeback",
  "credit_write_off",
  "credit_applied",
  "deposit_in",
  "deposit_out",
  "deposit_hold",
  "deposit_release",
  "deposit_capture",
  "change_line_price",
  "price_changed",
  "price_change_kept",
  "price_change_dropped",
  "price_change_restored",
  "set_deposit",
] as const;
type HistoryEvent = (typeof historyEvents)[number];

/** payments_method_check's ways of paying; a row with another says none. */
const ways = ["cash", "transfer", "card", "promptpay", "terminal", "deposit", "other"] as const;

const pers = ["hour", "day", "week", "month", "rental"] as const;

const isEvent = (e: string): e is HistoryEvent =>
  (historyEvents as readonly string[]).includes(e);

/**
 * Whether a person did an event that order_history() gives no name for: it
 * answers null for a person with no name and for no person alike, so the
 * event itself tells. A ledger row says its source, a cancellation who
 * cancelled, a new order its channel. A hold runs out by itself. An archive
 * by hand and the nightly job's look the same: read as the job's, which is
 * the usual one. Everything else named above only a member does.
 */
function byPerson({ event, detail }: HistoryEntry): boolean {
  if (typeof detail.source === "string") return detail.source === "staff";
  if (event === "cancel") return detail.cancelled_by !== "system";
  if (typeof detail.channel === "string")
    return detail.channel === "walk_in" || detail.channel === "phone";
  return (
    isEvent(event) && !["hold_expired", "expire", "archive"].includes(event)
  );
}

/**
 * The order's History (§9, S10): its own events from order_history(), in
 * time order, newest first, each in words with who did it, the amount of a
 * ledger row and the reason a member gave. No raw row is shown.
 */
export function HistoryCard({
  events,
  cancelNote = null,
  currency,
  timeZone,
}: {
  events: HistoryEntry[];
  /** The canceled order's reason in the shop's words: said at its last cancel. */
  cancelNote?: string | null;
  currency: string;
  timeZone: string;
}) {
  const t = useTranslations("OrderActions.history");
  const tWay = useTranslations("OrderPage.payments.method");
  const tPrice = useTranslations("NewOrderForm.price");
  const tStaff = useTranslations("StaffCharges");
  const f = useOrderFormat(currency, timeZone);
  const personName = usePersonName();
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
  /**
   * Issue 234 R-B (Mark, 15 Dec 2026): a return or a swap is recorded at
   * the time its preview priced it, which can be minutes before Confirm
   * reached the database (the event's own time): both are said whenever
   * they are not the same minute.
   */
  const recordedLine = (e: HistoryEntry) => {
    const recorded =
      e.event === "return" || e.event === "return_early"
        ? text(e.detail.returned_at)
        : e.event === "swap"
          ? text(e.detail.at)
          : null;
    if (!recorded) return null;
    const time = f.short(recorded);
    const confirmed = f.short(e.at);
    if (time === confirmed) return null;
    return (
      <span className="col-span-2 text-xs text-muted-foreground" data-testid="history-recorded">
        {t(e.event === "swap" ? "recordedSwap" : "recordedReturn", { time, confirmed })}
      </span>
    );
  };
  /** "Honda Click 125i: ฿220 a day (12% under the list), this month only". */
  const linePriceWords = (d: HistoryEntry["detail"]) => {
    const name = text(d.product_name) ?? "";
    if (d.back_to_list === true) return t("linePriceBack", { name });
    const per = pers.find((p) => p === d.per);
    if (!per || typeof d.each !== "number") return t("event.change_line_price");
    const bp = typeof d.percent_bp === "number" ? d.percent_bp : 0;
    return [
      t("linePrice", { name, price: tPrice(`each.${per}`, { price: f.money(d.each) }) }),
      bp !== 0 && ` (${t(bp < 0 ? "underList" : "overList", { percent: f.percent(Math.abs(bp)) })})`,
      d.scope === "month" && `, ${t("thisMonthOnly")}`,
    ]
      .filter(Boolean)
      .join("");
  };
  // The whole order's cancel says who; a single rental's does not.
  const lastCancel = events.findLast(
    (e) => e.event === "cancel" && typeof e.detail.cancelled_by === "string",
  );
  return (
    <OrderCard title={t("title")}>
      {events.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("none")}</p>
      ) : (
        <ol className="flex flex-col gap-2 text-sm" data-testid="history">
          {[...events].reverse().map((e, i) => {
            const amount =
              typeof e.detail.amount === "number" ? e.detail.amount : null;
            const way = ways.find((w) => w === e.detail.method);
            const by = personName(personIn(e.by, byPerson(e)));
            // An extra charge's reason is a code: said in words, as in Charges.
            const reason =
              (e.event === "add_staff_charge" || e.event === "void_staff_charge") &&
              isStaffChargeReason(e.detail.reason)
                ? tStaff(`reason.${e.detail.reason}`)
                : e === lastCancel && cancelNote
                  ? `"${cancelNote}"`
                  : (text(e.detail.reason) ?? text(e.detail.waive_reason));
            return (
              <li
                key={`${e.at}-${i}`}
                className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2"
                data-event={e.event}
              >
                <span>
                  {e.event === "set_deposit"
                    ? // The pencil (the deposit rule, plan 13.5): "Ploy set the
                      // deposit to ฿1,000"; who is said in the line below.
                      e.detail.deposit_mode === "none" || amount === null
                      ? t("depositSetNone")
                      : t("depositSet", { amount: f.money(amount) })
                    : e.event === "change_line_price"
                      ? linePriceWords(e.detail)
                    : e.event === "return" &&
                  e.detail.late === true &&
                  e.detail.free_booking === true
                    ? // Decision H: a free booking's late time is free too
                      // (charge rules CR4). order_history() must pass
                      // free_booking through for this line to show.
                      t("returnedLateFreeBooking")
                    : e.event === "return" &&
                        e.detail.late === true &&
                        e.detail.waived === true
                      ? t("returnedLateWaived")
                      : e.event === "return" &&
                          e.detail.late === true &&
                          e.detail.with_money === false
                        ? t("returnedLateNothingToPay")
                        : e.event === "price_change_kept" &&
                            typeof e.detail.percent_bp === "number"
                          ? // A change a re-price carried (review of PR 110, S1).
                            t(e.detail.percent_bp < 0 ? "priceChangeKeptOver" : "priceChangeKept", {
                              percent: f.percent(Math.abs(e.detail.percent_bp)),
                            })
                          : e.event === "reserve" && e.detail.hold === true
                            ? // A hold records the action "reserve" too
                              // (issue 333, point 6): order_history()
                              // passes its "hold" on. A row without the
                              // key says "Reserved".
                              t("event.hold")
                            : e.event === "restore" && e.detail.status === "booked"
                              ? // An online booking is reserved again at once.
                                t("restoredBooked")
                            : e.event === "reversal" && e.detail.source === "staff"
                              ? // Kept at the cancel, paid again by the restore.
                                t("keptBack")
                            : e.event === "save" && e.detail.customer_changed === true
                              ? // The one save that carries a customer is
                                // "Add customer" (none is ever changed).
                                t("customerAdded")
                            : e.detail.typed_wrong === true
                              ? // undo_payment(): no money was given back.
                                t(e.event === "deposit_out" ? "depositUndone" : "paymentUndone")
                            : isEvent(e.event)
                              ? t(`event.${e.event}`)
                            : e.event}
                  {amount !== null && e.event !== "set_deposit" && ` · ${f.money(amount)}`}
                  {way && ` · ${tWay(way)}`}
                  {reason && (
                    <span className="text-muted-foreground"> · {reason}</span>
                  )}
                </span>
                <span className="text-right text-xs text-muted-foreground tabular-nums">
                  {f.short(e.at)}
                </span>
                {recordedLine(e)}
                <span className="col-span-2 text-xs text-muted-foreground">
                  {by ? t("by", { name: by }) : t("bySystem")}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </OrderCard>
  );
}
