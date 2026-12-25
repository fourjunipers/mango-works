import type { FullChargeRules } from "@mango/core/rental-days";
import type { DepositNumbers, DepositWord } from "./deposit-rule";
/**
 * The order page's view model (docs/phase-3-plan.md §9, §9.1, §9.2): exactly
 * what the page shows, and nothing it has to work out. Stage 9 fills it from
 * stage 7's reads (the order, its deposit status read, `order_history`, a
 * product's other orders); the components in components/order only format
 * it. Every amount is integer minor units in the order's `currency`, and every
 * time is an ISO instant shown in the order's `timeZone`.
 *
 * Rules that decide what is shown, not what anything costs, live here as
 * pure functions so they can be tested: a deposit's status (decision 37:
 * never owed once a hold ends), the cancel dialog's choices (§9.2 answer 9;
 * the Moto Mangos no-show rule in docs/platform/3m-open-points.md point 3)
 * and the date-and-time pickers' steps (§9.1).
 */

// ------------------------------------------------------------ order

/** `orders.channel` (migration `20261124000100_platform_orders`). */
export const orderChannels = [
  "walk_in",
  "phone",
  "booking_page",
  "marketplace",
  "api",
] as const;
export type OrderChannel = (typeof orderChannels)[number];

/**
 * What the status badge says: the stored intent (§2.3), with a `booked`
 * order replaced by its derived state (`order_state()`): `new` is shown as
 * held.
 */
export type OrderStatus =
  | "held"
  | "draft"
  | "requested"
  | "reserved"
  | "picked_up"
  | "returned"
  | "mixed"
  | "archived"
  | "canceled";

/** A rental's stage: its intent, or for a booked rental its reservations'. */
export type RentalStage =
  "held" | "draft" | "reserved" | "out" | "returned" | "canceled";

export type CustomerView = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  /** ISO 3166 code; the page shows its name in the viewer's language. */
  countryCode: string | null;
  earlierOrders: number;
  note: string | null;
  depositWaived: boolean;
};

/** The header's main button (§9.1 › Mapping, §9.2 answer 10). */
export type MainAction = {
  action: "pick_up" | "return" | "reserve" | "confirm" | "archive" | "restore";
  /** With several vehicles, the button names the one it acts on. */
  rentalId: string | null;
  productName: string | null;
};

export type MoreActionKey =
  | "take_payment"
  | "refund"
  | "write_off"
  | "add_products"
  | "coupon"
  | "unreserve"
  | "revert"
  | "archive"
  | "unarchive"
  | "cancel_order";

/** An entry in the header's "…" menu; a disabled one says why. */
export type MoreAction = {
  action: MoreActionKey;
  disabledReason?: "vehicle_out" | "no_credit";
};

export type RentalActionKey =
  | "pick_up"
  | "return"
  | "extend"
  | "swap"
  | "change_dates"
  | "edit_return_time"
  /** A returned late rental: its late charge's price, at the same return time (CR3b). */
  | "change_late_charge"
  | "return_early"
  | "cancel_rental"
  /** Before pickup: assign a bike, or change it for another of the same product. */
  | "assign_unit";

export type RentalAction = {
  action: RentalActionKey;
  disabledReason?: "overdue" | "vehicle_out";
};

// ------------------------------------------------------------ charges and lines

export type ChargeKind =
  | "booking"
  | "period"
  | "extension"
  | "addition"
  | "swap"
  | "early_return"
  | "late_return"
  | "difference"
  | "cancellation_fee"
  /** Typed by staff: damage, a lost item, fuel, cleaning (20270101002950). */
  | "staff_charge";

/** A charge's name, translated on the page ("Booking", "Month 2", "Swap 26 Nov"). */
export type ChargeName =
  | { kind: "booking" }
  | { kind: "month"; n: number }
  | { kind: "swap"; at: string }
  | {
      kind:
        | "period"
        | "extension"
        | "addition"
        | "early_return"
        | "late_return"
        | "difference"
        | "cancellation_fee"
        | "staff_charge";
    };

/**
 * Where a charge stands, as the read gives it. `when` places a due date
 * against the shop's today; `left` is set when part is paid.
 */
export type ChargeStatus =
  | { kind: "paid"; at: string | null; fromCredit: boolean }
  | {
      kind: "due";
      dueAt: string;
      when: "past" | "today" | "future";
      left: number | null;
    }
  | { kind: "credit" }
  | { kind: "nothing" }
  | { kind: "void" };

export type ChargeView = {
  id: string;
  kind: ChargeKind;
  name: ChargeName;
  dueAt: string;
  total: number;
  status: ChargeStatus;
  /** An extra charge typed by staff: what was typed beside it, and who. */
  staff?: StaffChargeView;
  /**
   * An extra charge only: another charge, still open, is paid before it.
   */
  olderOpen?: boolean;
};

