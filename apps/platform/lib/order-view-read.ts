/**
 * platform.order_view()'s answer (migration 20261204000100, Phase 3 stage 7)
 * mapped onto the order page's view model (lib/order-view.ts), so stage 9
 * connects the components PR 91 built to real data without redesigning
 * them. The read gives facts; the few rules of what the page offers are
 * here, as pure functions of those facts:
 *
 *   - the badge: the stored intent, a booked order's derived state in its
 *     place, `new` as held;
 *   - extras are rentals in the database (parent_rental_id) and lines on
 *     their vehicle's row on the page;
 *   - a charge's name and where it stands (paid, due past/today/future,
 *     credit, nothing, void), from order_money's per-charge sums;
 *   - due now / due later: open charges due by now, and the rest; deposits
 *     are never in either (decision 37);
 *   - the deposit: one entry per rental asking for one, with the order's
 *     deposit rows as its events. The ledger's deposit rows name no rental,
 *     so with several deposits asked (rentals' and the order's own) their
 *     events can't be told apart: they are shown as one deposit together
 *     (never as owed once anything was taken); more held than is asked is
 *     shown on that entry as what is left to hand back, and a deposit
 *     taken when nothing asks for one any more is still shown, as what is
 *     left to hand back; an order with no rental shows its own deposit;
 *   - the actions, each only when the database would take it (the `may`
 *     flags come from staff_may() and the roles).
 *
 * Fields the read cannot supply are named in docs/PROGRESS.md (stage 7):
 * CustomerView.depositWaived (no such column: always false), DepositView.topUp
 * (a swap's deposit difference is not stored: always null), MoreAction and
 * RentalAction reasons beyond the ones below, PaymentsView's "paid" time per charge (ChargeStatus.paid.at: null).
 */
import type { SavedPencil } from "./line-price-words";
import { personIn } from "./member-name";
import { isLate } from "./order-change-rules";
import { isOnlineChannel, isOnlineHold } from "./order-refusals";
import { rulesFromStored, type StoredChargeRules } from "@mango/booking/charge-rules";
import { isLongSpan } from "@mango/core/booked-charges";
import { rentalDays } from "@mango/core/rental-days";
import {
  depositToGiveBack,
  depositWord,
  type DepositCoverage,
  type DepositMode,
} from "./deposit-rule";
import type {
  ChargeKind,
  ChargeName,
  ChargeStatus,
  ChargeView,
  DepositEvent,
  DepositEventType,
  DepositSumView,
  DepositView,
  LineKind,
  LineView,
  MainAction,
  MoreAction,
  OrderChannel,
  OrderStatus,
  OrderView,
  PaymentEntry,
  PaymentKind,
  PaymentMethod,
  RentalAction,
  RentalStage,
  RentalView,
} from "./order-view";

// ------------------------------------------------------------ the read's answer

type Units = {
  unit_id: string;
  plate: string | null;
  label: string | null;
  status: string;
}[];

