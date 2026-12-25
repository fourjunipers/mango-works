/**
 * The free count of New order (one-order-page.md, part C): how many are free
 * for each line's own dates, with the order's other lines taken off, what
 * keeps the rest, and what the Save buttons may do.
 *
 * Every number comes from platform.availability(), asked in one call for all
 * lines; nothing here counts bikes a second time. **It is a help, not a
 * promise: create_order() decides, under its locks.** So a line is called
 * short only when it surely is: with overbooking off that greys Reserve, and
 * an order that could be booked must never be kept from the button. Where the
 * lines' dates only partly meet, a rare order may still be refused at Reserve.
 */

export type Dates = { productId: string; pickupAt: string; returnAt: string };
export type CountLine = Dates & {
  quantity: number;
  /** The bike chosen by its plate; null: any. */
  unitId: string | null;
};

/** availability()'s answer for one model and dates. */
export type FreeRow = { available: number | null; stock: number | null; unlimited: boolean };

export type LineCount = {
  /** Free for this line; null: a service, nothing to count. */
  free: number | null;
  /** How many of its quantity find none. */
  short: number;
  /** The order's own lines took what was free. */
  own: boolean;
};

export const askKey = (a: Dates) => `${a.productId}|${Date.parse(a.pickupAt)}|${Date.parse(a.returnAt)}`;

const from = (l: Dates) => Date.parse(l.pickupAt);
const to = (l: Dates) => Date.parse(l.returnAt);
const valid = (l: Dates) => to(l) > from(l);

/** The order the database serves the lines in: those that name a bike first. */
function serving(lines: readonly CountLine[]): number[] {
  const all = lines.map((_, i) => i).filter((i) => valid(lines[i]));
  return [...all.filter((i) => lines[i].unitId), ...all.filter((i) => !lines[i].unitId)];
}

type Meeting = {
  /** Lines that need a bike each at one moment, this one left out. */
  others: number[];
  /** The time all of them share; null: they only touch, so the stock is the limit. */
  shared: Dates | null;
};

/**
 * Where line `i` meets lines of its model served before it. At one moment
 * each of them has a bike of its own, free for all the time they share, so
 * they can't be more than are free for that time. A bike is never on an
 * order twice at dates that touch either (the database's rule).
 */
function meetings(lines: readonly CountLine[], i: number, before: readonly number[]): Meeting[] {
  const line = lines[i];
  const same = before.filter((j) => lines[j].productId === line.productId);
  const out: Meeting[] = [];
  const moments = new Set([from(line), to(line), ...same.map((j) => from(lines[j]))]);
  for (const at of moments) {
    if (at < from(line) || at > to(line)) continue;
    const inside = at < to(line) ? same.filter((j) => from(lines[j]) <= at && at < to(lines[j])) : [];
    if (inside.length > 0) {
      const all = [line, ...inside.map((j) => lines[j])];
      out.push({
        others: inside,
        shared: {
          productId: line.productId,
          pickupAt: new Date(Math.max(...all.map(from))).toISOString(),
          returnAt: new Date(Math.min(...all.map(to))).toISOString(),
        },
      });
    }
    const touching = same.filter((j) => from(lines[j]) <= at && at <= to(lines[j]));
    if (touching.length > inside.length) out.push({ others: touching, shared: null });
  }
  return out;
}

/** What to ask availability() for these lines, each once. */
export function asksFor(lines: readonly CountLine[]): Dates[] {
  const asks = new Map<string, Dates>();
  const add = ({ productId, pickupAt, returnAt }: Dates) =>
    asks.set(askKey({ productId, pickupAt, returnAt }), { productId, pickupAt, returnAt });
  const order = serving(lines);
  order.forEach((i, n) => {
    add(lines[i]);
    for (const m of meetings(lines, i, order.slice(0, n))) if (m.shared) add(m.shared);
  });
  return [...asks.values()];
}

