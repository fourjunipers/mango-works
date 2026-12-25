/**
 * What Cancel rental shows before anything is stored: the whole order's
 * total before and after, each bike that stays and then costs something
 * else (with the reason), what is still owed or left as credit, and the
 * deposit asked.
 *
 * Worked out from the order as the order page reads it (order_view()) and
 * from the very charges cancel_rental() would be sent, never from the
 * re-price's own totals: those cover only the charges priced again, and an
 * extension, a bike added later or an extra charge typed by staff is on the
 * order too. Amounts are whole minor units; a bike's are what its lines on
 * the page come to, its extras' included.
 */
import { isTakenBack } from "./price-change-carry";
import type { DepositMode } from "./deposit-rule";
import type { PricedAs } from "./order-changes";

/** A line as order_view() gives it, as far as this reads it. */
export type CancelLine = {
  id: string;
  charge_id: string;
  rental_id: string | null;
  kind: string;
  period_start: string | null;
  period_end: string | null;
  amount: number;
  discount_total?: number | null;
  deposit?: number | null;
  tax_rate_bp?: number | null;
  void: boolean;
};

/** A rental, as far as the deposit it asks for goes. */
export type DepositRental = {
  id: string;
  status: string;
  returned_at?: string | null;
  /** Its own number from the pencil or a bike change (rentals.deposit_asked): it wins over the lines. */
  deposit_asked?: number | null;
};

/** A charge the cancel sends (bookingChargeOf() and its siblings, a difference). */
export type CancelSentCharge = {
  total: string;
  deposit?: string;
  lines: readonly object[];
};

export type CancelInput = {
  /** Every rental, by position: a sent line names its rental by that index. */
  rentals: readonly (DepositRental & { parent_rental_id: string | null })[];
  lines: readonly CancelLine[];
  charges: readonly { id: string; status: "open" | "void"; total: number; deposit?: number | null }[];
  /** order_charges.batch: which call wrote a charge (isTakenBack()). */
  batchOf: (chargeId: string) => number;
  /** What is open on the order's charges, and its credit (order_money()). */
  owed: number;
  credit: number;
  /** The rental canceled, and its extras. */
  cancel: readonly string[];
  replace: readonly { charge_id: string; allocated: string }[];
  sent: readonly CancelSentCharge[];
  /** The order's coupon: null when it has none, or keeps it untouched. */
  coupon: "on" | "off" | "returning" | null;
  /** The pencil's choice (orders.deposit_mode): "none" asks nothing. */
  depositMode?: DepositMode;
};

/** Why a bike that stays costs something else. */
export type CancelWhy =
  | "price"
  | "coupon_off"
  | "discount"
  | "other";

export type CancelFigures = {
  /** The whole order's total, as the page's Totals say it, and after the cancel. */
  before: number;
  total: number;
  /** After the cancel: above 0 is still owed, below 0 stays as credit. */
  balance: number;
  changed: { rentalId: string; before: number; after: number; why: CancelWhy[] }[];
  /** The coupon comes off: it doesn't fit what stays, or the returning-customer discount is bigger. */
  couponOff: "off" | "returning" | null;
  taxChanged: boolean;
  /** What the order asks as a deposit. */
  deposit: { before: number; after: number };
};

/** The figures a dialog showed, with how they were priced: Confirm sends them back. */
export type ShownCancel = CancelFigures & { pricedAs: PricedAs };

type Line = {
  rental: string | null;
  charge: string | null;
  kind: string;
  start: number | null;
  end: number | null;
  amount: number;
  discount: number;
  deposit: number;
  tax: number | null;
};

const at = (time: unknown) => (typeof time === "string" ? Date.parse(time) : null);
const sum = <T>(all: readonly T[], of: (x: T) => number) => all.reduce((s, x) => s + of(x), 0);
/** The lines that price a rental: not a credit, nor a line that takes one back. */
const isPrice = (l: { kind: string }) => l.kind === "period" || l.kind === "extra";

