/**
 * New order's draft (Phase 3 stage 9; docs/phase-3-plan.md §9, §9.1, §9.2):
 * what the screen holds before anything is saved, the checks made before it
 * is sent, "apply to all", the first line's default dates on the shop's time
 * step, and the server's priced answer as the screen shows it. Pure: the
 * price is planStaffBooking()'s (lib/staff-booking.ts), never worked out
 * here; this only reads it into numbers the page formats.
 */
import { RETURNING_DISCOUNT_ID } from "@mango/core/discounts";
import type { Quote } from "@mango/core/quote";
import { defaultTimeStep, timeSteps } from "./order-view";
import { fromLocalInput, toLocalInput } from "./shop-time";

/** One line of the draft: a vehicle (one rental per bike), gear or a service. */
export type DraftLine = {
  productId: string;
  /** ISO instants. */
  pickupAt: string;
  returnAt: string;
  /** 1 for a vehicle line (a vehicle rental is one bike); gear keeps a quantity. */
  quantity: number;
  /** A named unit (plate) for a vehicle; null: the best free one. */
  unitId: string | null;
  /** An extra taken with an earlier vehicle line: that line's index. */
  parent: number | null;
  /**
   * A staff price change (§9.2 answer 8): what the line comes to instead
   * (minor units, never above what it comes to now: a price is only ever
   * lowered), and why, when staff say (optional, Mark, 4 Dec 2026: up to
   * 500 characters, blank is none). Only for members who may change a
   * price (mayChangePrice()); the server and the database check again.
   * Absent or null: the price as quoted.
   */
  price?: { amount: number; reason: string } | null;
};

/** The most a typed price may be (minor units): far above any rental. */
const MAX_PRICE = 1_000_000_000_000;

/**
 * Who may change a price on New order (§3.10 staff_can_change_price; the
 * database's staff_may(…, 'change_price')): owners and managers always,
 * staff when the shop allows it.
 */
export function mayChangePrice(role: string, staffCanChangePrice: boolean): boolean {
  return role === "owner" || role === "manager" || (role === "staff" && staffCanChangePrice);
}

