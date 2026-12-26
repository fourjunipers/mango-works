/**
 * What staff see of a draft's price beside its total: the deposit asked and
 * each line, its VAT rate included. Reserve stores a draft priced again, so
 * it goes through at once only while all of these are what the page shows
 * (lib/reserve-at-once.ts); otherwise the window names what differs.
 *
 * Both sides come from the order as the page reads it (order_view()): as it
 * stands, and with the charges the re-price would send. Whole minor units.
 */
import { depositAsked, type DepositRental } from "./cancel-figures";
import type { DepositMode } from "./deposit-rule";

/** The order as order_view() gives it, as far as this reads it. */
export type SeenOrder = {
  rentals: readonly {
    id: string;
    parent_rental_id: string | null;
    status: string;
    product_name: string;
    current_product_name?: string | null;
  }[];
  lines: readonly {
    id: string;
    charge_id: string;
    rental_id: string | null;
    product_id: string | null;
    kind: string;
    period_start: string | null;
    period_end: string | null;
    amount: number;
    deposit?: number | null;
    tax_rate_bp?: number | null;
    void: boolean;
  }[];
  charges: readonly { id: string; status: "open" | "void"; total: number; deposit?: number | null }[];
  /** The database's own numbers: what is asked, and the pencil's choice. */
  deposits?: { mode?: DepositMode; required_total: number };
};

/** A rental's lines for one product, one start and one VAT rate, added up. */
export type SeenLine = {
  rentalId: string;
  productId: string | null;
  /** The product's name, for the window's words. */
  name: string;
  /** When its period starts (ms); null: no period. */
  at: number | null;
  tax: number | null;
  amount: number;
};
export type ReserveSeen = { deposit: number; lines: SeenLine[] };

type Line = Omit<SeenLine, "name"> & { deposit: number };

const at = (time: unknown) => (typeof time === "string" ? Date.parse(time) : null);
const keyOf = (l: Omit<SeenLine, "name" | "amount">) => JSON.stringify([l.rentalId, l.productId, l.at, l.tax]);

function seen(
  order: SeenOrder,
  charges: readonly number[],
  lines: readonly Line[],
  rentals: readonly DepositRental[] = order.rentals,
): ReserveSeen {
  const names = new Map(order.rentals.map((r) => [r.id, r.current_product_name ?? r.product_name]));
  const sums = new Map<string, SeenLine>();
  for (const { rentalId, productId, at, tax, amount } of lines) {
    const key = keyOf({ rentalId, productId, at, tax });
    const before = sums.get(key)?.amount ?? 0;
    sums.set(key, { rentalId, productId, name: names.get(rentalId) ?? "", at, tax, amount: before + amount });
  }
  return {
    deposit: depositAsked(
      charges,
      lines.map((l) => ({ rental: l.rentalId, deposit: l.deposit })),
      rentals,
      new Set(rentals.filter((r) => r.status === "canceled").map((r) => r.id)),
      order.deposits?.mode,
    ),
    // A free line, or one taken back in full, is no figure to compare.
    lines: [...sums.values()].filter((l) => l.amount !== 0),
  };
}

const stored = (order: SeenOrder, gone: ReadonlySet<string>): Line[] =>
  order.lines.flatMap((l) =>
    l.void || l.rental_id === null || gone.has(l.charge_id)
      ? []
      : [
          {
            rentalId: l.rental_id,
            productId: l.product_id,
            at: at(l.period_start),
            tax: l.tax_rate_bp ?? null,
            amount: Number(l.amount),
            deposit: Number(l.deposit ?? 0),
          },
        ],
  );
const depositsOf = (order: SeenOrder, gone: ReadonlySet<string>) =>
  order.charges.filter((c) => c.status !== "void" && !gone.has(c.id)).map((c) => Number(c.deposit ?? 0));

/** The draft as the page shows it: the deposit is the database's own number. */
export function seenOf(order: SeenOrder): ReserveSeen {
  const now = seen(order, depositsOf(order, new Set()), stored(order, new Set()));
  return order.deposits ? { ...now, deposit: Number(order.deposits.required_total) } : now;
}