/** Each line's count, in the lines' order; null: not known. */
export function countLines(
  lines: readonly CountLine[],
  rows: ReadonlyMap<string, FreeRow>,
): (LineCount | null)[] {
  const out: (LineCount | null)[] = lines.map(() => null);
  const order = serving(lines);
  order.forEach((i, n) => {
    const row = rows.get(askKey(lines[i]));
    if (!row) return;
    if (row.unlimited || row.available === null) {
      out[i] = { free: null, short: 0, own: false };
      return;
    }
    let free = row.available;
    for (const m of meetings(lines, i, order.slice(0, n))) {
      const limit = m.shared ? rows.get(askKey(m.shared))?.available : row.stock;
      if (limit === null || limit === undefined) continue;
      free = Math.min(free, limit - m.others.reduce((sum, j) => sum + lines[j].quantity, 0));
    }
    free = Math.max(free, 0);
    const short = Math.max(lines[i].quantity - free, 0);
    out[i] = { free, short, own: short > 0 && free < row.available };
  });
  return out;
}

/**
 * The lines with one more of each of their models at `dates`: what the next
 * line added from the search would find free.
 */
export function linesWithNext(
  lines: readonly CountLine[],
  dates: { pickupAt: string; returnAt: string },
): { lines: CountLine[]; next: string[] } {
  const next = [...new Set(lines.map((l) => l.productId))];
  return {
    next,
    // One each, last: the order's own lines are taken off it, and as every
    // one is of another model, none of them takes from the next.
    lines: [
      ...lines,
      ...next.map((productId) => ({
        productId,
        pickupAt: dates.pickupAt,
        returnAt: dates.returnAt,
        quantity: 1,
        unitId: null,
      })),
    ],
  };
}

// ------------------------------------------------------------ what keeps a bike

/** Minutes a rental's bike must be free before and after it (what binds staff). */
export type Gap = { before: number; after: number };
export const NO_GAP: Gap = { before: 0, after: 0 };

/** A hold: when it runs out, and when that was read. */
export type Hold = { until: string; asOf: string };

export type Keeper =
  | {
      kind: "order";
      /** Null: the order waits for a bike of its own. */
      unitId: string | null;
      orderId: string;
      from: string;
      until: string;
      /** The time its bike is blocked, as the database keeps it: with the time between rentals. */
      blockedFrom: string;
      blockedUntil: string;
      /** Out, and past its return. */
      late: boolean;
      waiting: boolean;
      hold?: Hold | null;
      /** Back already: only the time after it is still blocked. */
      returned?: boolean;
    }
  | { kind: "repair"; unitId: string; plate: string | null; from: string | null; until: string | null };

export type Reason =
  | {
      kind: "order";
      orderId: string;
      /** The order's number, for those who may read orders. */
      number?: number | null;
      until: string;
      late: boolean;
      waiting: boolean;
      /** More than one bike of the model is with customers: this one is back first. */
      several: boolean;
      /** Only held: `until` is when the hold runs out. */
      hold?: Hold;
      /**
       * The dates don't meet, only the time between rentals: `until` is the
       * earliest pickup after that order, or the latest return before it.
       */
      between?: "after" | "before";
    }
  | { kind: "repair"; plate: string | null; until: string | null; count: number };

const MINUTE = 60_000;
type OrderKeeper = Extract<Keeper, { kind: "order" }>;

/** When the bike is free again: a hold gives it back when it runs out. */
function endOf(k: Keeper): number {
  if (k.kind === "order") return Date.parse(k.hold ? k.hold.until : k.blockedUntil);
  return k.until === null ? Infinity : Date.parse(k.until);
}

/** The time a keeper blocks its bike. */
const blocked = (k: Keeper): [number, number] =>
  k.kind === "order"
    ? [Date.parse(k.blockedFrom), Date.parse(k.blockedUntil)]
    : [k.from === null ? -Infinity : Date.parse(k.from), endOf(k)];