export type OrderViewRead = {
  ok: true;
  order: {
    id: string;
    number: number | null;
    code: string;
    status: string;
    state: string;
    channel: OrderChannel;
    currency: string;
    time_zone: string | null;
    location_name: string | null;
    created_at: string;
    /** Who made it, by id; the name beside it is null for a person with none. */
    created_by?: string | null;
    created_by_name: string | null;
    hold_expires_at: string | null;
    /** The server recorded money after the hold ran out; a read of before has none. */
    money_after_hold_at?: string | null;
    notes: string | null;
    coupon_amount: number | null;
    canceled_at: string | null;
    cancelled_by: "customer" | "shop" | "system" | null;
    /** Not from order_view(): read beside it (readCancelNote()). */
    cancel_note?: string | null;
    cancel_reason:
      | "expired"
      | "customer_request"
      | "shop_request"
      | "no_show"
      | "other"
      | null;
    cancel_recorded_by_name: string | null;
    /**
     * The charge rules the order was made with (orders.charge_rules, fixed
     * then): every later pricing of the order uses them (charge-rules-plan
     * §7.1). Absent on an order view from before CR2: the default rules.
     */
    charge_rules?: StoredChargeRules | null;
  };
  customer: {
    id: string;
    name: string;
    phone: string | null;
    email: string | null;
    nationality: string | null;
    notes: string | null;
    completed_rentals: number;
  } | null;
  rentals: {
    id: string;
    parent_rental_id: string | null;
    product_id: string;
    product_name: string;
    /**
     * The rental's product now (issue 333, point 3): the bike a swap, or a
     * unit moved to another model, left it on. product_id and product_name
     * stay as booked. Absent on an order view from before migration
     * 20270101001000: the booked product then (currentOf()).
     */
    current_product_id?: string | null;
    current_product_name?: string | null;
    product_type: string;
    status: string;
    stage: RentalStage;
    starts_at: string;
    ends_at: string;
    picked_up_at: string | null;
    returned_at: string | null;
    units: Units;
    shortage: boolean;
    overdue: boolean;
    at_risk: { reason: string }[];
  }[];
  lines: {
    id: string;
    charge_id: string;
    rental_id: string | null;
    kind: LineKind;
    product_id: string | null;
    product_name: string | null;
    period_start: string | null;
    period_end: string | null;
    closed_at: string | null;
    quantity: number;
    list_price: number | null;
    amount: number;
    discount_total?: number;
    deposit?: number;
    tax_rate_bp?: number | null;
    tax_inclusive: boolean | null;
    override_reason: string | null;
    /** A staff price change, with or without its reason (override_by set). */
    price_changed: boolean;
    note: string | null;
    periods: { unit?: string; count?: number } | null;
    void: boolean;
    /**
     * Not from order_view(): a late charge's hourly part-day, read from the
     * line's stored snapshot beside it (lib/late-hours-data.ts, CR4).
     */
    late_hours?: { hours: number; hourly: number; capped: boolean; day_price: number } | null;
  }[];
  /**
   * Not from order_view(): the lines whose price this member may change here
   * (lib/line-price-saved.ts); left out when there is none to ask for.
   */
  pencils?: SavedPencil[];
  charges: {
    id: string;
    kind: ChargeKind;
    status: "open" | "void";
    due_at: string | null;
    priced_at: string;
    created_at: string;
    total: number;
    deposit?: number;
    rate_groups: { rate_bp?: number | null; vat?: number | string }[];
  }[];
  money: {
    balance: number;
    open: number;
    credit: number;
    paid: number;
    charges: {
      charge_id: string;
      status: string;
      total: number;
      allocated: number;
      open: number;
      settled: boolean;
      due: string;
      from_credit: number;
    }[];
  };
  payments: {
    id: string;
    kind: PaymentKind;
    method: PaymentMethod | null;
    amount: number;
    received_at: string;
    /** "staff" is a person's; a provider's and the system's are nobody's. */
    source?: "staff" | "provider" | "system";
    recorded_by_name: string | null;
    /** Taken back by a "reversal" row of its own. */
    reversed?: boolean;
    vat: number | null;
  }[];
  deposits: {
    required: { rental_id: string; amount: number }[];
    order_required: number;
    required_total: number;
    /**
     * The deposit rule (migration 20270101003740): which of the pencil's
     * choices is on, what was covered once, what is still to pay, and what
     * is in hand as money and as open card holds. Absent on a read from
     * before it.
     */
    mode?: DepositMode;
    covered?: number;
    due?: number;
    held?: number;
    holds_open?: number;
    /** What covers which bikes, for a window's sentence (lib/deposit-rule.ts). */
    coverage?: DepositCoverage;
    taken: {
      mode: "hold" | "charge";
      /** What is still held of it (money or a card hold) to hand back. */
      left: number;
      events: { type: DepositEventType; at: string; amount: number }[];
    }[];
  };
  settings: {
    late_return_grace_minutes: number;
    time_step_minutes: number;
    /** From charge rules CR2 (order_view()); a read without it means the default. */
    no_show_wait_minutes?: number;
  };
  may: {
    change_price: boolean;
    waive_late_charge: boolean;
    edit_return_time: boolean;
    revert: boolean;
    refund: boolean;
    write_off_credit: boolean;
    archive: boolean;
  };
};

// ------------------------------------------------------------ helpers

const num = (v: number | string | null | undefined) =>
  v === null || v === undefined ? 0 : Number(v);

/** The calendar day of an instant in a time zone, "YYYY-MM-DD". */
function dayIn(iso: string | Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(typeof iso === "string" ? new Date(iso) : iso);
}

/** Where a due date stands against the shop's today. */
function when(dueAt: string, now: Date, timeZone: string) {
  const due = dayIn(dueAt, timeZone);
  const today = dayIn(now, timeZone);
  return due < today ? "past" : due === today ? "today" : "future";
}

export function displayStatus(status: string, state: string): OrderStatus {
  if (status === "new") return "held";
  if (status === "booked") return state as OrderStatus;
  return status as OrderStatus;
}

/**
 * A vehicle rental that pricing splits into months: longer than
 * LONG_RENTAL_DAYS by the order's charge rules, by pricing's own rule
 * (isLongSpan(), packages/core). Its order's charges are named "Month n";
 * the Swap dialog says "later months" for it (issue 333).
 */
export function isLongRental(
  r: Pick<OrderViewRead["rentals"][number], "product_type" | "starts_at" | "ends_at">,
  order: Pick<OrderViewRead["order"], "time_zone" | "charge_rules">,
): boolean {
  const start = new Date(r.starts_at);
  const end = new Date(r.ends_at);
  return (
    r.product_type === "vehicle" &&
    start.getTime() < end.getTime() &&
    isLongSpan({
      start,
      end,
      timeZone: order.time_zone ?? "UTC",
      rules: rulesFromStored(order.charge_rules),
    })
  );
}

/**
 * The Swap dialog's words for the later charges a swap prices again (issue
 * 333): "later months" on a long rental, "later periods" on any other (an
 * Extend's period after the day booked). Only the words: the count sent
 * and checked is the preview's laterMonths, whatever it is called.
 */
export function swapLaterKey(
  r: Pick<OrderViewRead["rentals"][number], "product_type" | "starts_at" | "ends_at"> | undefined,
  order: Pick<OrderViewRead["order"], "time_zone" | "charge_rules">,
): "swap.laterMonths" | "swap.laterPeriods" {
  return r && isLongRental(r, order) ? "swap.laterMonths" : "swap.laterPeriods";
}