export function cancelFigures(input: CancelInput): CancelFigures {
  const { rentals, cancel } = input;
  const gone = new Set([...rentals.filter((r) => r.status === "canceled").map((r) => r.id), ...cancel]);
  const parent = new Map(rentals.map((r) => [r.id, r.parent_rental_id]));
  const bikeOf = (id: string) => parent.get(id) ?? id;

  const open = input.charges.filter((c) => c.status !== "void");
  const live = input.lines.filter((l) => !l.void);
  const stored = (l: CancelLine): Line => ({
    rental: l.rental_id,
    charge: l.charge_id,
    kind: l.kind,
    start: at(l.period_start),
    end: at(l.period_end),
    amount: Number(l.amount),
    discount: Number(l.discount_total ?? 0),
    deposit: Number(l.deposit ?? 0),
    tax: l.tax_rate_bp ?? null,
  });
  const sent: Line[] = input.sent.flatMap((c) =>
    (c.lines as readonly Record<string, unknown>[]).map((l) => ({
      rental: typeof l.rental === "number" ? rentals[l.rental].id : null,
      charge: null,
      kind: String(l.kind),
      start: at(l.period_start),
      end: at(l.period_end),
      amount: Number(l.amount),
      discount: Number(l.discount_total ?? 0),
      deposit: Number(l.deposit ?? 0),
      tax: typeof l.tax_rate_bp === "number" ? l.tax_rate_bp : null,
    })),
  );

  // As replace_charges() does it: a charge with money on it stays, and one
  // whose allocations add up to 0 is voided.
  const replaced = new Set(input.replace.map((r) => r.charge_id));
  const voided = new Set(input.replace.filter((r) => BigInt(r.allocated) === BigInt(0)).map((r) => r.charge_id));
  const stays = open.filter((c) => !voided.has(c.id));
  const linesBefore = live.map(stored);
  const linesAfter = [...linesBefore.filter((l) => !voided.has(l.charge!)), ...sent];

  const before = sum(open, (c) => Number(c.total));
  const total = sum(stays, (c) => Number(c.total)) + sum(input.sent, (c) => Number(c.total));

  // Each bike's price in force on the charges priced again: its lines but
  // those taken back since, now and with what the cancel sends.
  const credits = live
    .filter((l) => l.kind === "credit")
    .map((l) => ({ ...l, charge_batch: input.batchOf(l.charge_id) }));
  const priceBefore = live
    .filter(
      (l) =>
        replaced.has(l.charge_id) &&
        isPrice(l) &&
        !isTakenBack({ ...l, charge_batch: input.batchOf(l.charge_id) }, credits),
    )
    .map(stored);
  const takenBack = sent.filter((l) => l.kind === "credit");
  const priceAfter = [
    ...priceBefore.filter((l) => {
      if (voided.has(l.charge!)) return false;
      const by = takenBack.findIndex(
        (t) => t.rental === l.rental && t.start === l.start && t.end === l.end && t.amount === -l.amount,
      );
      if (by >= 0) takenBack.splice(by, 1);
      return by < 0;
    }),
    ...sent.filter(isPrice),
  ];

  const of = (lines: readonly Line[], bike: string) =>
    lines.filter((l) => l.rental !== null && !gone.has(l.rental) && bikeOf(l.rental) === bike);
  const amountOf = (lines: readonly Line[], bike: string) => sum(of(lines, bike), (l) => l.amount);
  const off = input.coupon === "off" || input.coupon === "returning" ? input.coupon : null;
  const bikes = rentals.filter((r) => r.parent_rental_id === null && !gone.has(r.id)).map((r) => r.id);

  const changed = bikes.flatMap((bike) => {
    const was = amountOf(linesBefore, bike);
    const now = amountOf(linesAfter, bike);
    if (was === now) return [];
    const [old, next] = [of(priceBefore, bike), of(priceAfter, bike)];
    const listed = (lines: readonly Line[]) => sum(lines, (l) => l.amount + l.discount);
    const discount = (lines: readonly Line[]) => sum(lines, (l) => l.discount);
    const why: CancelWhy[] = [];
    // Charges of what happened after its pickup (an extension, a swap, an
    // early return) are not priced again: then what moved is not the shop's price.
    const later = live.some(
      (l) =>
        l.rental_id !== null &&
        bikeOf(l.rental_id) === bike &&
        !replaced.has(l.charge_id) &&
        l.kind !== "manual",
    );
    if (listed(old) !== listed(next)) why.push(later ? "other" : "price");
    if (discount(old) !== discount(next)) why.push(off === "off" ? "coupon_off" : "discount");
    return [{ rentalId: bike, before: was, after: now, why: why.length ? why : (["other"] as CancelWhy[]) }];
  });
  const rates = (lines: readonly Line[], bike: string) =>
    [...new Set(of(lines, bike).map((l) => l.tax))].sort().join();

  return {
    before,
    total,
    balance: input.owed - input.credit + total - before,
    changed,
    couponOff: off,
    taxChanged: bikes.some((bike) => rates(priceBefore, bike) !== rates(priceAfter, bike)),
    deposit: {
      before: depositAsked(
        open.map((c) => Number(c.deposit ?? 0)),
        linesBefore,
        rentals,
        new Set(rentals.filter((r) => r.status === "canceled").map((r) => r.id)),
        input.depositMode,
      ),
      after: depositAsked(
        [...stays.map((c) => Number(c.deposit ?? 0)), ...input.sent.map((c) => Number(c.deposit ?? 0))],
        linesAfter,
        rentals,
        gone,
        input.depositMode,
      ),
    },
  };
}

/**
 * The deposit an order asks, as platform_private.deposits_required() works
 * it out (the deposit rule, 20270101003740): nothing under "No deposit";
 * else each rental's own number, or what its lines say, of those neither
 * canceled nor returned, and what the charges ask beyond their lines while
 * one such rental is left. A change of one changes the other
 * (tests/db/remove-line-deposit.test.ts).
 */
export function depositAsked(
  charges: readonly number[],
  lines: readonly Pick<Line, "rental" | "deposit">[],
  rentals: readonly DepositRental[],
  gone: ReadonlySet<string>,
  mode: DepositMode = "bikes",
): number {
  if (mode === "none") return 0;
  const named = lines.filter((l) => l.rental !== null);
  const live = rentals.filter((r) => !gone.has(r.id) && !r.returned_at);
  const own = sum(live, (r) =>
    r.deposit_asked === null || r.deposit_asked === undefined
      ? sum(named.filter((l) => l.rental === r.id), (l) => l.deposit)
      : Number(r.deposit_asked),
  );
  const noneLeft = rentals.length > 0 && live.length === 0;
  return own + (noneLeft ? 0 : Math.max(0, sum(charges, (d) => d) - sum(named, (l) => l.deposit)));
}

/** Whether Confirm works out the very figures the dialog showed (the reasons are words, not figures). */
export function sameFigures(shown: ShownCancel, now: ShownCancel): boolean {
  const key = (f: ShownCancel) =>
    JSON.stringify([
      f.before,
      f.total,
      f.balance,
      f.couponOff,
      f.deposit.before,
      f.deposit.after,
      f.changed.map((c) => [c.rentalId, c.before, c.after].join()).sort(),
    ]);
  return key(shown) === key(now);
}