/** What the order's sentence needs: until when, and why. */
function untilOf(k: OrderKeeper, line: CountLine, gap: Gap): Pick<Extract<Reason, { kind: "order" }>, "until" | "hold" | "between"> {
  if (k.hold) return { until: k.hold.until, hold: k.hold };
  const meets = !k.returned && Date.parse(k.from) < to(line) && Date.parse(k.until) > from(line);
  if (k.late || k.waiting || meets) return { until: k.until };
  const [start, end] = blocked(k);
  return Date.parse(k.from) < from(line)
    ? { between: "after", until: new Date(end + gap.before * MINUTE).toISOString() }
    : { between: "before", until: new Date(start - gap.after * MINUTE).toISOString() };
}

/**
 * Why a line finds none: the order that gives a bike back first, and a bike
 * in repair. A bike on two orders within the dates is with the later one.
 * Judged by the time each keeper blocks its bike and by the time this rental
 * would (`gap`), as Reserve does.
 */
export function reasonsFor(line: CountLine, keepers: readonly Keeper[], gap: Gap = NO_GAP): Reason[] {
  const start = from(line) - gap.before * MINUTE;
  const end = to(line) + gap.after * MINUTE;
  const inWay = keepers.filter((k) => {
    if (line.unitId && k.unitId !== line.unitId) return false;
    if (k.kind === "order" && k.late) return true;
    const [a, b] = blocked(k);
    return a < end && b > start;
  });
  const last = new Map<string, Keeper>();
  for (const k of inWay) {
    if (k.unitId === null) continue;
    const held = last.get(k.unitId);
    if (!held || endOf(k) > endOf(held)) last.set(k.unitId, k);
  }
  const kept = [...last.values()];
  // A late bike comes back nobody knows when: named only when no other is.
  const orders = kept
    .filter((k) => k.kind === "order")
    .sort((a, b) => Number(a.late) - Number(b.late) || endOf(a) - endOf(b));
  const repairs = kept.filter((k) => k.kind === "repair").sort((a, b) => endOf(a) - endOf(b));
  const order =
    orders[0] ??
    inWay.filter((k) => k.kind === "order").sort((a, b) => endOf(a) - endOf(b))[0];
  return [
    ...(order
      ? [
          {
            kind: "order" as const,
            orderId: order.orderId,
            ...untilOf(order, line, gap),
            late: order.late,
            waiting: order.waiting,
            several: orders.length > 1,
          },
        ]
      : []),
    ...(repairs[0]
      ? [
          {
            kind: "repair" as const,
            plate: repairs[0].plate,
            until: repairs[0].until,
            count: repairs.length,
          },
        ]
      : []),
  ];
}

/** An earlier line names the same bike at dates that overlap, touch, or leave too little time between. */
export function namedTwice(lines: readonly CountLine[], i: number, gap: Gap = NO_GAP): boolean {
  const line = lines[i];
  const between = (gap.before + gap.after) * MINUTE;
  const meet = (a: number, b: number) => a <= b || a < b + between;
  return (
    line.unitId !== null &&
    lines
      .slice(0, i)
      .some((l) => l.unitId === line.unitId && meet(from(l), to(line)) && meet(from(line), to(l)))
  );
}

// ------------------------------------------------------------ the buttons

/** A line as the screen shows it. */
export type LineFree = LineCount & {
  /** The bike chosen by its plate is not free: never saved short. */
  taken: boolean;
  reasons: Reason[];
};

/**
 * Reserve and Hold: off when a line is short and the shop doesn't overbook,
 * or when the bike chosen is taken. A line not counted keeps nobody from
 * the button: the database decides.
 */
export function saveState(
  counts: readonly (Pick<LineFree, "short" | "taken"> | null)[] | null,
  overbooking: boolean,
): { can: boolean; short: number } {
  const all = (counts ?? []).filter((c) => c !== null);
  const short = all.reduce((sum, c) => sum + c.short, 0);
  return { can: short === 0 || (overbooking && !all.some((c) => c.taken)), short };
}

/** When a hold made now runs out. */
export function holdUntil(now: Date, minutes: number): string {
  return new Date(now.getTime() + minutes * 60_000).toISOString();
}