/**
 * Rental days as priced: the count of a period line that spans the whole
 * rental (its period starts and ends with the rental), else the rental's
 * days by the order's charge rules (charge-rules-plan §2.2). A line over
 * part of it (the first day before an Extend, a paid line kept after a
 * shortening) counts only its own part (issue 333).
 */
function daysOfRental(
  r: OrderViewRead["rentals"][number],
  lines: OrderViewRead["lines"],
  order: OrderViewRead["order"],
): number {
  const at = (iso: string | null) => (iso === null ? NaN : Date.parse(iso));
  const period = lines.find(
    (l) =>
      l.rental_id === r.id &&
      l.kind === "period" &&
      !l.void &&
      at(l.period_start) === at(r.starts_at) &&
      at(l.period_end) === at(r.ends_at),
  );
  if (period?.periods?.unit === "day" && period.periods.count)
    return period.periods.count;
  const start = new Date(r.starts_at);
  const end = new Date(r.ends_at);
  if (!(start.getTime() < end.getTime())) return 1;
  return Math.max(
    1,
    rentalDays(start, end, {
      timeZone: order.time_zone ?? "UTC",
      rules: rulesFromStored(order.charge_rules),
    }),
  );
}

/**
 * The customer's orders before this one (issue 333): completed_rentals()
 * counts their non-canceled orders with a returned booked vehicle rental,
 * this one included once it has one, so this one is taken off by the same
 * test. Never below 0. completed_rentals() itself is untouched: the
 * returning-customer discount reads it.
 */
function earlierOrders(read: OrderViewRead): number {
  const n = read.customer?.completed_rentals ?? 0;
  const counted =
    read.order.status !== "canceled" &&
    read.rentals.some(
      (r) =>
        r.status === "booked" &&
        r.product_type === "vehicle" &&
        r.returned_at !== null,
    );
  return Math.max(0, counted ? n - 1 : n);
}

// ------------------------------------------------------------ the mapping

/**
 * The read without any ฿0 difference: one only stores a booking re-price's
 * returning-discount decision (issue 122) and is never a charge to show,
 * owed or due. order_view() and the money leave it out already
 * (platform_private.is_flag_only_charge()); this keeps the page from ever
 * showing one whatever the read holds.
 */
/**
 * The model the screen names wherever it means the bike (issue 333, point 3;
 * Mark, 20 Dec 2026): the rental's current product, the booked one when the
 * read gives none. Charges, lines and snapshots keep the booked names.
 */
function currentOf(r: OrderViewRead["rentals"][number]): {
  id: string;
  name: string;
} {
  return {
    id: r.current_product_id ?? r.product_id,
    name: r.current_product_name ?? r.product_name,
  };
}

function withoutFlagCharges(read: OrderViewRead): OrderViewRead {
  const hidden = new Set(
    read.charges.filter((c) => c.kind === "difference" && Number(c.total) === 0).map((c) => c.id),
  );
  if (hidden.size === 0) return read;
  return {
    ...read,
    charges: read.charges.filter((c) => !hidden.has(c.id)),
    lines: read.lines.filter((l) => !hidden.has(l.charge_id)),
    money: { ...read.money, charges: read.money.charges.filter((m) => !hidden.has(m.charge_id)) },
  };
}