export type StaffChargeView = {
  reason: "damage" | "lost_item" | "fuel" | "cleaning" | "other";
  note: string | null;
  plate: string | null;
  /** "" for a person with no name (personIn()). */
  by: string;
  at: string;
  /**
   * Money is on it that has to be given back first: void_staff_charge()
   * would answer has_payments. The database's own answer.
   */
  hasMoney: boolean;
  /** Taken off again by a member; null when it counts, or went with a canceled order. */
  removed: { by: string; at: string; why: string } | null;
};

/** `order_lines.kind`. */
export type LineKind =
  | "period"
  | "extra"
  | "sale_item"
  | "fee"
  | "credit"
  | "manual"
  | "marketplace_fee";

export type LineView = {
  id: string;
  chargeId: string;
  kind: LineKind;
  /** The product, item or note; null for a period line, which is named by its period. */
  name: string | null;
  /** A period line's time; `n` numbers a long rental's months (null: the only period). */
  period: { n: number | null; startsAt: string; endsAt: string } | null;
  /** After a swap: the period's vehicle, when it isn't the rental's. */
  otherVehicle: { productName: string; plate: string | null } | null;
  quantity: number;
  amount: number;
  /** The list price, only when the charged amount differs from it. */
  listPrice: number | null;
  /** Shown as given (stage 9 passes the translated reason). */
  overrideReason: string | null;
  void: boolean;
  /** When a swap or an early return closed this period. */
  closedAt: string | null;
  /**
   * A line that takes an earlier credit back ("Credit reversed", issue 137):
   * a `manual` line above 0 on a `difference` charge, which only
   * editCharges() and revert_return() write, each as a credit line negated
   * (pinned by lib/credit-reversal-writers.test.ts). Netted into the
   * totals' credits.
   */
  reversal: boolean;
  /**
   * A late charge's hourly part-day (charge-rules-plan §6.4), from the line's
   * stored snapshot: "Late 3 hours at ฿50/hour". Absent on any other line.
   */
  lateHours?: LateHours | null;
};

/** The hourly part-day of a late charge's line, as its snapshot stored it. */
export type LateHours = {
  hours: number;
  /** Minor units, one unit. */
  hourly: number;
  /** Charged as the whole day: `dayPrice`. */
  capped: boolean;
  dayPrice: number;
};

export type RentalView = {
  id: string;
  productId: string;
  productName: string;
  /** The assigned unit's plate; null while none is assigned. */
  plate: string | null;
  /**
   * The assigned unit and its status, for the pickup dialog's renewal
   * warnings (fleet care 3). Null or absent while none is assigned.
   */
  unitId?: string | null;
  unitStatus?: string | null;
  stage: RentalStage;
  overdue: boolean;
  atRisk: boolean;
  shortage: boolean;
  pickupAt: string;
  returnAt: string;
  pickedUpAt: string | null;
  returnedAt: string | null;
  /** Rental days, as priced. */
  days: number;
  lines: LineView[];
  /** The rental's lines, less void ones, as the read adds them up. */
  total: number;
  actions: RentalAction[];
};

// ------------------------------------------------------------ money

export type OrderTotals = {
  /** Shown only with price changes, a coupon or credits. */
  listTotal: number | null;
  priceChanges: number | null;
  coupon: number | null;
  /**
   * The credit lines, with the lines that take an earlier credit back
   * netted in (issue 137): what the order's changes credited, all told.
   * Shown only when there is one. listTotal + priceChanges − coupon +
   * credits = total.
   */
  credits: number | null;
  total: number;
  net: number;
  /** VAT once, per rate group (§9.2 answer 6). */
  vat: { rateBp: number; amount: number }[];
  taxInclusive: boolean;
  /** The deposits of the live rentals: one quiet line, never in the total. */
  deposit: number;
};

export type PaymentKind =
  | "payment"
  | "refund"
  | "withholding"
  | "reversal"
  | "chargeback"
  | "credit_write_off";

export type PaymentMethod =
  "cash" | "transfer" | "card" | "promptpay" | "terminal" | "deposit" | "other";

export type PaymentEntry = {
  id: string;
  kind: PaymentKind;
  method: PaymentMethod;
  amount: number;
  receivedAt: string;
  /** "" for a person with no name; null when no person took it. */
  recordedBy: string | null;
  /** The VAT on this payment's own tax invoice (`rate_groups`), if any. */
  vat: number | null;
};

/** Paid, due now, due later and credit: shown once, in Payments (§9.2 › Layout). */
export type PaymentsView = {
  paid: number;
  dueNow: number;
  dueLater: number;
  credit: number;
  entries: PaymentEntry[];
};

// ------------------------------------------------------------ deposit

