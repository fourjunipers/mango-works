/**
 * New order's draft (Phase 3 stage 9; docs/phase-3-plan.md §9, §9.1, §9.2):
 * what the screen holds before anything is saved, the checks made before it
 * is sent, "apply to all", the first line's default dates on the shop's time
 * step, and the server's priced answer as the screen shows it. Pure: the
 * price is planStaffBooking()'s (lib/staff-booking.ts), never worked out
 * here; this only reads it into numbers the page formats.
 */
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
};

export type NewOrderDraft = {
  /** Staff orders are counter or phone orders: a read-only badge (§9.1). */
  channel: "walk_in" | "phone";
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
  if (draft.channel !== "walk_in" && draft.channel !== "phone")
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
 * (9:07 with a 15-minute step is 9:15) to the same time the next day.
 */
export function defaultDates(
  now: Date,
  timeZone: string,
  stepMinutes: number,
): { pickupAt: string; returnAt: string } {
  const step = stepOf(stepMinutes);
  const [date, time] = toLocalInput(now, timeZone).split("T");
  const [h, m] = time.split(":").map(Number);
  const minutes = Math.ceil((h * 60 + m + 1) / step) * step;
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCMinutes(minutes);
  const local = day.toISOString().slice(0, 16);
  const start = fromLocalInput(local, timeZone) ?? now;
  const nextDay = new Date(`${local}:00Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const end =
    fromLocalInput(nextDay.toISOString().slice(0, 16), timeZone) ??
    new Date(start.getTime() + 86_400_000);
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
  /** The charges as they will be stored: the booking, then each later month (§6.3). */
  charges: { kind: "booking" | "period"; dueAt: string; total: number }[];
  /** The coupon's outcome when a code was given. */
  coupon: { applied: boolean; amount: number } | null;
};

const n = (v: bigint) => Number(v);

/**
 * The plan as the screen shows it. A draft line of N bikes is one quote
 * line (`String(index)`) priced for N; the lines are read by that id.
 */
export function pricedDraftOf(
  planned: {
    quote: Priced;
    priced: { kind: "booking" | "period"; dueAt: Date; quote: Priced }[];
    coupon: { applied: boolean } | null;
    couponUse: { amount: bigint } | null;
    taxInclusive: boolean;
  },
  draft: Pick<NewOrderDraft, "lines">,
): PricedDraft {
  const byId = new Map(planned.quote.lines.map((l) => [l.id, l]));
  return {
    lines: draft.lines.map((_, i) => {
      const line = byId.get(String(i));
      return {
        amount: line ? n(line.amount) : 0,
        listPrice: line ? n(line.listPrice) : 0,
        discount: line ? n(line.discount) : 0,
      };
    }),
    total: n(planned.quote.totals.total),
    net: n(planned.quote.totals.net),
    vat: planned.quote.taxGroups
      .filter((g) => g.vat !== BigInt(0))
      .map((g) => ({ rateBp: g.rateBp, amount: n(g.vat) })),
    taxInclusive: planned.taxInclusive,
    deposit: n(planned.quote.deposit.amount),
    charges: planned.priced.map((c) => ({
      kind: c.kind,
      dueAt: c.dueAt.toISOString(),
      total: n(c.quote.totals.total),
    })),
    coupon: planned.coupon
      ? {
          applied: planned.coupon.applied,
          amount: planned.couponUse ? n(planned.couponUse.amount) : 0,
        }
      : null,
  };
}