export type NewOrderDraft = {
  /** Staff orders are counter or phone orders: a read-only badge (§9.1). */
  /** A counter order: the only channel New order sends (§9.1: a read-only badge). */
  channel: "walk_in";
  locationId: string;
  customerId: string | null;
  notes: string | null;
  couponCode: string | null;
  lines: DraftLine[];
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Why a draft can't be sent as it is, by the reasons the database would
 * give, or null. The same checks run on the server before pricing.
 */
export function draftProblem(draft: NewOrderDraft): string | null {
  // New order books at the counter only; anything else sent is refused
  // (review of PR 106: a tampered "phone" was stored).
  if (draft.channel !== "walk_in")
    return "invalid_request";
  if (!UUID.test(draft.locationId)) return "location_needed";
  if (draft.customerId !== null && !UUID.test(draft.customerId))
    return "customer_not_found";
  if (draft.lines.length === 0) return "nothing_to_reserve";
  if (draft.lines.length > 200) return "too_many_lines";
  for (const [i, l] of draft.lines.entries()) {
    if (!UUID.test(l.productId)) return "invalid_request";
    if (l.unitId !== null && !UUID.test(l.unitId)) return "invalid_request";
    if (!Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > 1000)
      return "invalid_request";
    const start = Date.parse(l.pickupAt);
    const end = Date.parse(l.returnAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
      return "dates_invalid";
    if (l.parent !== null && (!Number.isInteger(l.parent) || l.parent < 0 || l.parent >= i))
      return "invalid_request";
    if (l.price !== undefined && l.price !== null) {
      if (!Number.isInteger(l.price.amount) || l.price.amount < 0 || l.price.amount > MAX_PRICE)
        return "invalid_request";
      // The reason is optional (Mark, 4 Dec 2026): blank is none.
      if (typeof l.price.reason !== "string") return "invalid_request";
      if (l.price.reason.trim().length > 500) return "invalid_request";
    }
  }
  return null;
}

/** "Apply to all" (§9.1 difference 1): this line's dates on every other line. */
export function applyToAll(lines: readonly DraftLine[], from: number): DraftLine[] {
  const source = lines[from];
  if (!source) return [...lines];
  return lines.map((l) => ({ ...l, pickupAt: source.pickupAt, returnAt: source.returnAt }));
}

/** A shop's time step, as a picker uses it: one of the listed steps, else 15. */
export function stepOf(minutes: number): number {
  return (timeSteps as readonly number[]).includes(minutes) ? minutes : defaultTimeStep;
}

/**
 * The first line's default dates: from the next step on the shop's clock
 * after now (9:07 with a 15-minute step is 9:15) to the same time on the
 * clock the next day. Worked out on instants, so a repeated hour (the end
 * of daylight saving) never gives a time already past, and a missing hour
 * (its start) is stepped over; the return is the same wall-clock time a
 * day later, or 24 hours later when that time does not exist (review of
 * PR 106).
 */
export function defaultDates(
  now: Date,
  timeZone: string,
  stepMinutes: number,
): { pickupAt: string; returnAt: string } {
  const step = stepOf(stepMinutes);
  // The next whole minute after now, then minute by minute (at most an
  // hour) to the first one on the step by the shop's clock.
  let start = new Date(Math.floor(now.getTime() / 60_000) * 60_000 + 60_000);
  for (let i = 0; i <= 60; i++) {
    const [, time] = toLocalInput(start, timeZone).split("T");
    const [h, m] = time.split(":").map(Number);
    if ((h * 60 + m) % step === 0) break;
    start = new Date(start.getTime() + 60_000);
  }
  const local = toLocalInput(start, timeZone);
  const nextDay = new Date(`${local}:00Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const wall = nextDay.toISOString().slice(0, 16);
  const back = fromLocalInput(wall, timeZone);
  const end =
    back && toLocalInput(back, timeZone) === wall
      ? back
      : new Date(start.getTime() + 86_400_000);
  return { pickupAt: start.toISOString(), returnAt: end.toISOString() };
}

/** The new line's dates: the first line's, or the shop's defaults (§9.1 difference 1). */
export function newLineDates(
  lines: readonly DraftLine[],
  fallback: { pickupAt: string; returnAt: string },
) {
  return lines[0]
    ? { pickupAt: lines[0].pickupAt, returnAt: lines[0].returnAt }
    : fallback;
}

// ------------------------------------------------------------ the server's answer

type Priced = Extract<Quote, { ok: true }>;

/** What New order shows of the server's price (numbers in minor units). */
export type PricedDraft = {
  /** Per draft line: what it comes to, its list price before discounts. */
  lines: { amount: number; listPrice: number; discount: number }[];
  total: number;
  net: number;
  vat: { rateBp: number; amount: number }[];
  taxInclusive: boolean;
  /** Never in the total or what is due (decision 37). */
  deposit: number;
  /**
   * The charges as they will be stored: the booking, then each later month
   * (§6.3). A later month names its long rental (the draft line) and its
   * number among that rental's own months (two long rentals each count
   * from Month 2).
   */
  charges: {
    kind: "booking" | "period";
    dueAt: string;
    total: number;
    line: number | null;
    month: number | null;
  }[];
  /** The coupon's outcome when a code was given. */
  coupon: { applied: boolean; amount: number } | null;
  /**
   * What the returning-customer discount took over every charge (stage 12:
   * the customer's completed rentals, counted from real orders). 0: none.
   */
  returning: number;
};

const n = (v: bigint) => Number(v);

/**
 * The plan as the screen shows it: **what will be stored**, the sum of the
 * planned charges, each priced and rounded on its own as store_charges()
 * keeps it (a percentage coupon or VAT on top rounds per month, so one
 * quote of the whole booking can differ by a minor unit; review of PR 106).
 * A draft line of N bikes is one quote line (`String(index)`) priced for
 * N; a long rental's months keep its id, so a line's amount is the sum of
 * its pieces.
 */
export function pricedDraftOf(
  planned: {
    quote: Priced;
    priced: {
      kind: "booking" | "period";
      dueAt: Date;
      quote: Priced;
      rentalLineId?: string | null;
    }[];
    coupon: { applied: boolean } | null;
    couponUse: { amount: bigint } | null;
    taxInclusive: boolean;
  },
  /** The draft (or the booking) priced: one figure line per line of it. */
  draft: { lines: readonly unknown[] },
): PricedDraft {
  const pieces = planned.priced.flatMap((c) => c.quote.lines);
  const sum = (id: string, pick: (l: Priced["lines"][number]) => bigint) =>
    pieces.filter((l) => l.id === id).reduce((s, l) => s + pick(l), BigInt(0));
  const vat = new Map<number, bigint>();
  for (const c of planned.priced)
    for (const g of c.quote.taxGroups)
      vat.set(g.rateBp, (vat.get(g.rateBp) ?? BigInt(0)) + g.vat);
  const months = new Map<string, number>();
  return {
    lines: draft.lines.map((_, i) => ({
      amount: n(sum(String(i), (l) => l.amount)),
      listPrice: n(sum(String(i), (l) => l.listPrice)),
      discount: n(sum(String(i), (l) => l.discount)),
    })),
    total: n(planned.priced.reduce((s, c) => s + c.quote.totals.total, BigInt(0))),
    net: n(planned.priced.reduce((s, c) => s + c.quote.totals.net, BigInt(0))),
    vat: [...vat]
      .filter(([, amount]) => amount !== BigInt(0))
      .sort(([a], [b]) => a - b)
      .map(([rateBp, amount]) => ({ rateBp, amount: n(amount) })),
    taxInclusive: planned.taxInclusive,
    deposit: n(planned.priced.reduce((s, c) => s + c.quote.deposit.amount, BigInt(0))),
    charges: planned.priced.map((c) => {
      const line = c.kind === "period" && c.rentalLineId ? c.rentalLineId : null;
      const month = line === null ? null : (months.get(line) ?? 1) + 1;
      if (line !== null) months.set(line, month!);
      return {
        kind: c.kind,
        dueAt: c.dueAt.toISOString(),
        total: n(c.quote.totals.total),
        line: line === null ? null : Number(line),
        month,
      };
    }),
    coupon: planned.coupon
      ? {
          applied: planned.coupon.applied,
          amount: planned.couponUse ? n(planned.couponUse.amount) : 0,
        }
      : null,
    returning: n(
      pieces.reduce(
        (s, l) =>
          s +
          l.discounts
            .filter((d) => d.discountId === RETURNING_DISCOUNT_ID)
            .reduce((t, d) => t + d.amount, BigInt(0)),
        BigInt(0),
      ),
    ),
  };
}

const isMinor = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
const isIndex = (x: unknown): x is number | null => x === null || isMinor(x);
const isRecord = (x: unknown): x is Record<string, unknown> =>
  x !== null && typeof x === "object" && !Array.isArray(x);

/**
 * The figures New order showed, as Save sends them back (issue 153): a
 * PricedDraft for a draft of `lineCount` lines, every money figure a whole
 * number of minor units, 0 or more. Null: not that shape (placeOrder()
 * answers invalid_request, with nothing priced or booked).
 */
export function pricedDraftShapeOf(shown: unknown, lineCount: number): PricedDraft | null {
  if (!isRecord(shown)) return null;
  const { lines, total, net, vat, taxInclusive, deposit, charges, coupon, returning } = shown;
  if (!Array.isArray(lines) || lines.length !== lineCount) return null;
  if (!lines.every((l) => isRecord(l) && isMinor(l.amount) && isMinor(l.listPrice) && isMinor(l.discount)))
    return null;
  if (!isMinor(total) || !isMinor(net) || !isMinor(deposit) || !isMinor(returning)) return null;
  if (typeof taxInclusive !== "boolean") return null;
  if (!Array.isArray(vat) || !vat.every((g) => isRecord(g) && isMinor(g.rateBp) && isMinor(g.amount)))
    return null;
  if (
    !Array.isArray(charges) ||
    charges.length === 0 ||
    !charges.every(
      (c) =>
        isRecord(c) &&
        (c.kind === "booking" || c.kind === "period") &&
        typeof c.dueAt === "string" &&
        Number.isFinite(Date.parse(c.dueAt)) &&
        isMinor(c.total) &&
        isIndex(c.line) &&
        isIndex(c.month),
    )
  )
    return null;
  if (!(coupon === null || (isRecord(coupon) && typeof coupon.applied === "boolean" && isMinor(coupon.amount))))
    return null;
  return shown as PricedDraft;
}

/**
 * Whether New order's figures and Save's re-price are the same, field by
 * field (issue 153; Mark, 15 Dec 2026, D3): every money figure and every
 * figure on screen. PricedDraft has nine fields and seventeen values; all
 * are compared, because each is money, or shown, or both, and none can
 * differ between two pricings of the same inputs:
 *
 *  - lines[i].amount: what the line comes to (money; on the line);
 *  - lines[i].listPrice: its list price before discounts (money; "Was"
 *    beside a staff price change);
 *  - lines[i].discount: what its discounts took (money; in the total);
 *  - total, net: the order's total and its price before VAT (money; shown);
 *  - vat[].rateBp, vat[].amount: each VAT rate and its amount (shown;
 *    money), in rate order;
 *  - taxInclusive: VAT in the price or added on top (shown: its words);
 *  - deposit: the deposit asked (money; shown);
 *  - charges[].kind, .dueAt, .total, .line, .month: the schedule, each
 *    charge's words ("At booking", "Month 2"), its due date (the rental's
 *    own start, never the moment it was priced), its total (money) and
 *    its line (the product named); charges in plan order;
 *  - coupon (null or applied, amount): whether it applied and what it took
 *    (shown; money);
 *  - returning: what the returning-customer discount took (money; shown).
 *
 * Nothing is left out: PricedDraft holds no id, no time it was priced and
 * no formatted string.
 */
export function samePricedDraft(a: PricedDraft, b: PricedDraft): boolean {
  const same = <T>(x: readonly T[], y: readonly T[], eq: (p: T, q: T) => boolean) =>
    x.length === y.length && x.every((p, i) => eq(p, y[i]));
  return (
    same(
      a.lines,
      b.lines,
      (x, y) => x.amount === y.amount && x.listPrice === y.listPrice && x.discount === y.discount,
    ) &&
    a.total === b.total &&
    a.net === b.net &&
    same(a.vat, b.vat, (x, y) => x.rateBp === y.rateBp && x.amount === y.amount) &&
    a.taxInclusive === b.taxInclusive &&
    a.deposit === b.deposit &&
    same(
      a.charges,
      b.charges,
      (x, y) =>
        x.kind === y.kind &&
        Date.parse(x.dueAt) === Date.parse(y.dueAt) &&
        x.total === y.total &&
        x.line === y.line &&
        x.month === y.month,
    ) &&
    (a.coupon === null || b.coupon === null
      ? a.coupon === b.coupon
      : a.coupon.applied === b.coupon.applied && a.coupon.amount === b.coupon.amount) &&
    a.returning === b.returning
  );
}

/**
 * Whether a time is on the shop's step by its clock (the server's check of
 * what a picker sent; review of PR 106): a whole minute whose minute of the
 * day is a multiple of the step.
 */
export function onStep(iso: string, timeZone: string, stepMinutes: number): boolean {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime()) || at.getUTCSeconds() !== 0 || at.getUTCMilliseconds() !== 0)
    return false;
  const [, time] = toLocalInput(at, timeZone).split("T");
  const [h, m] = time.split(":").map(Number);
  return (h * 60 + m) % stepOf(stepMinutes) === 0;
}

/** Every pickup and return of the draft on the step, or "off_step". */
export function stepProblem(
  draft: Pick<NewOrderDraft, "lines">,
  timeZone: string,
  stepMinutes: number,
): "off_step" | null {
  return draft.lines.every(
    (l) => onStep(l.pickupAt, timeZone, stepMinutes) && onStep(l.returnAt, timeZone, stepMinutes),
  )
    ? null
    : "off_step";
}