/** The same with a re-price stored: a charge with no money on it goes, the ones sent come beside the rest. */
export function seenAfter(
  order: SeenOrder,
  replace: readonly { charge_id: string; allocated: string }[],
  sent: readonly { deposit?: string; lines: readonly object[] }[],
  /** The rentals by position: a sent line names its rental by that index. With each one's own deposit. */
  rentals: readonly DepositRental[] = order.rentals,
): ReserveSeen {
  const gone = new Set(replace.filter((r) => BigInt(r.allocated) === BigInt(0)).map((r) => r.charge_id));
  const added = sent.flatMap((c) =>
    (c.lines as readonly Record<string, unknown>[]).flatMap((l): Line[] =>
      typeof l.rental === "number"
        ? [
            {
              rentalId: rentals[l.rental].id,
              productId: typeof l.product_id === "string" ? l.product_id : null,
              at: at(l.period_start),
              tax: typeof l.tax_rate_bp === "number" ? l.tax_rate_bp : null,
              amount: Number(l.amount),
              deposit: Number(l.deposit ?? 0),
            },
          ]
        : [],
    ),
  );
  return seen(
    order,
    [...depositsOf(order, gone), ...sent.map((c) => Number(c.deposit ?? 0))],
    [...stored(order, gone), ...added],
    rentals,
  );
}

/** Whether both say the very same figures (a name is a word, not a figure). */
export function sameSeen(a: ReserveSeen, b: ReserveSeen): boolean {
  const key = (s: ReserveSeen) =>
    JSON.stringify([s.deposit, s.lines.map((l) => `${keyOf(l)}${l.amount}`).sort()]);
  return key(a) === key(b);
}

export type SeenChange = {
  name: string;
  /** Its period, only where the bike comes to the same and its months don't. */
  at: number | null;
  was: number;
  now: number;
};

/** What the window names. `vat`: only a VAT rate moved, inside the same prices. */
export function seenChanges(
  was: ReserveSeen,
  now: ReserveSeen,
): { deposit: { was: number; now: number } | null; lines: SeenChange[]; vat: boolean } {
  const by = (of: (l: SeenLine) => unknown[]) => {
    const all = new Map<string, SeenChange & { bike: string }>();
    for (const [side, s] of [["was", was], ["now", now]] as const)
      for (const l of s.lines) {
        const key = JSON.stringify(of(l));
        const row = all.get(key) ?? { name: l.name, at: l.at, was: 0, now: 0, bike: bikeOf(l) };
        row[side] += l.amount;
        all.set(key, row);
      }
    return [...all.values()].filter((r) => r.was !== r.now);
  };
  const bikeOf = (l: SeenLine) => JSON.stringify([l.rentalId, l.productId]);
  const bikes = by((l) => [l.rentalId, l.productId]);
  const whole = new Set(bikes.map((r) => r.bike));
  const lines = [
    ...bikes.map((r) => ({ ...r, at: null })),
    ...by((l) => [l.rentalId, l.productId, l.at]).filter((r) => !whole.has(r.bike)),
  ].map(({ name, at, was, now }) => ({ name, at, was, now }));
  return {
    deposit: was.deposit === now.deposit ? null : { was: was.deposit, now: now.deposit },
    lines,
    vat: lines.length === 0 && !sameSeen({ ...was, deposit: 0 }, { ...now, deposit: 0 }),
  };
}

/** Figures a browser sent back; null when they are not figures at all. */
export function seenSent(sent: unknown): ReserveSeen | null {
  const s = sent as { deposit?: unknown; lines?: unknown } | null | undefined;
  if (!s || !Number.isSafeInteger(s.deposit) || !Array.isArray(s.lines)) return null;
  const orNull = (v: unknown) => v === null || Number.isSafeInteger(v);
  const lines = s.lines as (Partial<Record<keyof SeenLine, unknown>> | null)[];
  const good = lines.every(
    (l) =>
      l !== null &&
      typeof l === "object" &&
      typeof l.rentalId === "string" &&
      (l.productId === null || typeof l.productId === "string") &&
      orNull(l.at) &&
      orNull(l.tax) &&
      Number.isSafeInteger(l.amount),
  );
  return good ? { deposit: s.deposit as number, lines: lines as SeenLine[] } : null;
}