export function orderViewFrom(raw: OrderViewRead, now: Date): OrderView {
  const read = withoutFlagCharges(raw);
  const o = read.order;
  const timeZone = o.time_zone ?? "UTC";
  const status = displayStatus(o.status, o.state);
  const top = read.rentals.filter((r) => r.parent_rental_id === null);
  const byId = new Map(read.rentals.map((r) => [r.id, r]));
  const topOf = (rentalId: string | null): string | null => {
    let r = rentalId ? byId.get(rentalId) : undefined;
    while (r?.parent_rental_id) r = byId.get(r.parent_rental_id);
    return r?.id ?? null;
  };
  const vehicles = top.filter((r) => r.product_type === "vehicle");
  const live = top.filter((r) => r.stage !== "canceled");

  // Charges: names, in due order.
  const moneyOf = new Map(read.money.charges.map((m) => [m.charge_id, m]));
  // Each charge is judged by its own rental (issue 333, Mark, 20 Dec 2026):
  // a booking, period or extension charge is a month only when the rental
  // its period lines name is a long vehicle rental (pricing's own rule,
  // isLongRental()) with at least one period charge. A flat-priced long
  // rental (no period charge) keeps "Booking"; a period charge of any other
  // rental (a swap re-issuing an extension) is a "Rental period". A charge
  // with no period line is a month when the order has a monthly rental.
  const periodLinesOf = (chargeId: string) =>
    read.lines.filter(
      (l) => l.charge_id === chargeId && l.kind === "period" && l.rental_id,
    );
  const monthlyRentals = new Set(
    vehicles
      .filter(
        (r) =>
          isLongRental(r, o) &&
          read.charges.some((c) => {
            if (c.kind !== "period") return false;
            // A period charge the read gives no period line for counts for
            // every long rental, as its months are numbered among them all.
            const own = periodLinesOf(c.id);
            return own.length === 0 || own.some((l) => topOf(l.rental_id) === r.id);
          }),
      )
      .map((r) => r.id),
  );
  // The rental a month charge is numbered by: the first of its period lines
  // on a monthly rental.
  const rentalOfCharge = new Map<string, string>();
  for (const c of read.charges) {
    const l = periodLinesOf(c.id).find((x) => monthlyRentals.has(topOf(x.rental_id) ?? ""));
    if (l?.rental_id) rentalOfCharge.set(c.id, l.rental_id);
  }
  // A long rental's months, numbered by their distinct due dates: a month
  // voided and issued again (a swap's re-priced months) keeps its number.
  const isMonth = (c: OrderViewRead["charges"][number]) =>
    (c.kind === "booking" || c.kind === "period" || c.kind === "extension") &&
    (rentalOfCharge.has(c.id) ||
      (periodLinesOf(c.id).length === 0 && monthlyRentals.size > 0));
  // Each long rental's months run from its own pickup (PR 102), so a month
  // is numbered among the month charges of the rental its period lines
  // name (the first, for a charge over several rentals that start
  // together), by distinct due date. A charge with no period line (an
  // extension) is numbered among all of the order's month charges.
  const dueOf = (c: OrderViewRead["charges"][number]) =>
    Date.parse(c.due_at ?? c.created_at);
  const monthCharges = read.charges.filter(isMonth);
  const ranked = (charges: typeof monthCharges) =>
    [...new Set(charges.map(dueOf))].sort((a, b) => a - b);
  const allDues = ranked(monthCharges);
  const monthOf = new Map(
    monthCharges.map((c) => {
      const rental = rentalOfCharge.get(c.id);
      const dues = rental
        ? ranked(
            monthCharges.filter((x) =>
              read.lines.some(
                (l) =>
                  l.charge_id === x.id &&
                  l.kind === "period" &&
                  l.rental_id === rental,
              ),
            ),
          )
        : allDues;
      return [c.id, dues.indexOf(dueOf(c)) + 1] as const;
    }),
  );
  // The read lists them as money pays them: the oldest due first.
  const olderOpen = (id: string) =>
    read.money.charges
      .slice(0, Math.max(0, read.money.charges.findIndex((x) => x.charge_id === id)))
      .some((x) => x.status !== "void" && x.total > 0 && x.open > 0);
  const charges: ChargeView[] = read.charges.map((c) => {
    let name: ChargeName;
    if (monthOf.has(c.id)) name = { kind: "month", n: monthOf.get(c.id)! };
    else if (c.kind === "booking") name = { kind: "booking" };
    else if (c.kind === "swap") name = { kind: "swap", at: c.priced_at };
    else if (c.kind === "period") name = { kind: "period" };
    else name = { kind: c.kind };
    const m = moneyOf.get(c.id);
    const dueAt = c.due_at ?? c.created_at;
    let chargeStatus: ChargeStatus;
    if (c.status === "void") chargeStatus = { kind: "void" };
    else if (c.total < 0) chargeStatus = { kind: "credit" };
    else if (c.total === 0) chargeStatus = { kind: "nothing" };
    else if (m?.settled)
      chargeStatus = {
        kind: "paid",
        at: null,
        fromCredit: m.from_credit >= c.total,
      };
    else
      chargeStatus = {
        kind: "due",
        dueAt,
        when: when(dueAt, now, timeZone),
        left: m && m.allocated > 0 ? m.open : null,
      };
    return {
      id: c.id,
      kind: c.kind,
      name,
      dueAt,
      total: c.total,
      status: chargeStatus,
      ...(c.kind === "staff_charge"
        ? { olderOpen: olderOpen(c.id) }
        : {}),
    };
  });

  // A line that takes an earlier credit back (issue 137): a manual line
  // above 0 on a difference charge. Only editCharges() and revert_return()
  // write one, each as a credit line negated (lib/credit-reversal-writers.
  // test.ts pins them); told by kind and charge, never by its note's text.
  const chargeKindOf = new Map(read.charges.map((c) => [c.id, c.kind]));
  const isReversal = (l: OrderViewRead["lines"][number]) =>
    l.kind === "manual" && l.amount > 0 && chargeKindOf.get(l.charge_id) === "difference";

  // Lines: on their vehicle's row, or loose.
  const pencilOf = new Map((read.pencils ?? []).map((p) => [p.lineId, p]));
  const lineView = (l: OrderViewRead["lines"][number]): LineView => {
    const rental = l.rental_id ? byId.get(l.rental_id) : undefined;
    let period: LineView["period"] = null;
    if (l.kind === "period" && l.period_start && l.period_end && rental) {
      // A long rental's period line is its charge's month; any other
      // period (a short rental, a swap's new bike) has no number.
      period = {
        n: joinedIds.has(l.id) ? null : (monthOf.get(l.charge_id) ?? null),
        startsAt: l.period_start,
        endsAt: l.period_end,
      };
    }
    const otherVehicle =
      l.kind === "period" &&
      rental &&
      l.product_id &&
      // Against the rental's current bike (issue 333, Q1): after a swap the
      // old bike's lines are the ones marked, with their own model.
      l.product_id !== currentOf(rental).id
        ? { productName: l.product_name ?? "", plate: null }
        : null;
    return {
      id: l.id,
      chargeId: l.charge_id,
      kind: l.kind,
      name: l.kind === "period" ? null : (l.product_name ?? l.note),
      period,
      otherVehicle,
      quantity: l.quantity,
      amount: l.amount,
      listPrice:
        l.list_price !== null && l.list_price !== l.amount
          ? l.list_price
          : null,
      overrideReason: l.override_reason,
      void: l.void,
      closedAt: l.closed_at,
      reversal: isReversal(l),
      pencil: pencilOf.get(l.id),
      lateHours: l.late_hours
        ? {
            hours: l.late_hours.hours,
            hourly: l.late_hours.hourly,
            capped: l.late_hours.capped,
            dayPrice: l.late_hours.day_price,
          }
        : null,
    };
  };

  // A staff price change on a long rental is shown as ONE line for the
  // whole rental ("75 days, ฿5,000"; Mark, 4 Dec 2026, decision 1): its
  // month lines that are not void and not closed, joined, the list price
  // and the amount added up. Billing stays monthly (Payments keeps the
  // months). A rental with no change keeps its months; so does one whose
  // price can be changed here: a month may have a price of its own
  // (one-order-page.md, 14.4).
  const oneLineForChange = (
    lines: OrderViewRead["lines"],
    rentalId: string,
  ): OrderViewRead["lines"] => {
    const months = lines.filter(
      (l) =>
        l.rental_id === rentalId &&
        l.kind === "period" &&
        !l.void &&
        l.closed_at === null &&
        l.period_start &&
        l.period_end,
    );
    if (months.some((l) => pencilOf.has(l.id))) return lines;
    if (months.length < 2 || !months.some((l) => l.price_changed)) return lines;
    const first = months[0];
    const joined: OrderViewRead["lines"][number] = {
      ...first,
      period_start: months.reduce((a, l) => (l.period_start! < a ? l.period_start! : a), first.period_start!),
      period_end: months.reduce((a, l) => (l.period_end! > a ? l.period_end! : a), first.period_end!),
      amount: months.reduce((sum, l) => sum + l.amount, 0),
      list_price: months.every((l) => l.list_price !== null)
        ? months.reduce((sum, l) => sum + (l.list_price ?? 0), 0)
        : null,
      override_reason: months.find((l) => l.override_reason)?.override_reason ?? null,
    };
    // One line, numbered as no month (it is the whole rental).
    joinedIds.add(joined.id);
    return [joined, ...lines.filter((l) => !months.includes(l))];
  };
  const joinedIds = new Set<string>();

  const openOrder = [
    "held",
    "draft",
    "reserved",
    "picked_up",
    "mixed",
  ].includes(status);
  const anyOut = live.some((r) => r.stage === "out");

  // Still the customer's to pay or confirm: the team is offered the cancel alone.
  const onlineHold = isOnlineHold({ channel: o.channel, status });
  // The X at the end of a line (one-order-page.md, 19.2): cancel_rental()
  // takes a rental, or one extra, that is not out or back, and never the
  // last bike. An order from the booking page is canceled whole while held.
  const removes =
    status !== "archived" &&
    status !== "canceled" &&
    !(status === "held" && isOnlineChannel(o.channel));
  const beforePickup = (r: OrderViewRead["rentals"][number]) =>
    r.stage === "held" || r.stage === "draft" || r.stage === "reserved";
  // What was removed is in History, not on a page of an order that goes on.
  const hidesRemoved = status !== "canceled" && live.length > 0;
  // Nor is a line that a new price made void, while its bike has one in force
  // (Mark, 25 Dec 2026): Charges keeps it. What staff typed is no price of the bike.
  const typed = (l: OrderViewRead["lines"][number]) => chargeKindOf.get(l.charge_id) === "staff_charge";
  const withoutOld = (own: OrderViewRead["lines"]) => {
    // Typed for an extra that was removed: the bike's sum counts it.
    const kept = own.filter((l) => byId.get(l.rental_id!)?.stage !== "canceled" || (typed(l) && !l.void));
    return kept.some((l) => !l.void && !typed(l)) ? kept.filter((l) => !l.void || typed(l)) : kept;
  };

  const rentals: RentalView[] = (hidesRemoved ? live : top).map((r) => {
    const own = oneLineForChange(
      read.lines.filter((l) => topOf(l.rental_id) === r.id),
      r.id,
    );
    const lines = (hidesRemoved ? withoutOld(own) : own).map(lineView);
    if (removes && beforePickup(r))
      for (const extra of read.rentals)
        if (extra.id !== r.id && topOf(extra.id) === r.id && beforePickup(extra)) {
          const first = own.find((l) => l.rental_id === extra.id && l.kind === "extra" && !l.void);
          const shown = lines.find((l) => l.id === first?.id);
          if (shown) shown.remove = { rentalId: extra.id, name: currentOf(extra).name, plate: null };
        }
    const plate = r.units[0]?.plate ?? r.units[0]?.label ?? null;
    const actions: RentalAction[] = [];
    if (status !== "archived" && status !== "canceled" && !onlineHold) {
      if (r.stage === "reserved") actions.push({ action: "pick_up" });
      if (r.stage === "out") {
        actions.push({ action: "return" }, { action: "extend" });
        if (r.product_type === "vehicle")
          actions.push(
            r.overdue
              ? { action: "swap", disabledReason: "overdue" }
              : { action: "swap" },
          );
        actions.push({ action: "return_early" });
      }
      // Assign or change the bike before pickup (assign_order_units(): a
      // held or reserved rental's one live reservation; a draft holds no
      // bike). Owners, managers and staff: the only ones who open the page.
      if ((r.stage === "held" || r.stage === "reserved") && r.product_type === "vehicle")
        actions.push({ action: "assign_unit" });
      if (r.stage === "held" || r.stage === "draft" || r.stage === "reserved")
        actions.push({ action: "change_dates" });
      if (r.stage === "returned" && read.may.edit_return_time)
        actions.push({ action: "edit_return_time" });
      // A late return (CR3b): its late charge's price can be changed by a
      // member who may change a price, or waived by one who may waive. An
      // on-time or early return offers nothing; one whose late time comes
      // to 0 is told so by the dialog (no_late_charge_to_change). Late by
      // the ORDER's own grace (orders.charge_rules), as the database and
      // the builder judge it, never the shop's grace today (review of PR 160).
      if (
        r.stage === "returned" &&
        r.returned_at &&
        (read.may.change_price || read.may.waive_late_charge) &&
        isLate(
          new Date(r.ends_at),
          new Date(r.returned_at),
          rulesFromStored(read.order.charge_rules).graceMinutes,
        )
      )
        actions.push({ action: "change_late_charge" });
    }
    return {
      id: r.id,
      productId: r.product_id,
      productName: currentOf(r).name,
      plate,
      unitId: r.units[0]?.unit_id ?? null,
      unitStatus: r.units[0]?.status ?? null,
      stage: r.stage,
      overdue: r.overdue,
      atRisk: r.at_risk.length > 0,
      shortage: r.shortage,
      pickupAt: r.starts_at,
      returnAt: r.ends_at,
      pickedUpAt: r.picked_up_at,
      returnedAt: r.returned_at,
      days: daysOfRental(r, read.lines, read.order),
      lines,
      // With the lines of an extra removed since: they are money.
      total: own.filter((l) => !l.void).reduce((sum, l) => sum + l.amount, 0),
      actions,
      ...(removes && beforePickup(r) && live.length > 1
        ? { remove: { rentalId: r.id, name: currentOf(r).name, plate } }
        : {}),
    };
  });

  // Totals: the non-void charges; VAT once per rate group.
  const kept = read.charges.filter((c) => c.status !== "void");
  const total = kept.reduce((sum, c) => sum + c.total, 0);
  const vatByRate = new Map<number, number>();
  for (const c of kept)
    for (const g of c.rate_groups)
      if (g.rate_bp !== null && g.rate_bp !== undefined)
        vatByRate.set(g.rate_bp, (vatByRate.get(g.rate_bp) ?? 0) + num(g.vat));
  const vat = [...vatByRate]
    .filter(([, amount]) => amount !== 0)
    .sort(([a], [b]) => a - b)
    .map(([rateBp, amount]) => ({ rateBp, amount }));
  const keptLines = read.lines.filter((l) => !l.void);
  const changed = keptLines.filter(
    (l) => l.price_changed && l.list_price !== null,
  );
  const priceChanges = changed.length
    ? changed.reduce((sum, l) => sum + l.amount - num(l.list_price), 0)
    : null;
  // Credits: the credit lines, with the lines that take one back netted in
  // (issue 137), so Subtotal + Credits = Total after chained re-prices.
  const creditLines = keptLines.filter((l) => l.kind === "credit" || isReversal(l));
  const credits = creditLines.length
    ? creditLines.reduce((sum, l) => sum + l.amount, 0)
    : null;
  const coupon = o.coupon_amount;
  const listTotal =
    priceChanges !== null || coupon !== null || credits !== null
      ? total - (priceChanges ?? 0) + (coupon ?? 0) - (credits ?? 0)
      : null;

  // Payments: what is open on each charge, never a deposit. A charge waits
  // for the first pickup of its own bikes, by its lines; one without a bike
  // goes with the whole order.
  const pickupOf = (chargeId: string): string | null => {
    const tops = new Set(
      read.lines.filter((l) => l.charge_id === chargeId).map((l) => topOf(l.rental_id)),
    );
    const own = live.filter((r) => tops.has(r.id));
    const bikes = own.length > 0 ? own : live;
    if (bikes.some((r) => r.stage === "out" || r.stage === "returned")) return null;
    return bikes.reduce<string | null>(
      (first, r) => (first && Date.parse(first) <= Date.parse(r.starts_at) ? first : r.starts_at),
      null,
    );
  };
  const dues = read.money.charges
    .filter((m) => m.status !== "void" && m.total > 0)
    .map((m) => ({ at: m.due, open: m.open, total: m.total, pickupAt: pickupOf(m.charge_id) }));
  const entries: PaymentEntry[] = read.payments.map((p) => ({
    id: p.id,
    kind: p.kind,
    method: p.method ?? "other",
    amount: p.amount,
    receivedAt: p.received_at,
    recordedBy: personIn(p.recorded_by_name, p.source === "staff"),
    vat: p.vat,
  }));

  // Deposits (decision 37): what is asked, per rental asking for one and
  // the order's own; the order's deposit rows as the events. The ledger's
  // deposit rows name no rental, so once anything was taken and more than
  // one deposit is asked, their events can't be told apart: they are shown
  // as one deposit together, never as owed (review of PR 107, M1: the
  // order's own was listed apart with no events, so it showed as owed after
  // it was taken).
  const events: DepositEvent[] = read.deposits.taken
    .flatMap((t) => t.events)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const mode = read.deposits.taken[0]?.mode ?? null;
  /** What is still held (money and card holds) to hand back or keep. */
  const held = read.deposits.taken.reduce((sum, t) => sum + t.left, 0);
  type Asked = Pick<
    DepositView,
    "rentalId" | "productName" | "plate" | "rentalStage" | "amount"
  >;
  const rentalOf = (id: string) => byId.get(topOf(id) ?? id)!;
  const asked: Asked[] = read.deposits.required
    .filter((d) => topOf(d.rental_id) !== null)
    .map((d) => {
      const r = rentalOf(d.rental_id);
      return {
        rentalId: r.id,
        productName: currentOf(r).name,
        plate: r.units[0]?.plate ?? null,
        rentalStage: r.stage,
        amount: d.amount,
      };
    });
  // The order's own deposit is listed with its first live rental (taken at
  // that rental's pickup, which the Pick up dialog offers), never a
  // cancelled one (review of PR 110, S2); with every rental cancelled (a
  // deposit still held, nothing asked) the first rental. An order with no
  // rental at all (a sale, a charge added by hand) lists it as the order's:
  // no rental, no pickup (review of PR 107, M2: it was not shown at all).
  const host = live[0] ?? top[0];
  const orderOwn = (amount: number): Asked =>
    host
      ? {
          rentalId: host.id,
          productName: currentOf(host).name,
          plate: null,
          rentalStage: host.stage,
          amount,
        }
      : {
          rentalId: o.id,
          productName: null,
          plate: null,
          rentalStage: null,
          amount,
        };
  if (read.deposits.order_required > 0)
    asked.push(orderOwn(read.deposits.order_required));
  const entry = (a: Asked, own: DepositEvent[]): DepositView => ({
    ...a,
    mode,
    events: own,
    topUp: null,
    toHandBack: 0,
    longRental: monthlyRentals.size > 0,
  });
  let deposits: DepositView[];
  if (asked.length === 0)
    // A deposit taken when nothing asks for one any more (its rental, or
    // the whole order, cancelled: Mark, 2 Dec 2026) is still the
    // customer's to hand back, so it is never dropped from the page: one
    // entry with its events, its amount what is still held. Never owed:
    // its events are there (depositStatus()), and it is not in the totals'
    // deposit, which is what is asked (follow-ups to PR 103).
    deposits =
      read.deposits.taken.length > 0 ? [entry(orderOwn(held), events)] : [];
  else if (asked.length === 1 || events.length === 0)
    deposits = asked.map((a) => entry(a, asked.length === 1 ? events : []));
  else
    deposits = [
      entry(
        {
          rentalId: asked[0].rentalId,
          productName: [
            ...new Set(asked.map((a) => a.productName).filter((n) => n !== null)),
          ].join(", "),
          plate: null,
          rentalStage: asked[0].rentalStage,
          amount: asked.reduce((sum, a) => sum + a.amount, 0),
        },
        events,
      ),
    ];
  // More held than is asked now (a rental cancelled after its deposit was
  // taken with the others'): the rest is the customer's to hand back, said
  // on the entry that carries the events (review of PR 107, S2; Mark: on
  // the remaining entry). Never owed: that entry has its events.
  const carrying = deposits.find((d) => d.events.length > 0);
  if (carrying)
    carrying.toHandBack =
      asked.length === 0
        ? held
        : Math.max(0, held - asked.reduce((sum, a) => sum + a.amount, 0));

  // The deposit's line in the sum (the deposit rule): the database's four
  // numbers, never worked out again here. "More for …" names the vehicle put
  // on the order last that is neither cancelled nor back: the one a bike
  // change or an addition was about.
  const dep = read.deposits;
  let depositSum: DepositSumView | null = null;
  if (dep.due !== undefined && dep.covered !== undefined) {
    const heldMoney = dep.held ?? 0;
    const holdsOpen = dep.holds_open ?? 0;
    const numbers = {
      mode: dep.mode ?? "bikes",
      asked: dep.required_total,
      covered: dep.covered,
      inHand: heldMoney + holdsOpen,
      due: dep.due,
    };
    const sumOf = (type: DepositEventType) =>
      events.filter((e) => e.type === type).reduce((s, e) => s + e.amount, 0);
    const asking = vehicles.filter(
      (r) => r.stage !== "canceled" && r.stage !== "returned",
    );
    const newest = asking.at(-1);
    depositSum = {
      ...numbers,
      word: depositWord({
        ...numbers,
        held: heldMoney,
        holdsOpen,
        taken: events.length > 0,
        kept: sumOf("kept"),
        refunded: sumOf("refunded"),
        moreFor: newest ? currentOf(newest).name : null,
      }),
      toGiveBack: depositToGiveBack(numbers),
      takenAt:
        events.find((e) => e.type === "held" || e.type === "charged")?.at ??
        null,
    };
  }

  // Actions (§9 "actions by status", §9.2 answer 10).
  const name = (r: (typeof top)[number] | undefined) =>
    vehicles.length > 1 && r ? currentOf(r).name : null;
  let main: MainAction | null = null;
  const reserved = live.find((r) => r.stage === "reserved");
  const out = live.find((r) => r.stage === "out");
  if (status === "held")
    // A customer's unpaid online hold is not the team's to confirm: the
    // payment does it (order_caller() refuses it too).
    main = isOnlineChannel(o.channel)
      ? null
      : { action: "confirm", rentalId: null, productName: null };
  else if (status === "draft")
    main = { action: "reserve", rentalId: null, productName: null };
  else if (status === "canceled" && o.cancel_reason !== "expired")
    // A hold that ran out unpaid doesn't come back (restore_order()).
    main = { action: "restore", rentalId: null, productName: null };
  else if (reserved && openOrder)
    main = {
      action: "pick_up",
      rentalId: name(reserved) ? reserved.id : null,
      productName: name(reserved),
    };
  else if (out && openOrder)
    main = {
      action: "return",
      rentalId: name(out) ? out.id : null,
      productName: name(out),
    };
  else if (status === "returned" && read.may.archive)
    main = { action: "archive", rentalId: null, productName: null };

  const more: MoreAction[] = [];
  if (status !== "canceled" && status !== "archived" && !onlineHold)
    more.push({ action: "take_payment" });
  // An archived order takes no refund: it is unarchived first.
  if (read.may.refund && read.money.credit > 0 && status !== "archived")
    more.push({ action: "refund" });
  if (openOrder && !onlineHold) more.push({ action: "add_products" });
  // The coupon changes only on a held or draft order (swap_order_coupon).
  if ((status === "held" && !onlineHold) || status === "draft")
    more.push({ action: "coupon" });
  if (status === "archived" && read.may.archive)
    more.push({ action: "unarchive" });
  if (status === "reserved") more.push({ action: "unreserve" });
  if (
    read.may.revert &&
    live.some((r) => r.stage === "out" || r.stage === "returned")
  )
    more.push({ action: "revert" });
  if (read.may.archive && status === "returned" && main?.action !== "archive")
    more.push({ action: "archive" });
  if (openOrder)
    more.push(
      anyOut
        ? { action: "cancel_order", disabledReason: "vehicle_out" }
        : { action: "cancel_order" },
    );

  const dates = (live.length ? live : top).map((r) => [r.starts_at, r.ends_at]);
  const first = dates.map(([s]) => s).sort()[0] ?? o.created_at;
  const last =
    dates
      .map(([, e]) => e)
      .sort()
      .at(-1) ?? o.created_at;

  return {
    id: o.id,
    number: o.number,
    code: o.code,
    status,
    stageCounts: {
      out: top.filter((r) => r.stage === "out").length,
      reserved: top.filter((r) => r.stage === "reserved" || r.stage === "held")
        .length,
      returned: top.filter((r) => r.stage === "returned").length,
    },
    channel: o.channel,
    currency: o.currency,
    timeZone,
    locationName: o.location_name ?? "",
    returnLocationName: null,
    createdAt: o.created_at,
    createdBy:
      o.channel === "walk_in" || o.channel === "phone"
        ? personIn(o.created_by_name, !!o.created_by)
        : null,
    firstPickupAt: first,
    lastReturnAt: last,
    holdExpiresAt: o.hold_expires_at,
    moneyAfterHoldAt: o.money_after_hold_at ?? null,
    customer: read.customer && {
      id: read.customer.id,
      name: read.customer.name,
      phone: read.customer.phone,
      email: read.customer.email,
      countryCode: read.customer.nationality,
      earlierOrders: earlierOrders(read),
      note: read.customer.notes,
      depositWaived: false,
    },
    rentals,
    // With what staff typed for a bike that was removed since: it is still charged.
    looseLines: read.lines
      .filter(
        (l) =>
          l.rental_id === null ||
          (hidesRemoved && typed(l) && !l.void && byId.get(topOf(l.rental_id) ?? "")?.stage === "canceled"),
      )
      .map(lineView),
    charges,
    totals: {
      listTotal,
      priceChanges,
      coupon,
      credits,
      total,
      net: total - vat.reduce((sum, g) => sum + g.amount, 0),
      vat,
      taxInclusive: !read.lines.some((l) => l.tax_inclusive === false),
      deposit: read.deposits.required_total,
    },
    payments: {
      paid: read.money.paid,
      credit: read.money.credit,
      balance: read.money.balance,
      dues,
      entries,
    },
    deposits,
    depositSum,
    cancel:
      o.status === "canceled" &&
      o.canceled_at &&
      o.cancelled_by &&
      o.cancel_reason
        ? {
            at: o.canceled_at,
            by: o.cancelled_by,
            reason: o.cancel_reason,
            note: o.cancel_note ?? null,
            recordedBy: personIn(
              o.cancel_recorded_by_name,
              o.cancelled_by !== "system",
            ),
            credit: read.money.credit,
            // As restore_money() takes it: staff's own keeps since the cancel
            // (a row the cancel wrote for an earlier one is the system's).
            kept: read.payments
              .filter(
                (p) =>
                  p.kind === "credit_write_off" &&
                  p.source === "staff" &&
                  !p.reversed &&
                  Date.parse(p.received_at) > Date.parse(o.canceled_at!),
              )
              .reduce((sum, p) => sum + p.amount, 0),
          }
        : null,
    // The rules the order was made with, never the shop's of today (CR4).
    chargeRules: rulesFromStored(read.order.charge_rules),
    main,
    more,
    notes: o.notes,
  };
}