export type DepositEventType =
  "held" | "released" | "expired" | "charged" | "refunded" | "kept";

export type DepositEvent = {
  type: DepositEventType;
  at: string;
  amount: number;
};

/** One rental's deposit, from stage 7's deposit status read (decision 37). */
export type DepositView = {
  /**
   * The rental it is listed with; for an order with no rental, the order's
   * own id (the order's own deposit, never a rental's).
   */
  rentalId: string;
  /** Null: the order's own deposit on an order with no rental. */
  productName: string | null;
  plate: string | null;
  /** Null: no rental, so no pickup to ask for it at. */
  rentalStage: RentalStage | null;
  /**
   * Required amount; 0 when none is asked (waived, or the product has none).
   * With no rental asking any more (cancelled) but a deposit taken: what is
   * still held of it, to hand back.
   */
  amount: number;
  /** Hold on a card or charge; null until pickup decides it. */
  mode: "hold" | "charge" | null;
  /** In time order. */
  events: DepositEvent[];
  /** After a swap to a dearer vehicle: what staff still take (§9.2 answer 5). */
  topUp: number | null;
  /** A rental with month periods: the deposit is asked once, on the first charge. */
  longRental: boolean;
  /**
   * Held beyond what is asked now, the customer's to hand back (a rental
   * cancelled after its deposit was taken with the others'; or everything
   * held when nothing is asked any more). 0 when nothing is. Never owed.
   */
  toHandBack: number;
};

export type DepositStatus =
  | { key: "notNeeded"; owed: false }
  | { key: "requiredAtPickup"; owed: true }
  | { key: "notTaken"; owed: false }
  | { key: "held"; owed: false; at: string }
  | { key: "released"; owed: false; at: string }
  | { key: "expired"; owed: false; at: string }
  | { key: "charged"; owed: false; at: string }
  | { key: "refunded"; owed: false; at: string }
  | { key: "kept"; owed: false; at: string }
  | {
      key: "keptPart";
      owed: false;
      at: string;
      kept: number;
      refunded: number;
    };

/**
 * A deposit's status, read from its events (§6.4 › The deposit on an order).
 * The only thing a deposit can show as owed is one required and not yet
 * taken before pickup; a released or expired hold never is, and neither is
 * anything once the vehicle has gone out.
 */
export function depositStatus(d: DepositView): DepositStatus {
  if (d.amount <= 0 && d.events.length === 0)
    return { key: "notNeeded", owed: false };
  const last = d.events.at(-1);
  if (!last) {
    const beforePickup =
      d.rentalStage === "held" ||
      d.rentalStage === "draft" ||
      d.rentalStage === "reserved";
    return beforePickup
      ? { key: "requiredAtPickup", owed: true }
      : { key: "notTaken", owed: false };
  }
  const sinceTaken = d.events.slice(
    d.events.findLastIndex((e) => e.type === "charged" || e.type === "held"),
  );
  const kept = sinceTaken.find((e) => e.type === "kept");
  const refunded = sinceTaken.find((e) => e.type === "refunded");
  if (kept && refunded) {
    return {
      key: "keptPart",
      owed: false,
      at: last.at,
      kept: kept.amount,
      refunded: refunded.amount,
    };
  }
  return { key: last.type, owed: false, at: last.at };
}

/** Whether any deposit on the order shows as owed (the page's only deposit "due"). */
export function depositOwed(deposits: DepositView[]): boolean {
  return deposits.some((d) => depositStatus(d).owed);
}

/**
 * The deposit in the order's sum (the deposit rule, plan section 13): the
 * four numbers as the database gives them, the state as one word, and what
 * the small grey line and "Give back" need.
 */
export type DepositSumView = DepositNumbers & {
  word: DepositWord;
  /** In hand beyond what is asked: offered as a word, never a debt. */
  toGiveBack: number;
  /** When the first deposit entry was taken or held; null with none. */
  takenAt: string | null;
};

// ------------------------------------------------------------ cancel

/** `orders.cancelled_by`: `system` is written only for an expired hold. */
export type CancelledBy = "customer" | "shop" | "system";
/** `orders.cancel_reason`: `expired` is written only by the system. */
export type CancelReason =
  "expired" | "customer_request" | "shop_request" | "no_show" | "other";

export type CancelView = {
  at: string;
  by: CancelledBy;
  reason: CancelReason;
  note: string | null;
  /** "" for a person with no name; null when no person did it. */
  recordedBy: string | null;
  /** What was paid and stays on the order as credit. */
  credit: number;
};

/** Who staff may say cancelled (§9.2 answer 9): never `system`. */
export const staffCancelledBy = [
  "customer",
  "shop",
] as const satisfies readonly CancelledBy[];

/** The reasons staff may pick: never `expired`. */
export const staffCancelReasons = [
  "customer_request",
  "shop_request",
  "no_show",
  "other",
] as const satisfies readonly CancelReason[];
export type StaffCancelReason = (typeof staffCancelReasons)[number];

/**
 * From when a no-show may be marked: null means at any time (every channel
 * but Moto Mangos, §9.2 answer 9); on a Moto Mangos order, the pickup time
 * plus the shop's no-show wait (tenants.no_show_wait_minutes, its own
 * setting from charge rules CR2, plan Q3; it was the late-return grace:
 * 3m-open-points point 3, decided by Mark 26 Nov 2026), because a Moto
 * Mangos no-show keeps the renter's fee.
 */
export function noShowFrom(
  channel: OrderChannel,
  pickupAt: string,
  noShowWaitMinutes: number,
): Date | null {
  if (channel !== "marketplace") return null;
  return new Date(Date.parse(pickupAt) + noShowWaitMinutes * 60_000);
}

export type CancelReasonOption = {
  reason: StaffCancelReason;
  available: boolean;
  /** Set when not available yet: the moment it becomes so. */
  from: Date | null;
};

/** The cancel dialog's reasons, each with whether it can be picked now. */
export function cancelReasonOptions(input: {
  channel: OrderChannel;
  pickupAt: string;
  noShowWaitMinutes: number;
  now: Date;
}): CancelReasonOption[] {
  const from = noShowFrom(input.channel, input.pickupAt, input.noShowWaitMinutes);
  return staffCancelReasons.map((reason) => {
    if (reason !== "no_show" || from === null)
      return { reason, available: true, from: null };
    const available = input.now.getTime() >= from.getTime();
    return { reason, available, from: available ? null : from };
  });
}

// ------------------------------------------------------------ the product's other orders

/** One of a product's other orders over a line's dates (stage 7's read; the hover card). */
export type OtherOrderView = {
  orderId: string;
  number: number | null;
  customerName: string | null;
  plate: string | null;
  pickupAt: string;
  returnAt: string;
  stage: RentalStage;
};

// ------------------------------------------------------------ the page

export type OrderView = {
  id: string;
  /** Null until the order is numbered at commit (§4.2). */
  number: number | null;
  /** Six characters, for the customer. */
  code: string;
  status: OrderStatus;
  /** For a mixed order: how many rentals are at each stage. */
  stageCounts: { out: number; reserved: number; returned: number };
  channel: OrderChannel;
  currency: string;
  /** The shop's IANA time zone: every time on the page is shown in it. */
  timeZone: string;
  locationName: string;
  /** Set only when vehicles go back somewhere else. */
  returnLocationName: string | null;
  createdAt: string;
  /** Null for an order made online; "" for a person with no name. */
  createdBy: string | null;
  /** The header's dates: the first pickup and the last return (§9.2 › Layout). */
  firstPickupAt: string;
  lastReturnAt: string;
  holdExpiresAt: string | null;
  /** When the server last recorded money after the hold had run out. */
  moneyAfterHoldAt: string | null;
  customer: CustomerView | null;
  rentals: RentalView[];
  /** Lines on no rental: items for sale, services, custom lines. */
  looseLines: LineView[];
  charges: ChargeView[];
  totals: OrderTotals;
  payments: PaymentsView;
  deposits: DepositView[];
  /**
   * The deposit's line in the sum. Null when the database does not give the
   * deposit rule's numbers yet (the app deployed before its migration).
   */
  depositSum: DepositSumView | null;
  cancel: CancelView | null;
  /** The shop's no-show wait (tenants.no_show_wait_minutes), for the Moto Mangos no-show rule. */
  noShowWaitMinutes: number;
  /**
   * The charge rules the order was made with (orders.charge_rules, fixed
   * then; charge-rules-plan §7.1): the page's rule line. Never the shop's
   * rules of today.
   */
  chargeRules: FullChargeRules;
  main: MainAction | null;
  more: MoreAction[];
  notes: string | null;
};

// ------------------------------------------------------------ dates on a line

/** A rental's dates can be changed on the line while nothing has gone out. */
export function datesEditable(stage: RentalStage): boolean {
  return stage === "held" || stage === "draft" || stage === "reserved";
}

/** The shop's time-step choices (`tenants.time_step_minutes`, §9.1). */
export const timeSteps = [1, 5, 10, 15, 30, 60] as const;
export type TimeStep = (typeof timeSteps)[number];
export const defaultTimeStep: TimeStep = 15;

/** "HH:mm" choices for a time picker, every `step` minutes from midnight. */
export function timeOptions(step: number): string[] {
  const safe = (timeSteps as readonly number[]).includes(step)
    ? step
    : defaultTimeStep;
  const out: string[] = [];
  for (let m = 0; m < 24 * 60; m += safe) {
    out.push(
      `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`,
    );
  }
  return out;
}
