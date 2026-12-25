/**
 * The bike list (one-order-page.md, section 20): what staff see when they
 * choose a bike by its plate, on an order before pickup and on New order.
 *
 * Which bikes are free, and what keeps the others, is the database's answer
 * (platform.unit_choices(), read in lib/bike-list-read.ts); nothing here
 * works it out. This only adds what the database can't know: the bikes that
 * other lines of a New order not saved yet have chosen.
 */

/** What keeps a bike: one reason, the first in the way. */
export type Kept =
  | { what: "order"; orderId: string; number: number; until: string | null }
  | { what: "late"; orderId: string; number: number; due: string }
  | { what: "workshop"; until: string | null }
  /** On this order already, at an overlapping or touching time. */
  | { what: "this_order" }
  /** On another line of the form. */
  | { what: "other_line" }
  /** Not to be had, and nothing more to say. */
  | { what: "transfer" };

export type Bike = {
  unitId: string;
  /** Its plate; null while it has none. */
  name: string | null;
  /** The bike this rental has now. */
  current: boolean;
  free: boolean;
  /** Only when it is not free. */
  kept: Kept | null;
};

/** The list for a rental on an order. */
export type OrderBikes = {
  bikes: Bike[];
  /** The plate of the order's own bike when that is lost, sold or retired. */
  gone: string | null;
  /** The order's own bike is in the workshop. */
  inWorkshop: boolean;
  /** The rental has no bike yet: "the best free one" can be asked for. */
  noBike: boolean;
};

export type BikeRow = Omit<Bike, "current"> & { ticked: boolean };

/**
 * The rows: the free ones first, then the others, each part in the order the
 * database gave. `chosen` (New order): the bike with the tick; left out, it
 * is the one the rental has.
 */
export function bikeRows(
  bikes: readonly Bike[],
  form: { chosen?: string | null; onOtherLines?: ReadonlySet<string> } = {},
): BikeRow[] {
  const rows = bikes.map(({ current, ...b }): BikeRow => {
    const ticked = form.chosen === undefined ? current : b.unitId === form.chosen;
    return b.free && form.onOtherLines?.has(b.unitId)
      ? { ...b, ticked, free: false, kept: { what: "other_line" } }
      : { ...b, ticked };
  });
  return [...rows.filter((r) => r.free), ...rows.filter((r) => !r.free)];
}

/** A plate as it is compared: letters and digits (and Thai vowel signs) alone. */
const plain = (text: string) => text.toLocaleLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");

/** The rows whose plate has what was typed anywhere in it. */
export function findPlates(rows: readonly BikeRow[], query: string): BikeRow[] {
  const q = plain(query);
  return q === "" ? [...rows] : rows.filter((r) => r.name !== null && plain(r.name).includes(q));
}

type ChosenLine = { unitId: string | null; pickupAt: string; returnAt: string };

/**
 * The bikes other lines of the form have at a time that overlaps or touches
 * this line's: the database refuses the same bike twice there (unit_twice).
 */
export function unitsOnOtherLines(lines: readonly ChosenLine[], i: number): Set<string> {
  const from = (l: ChosenLine) => Date.parse(l.pickupAt);
  const to = (l: ChosenLine) => Date.parse(l.returnAt);
  const line = lines[i];
  return new Set(
    lines.flatMap((l, j) =>
      j !== i &&
      l.unitId !== null &&
      to(l) > from(l) &&
      from(l) <= to(line) &&
      from(line) <= to(l)
        ? [l.unitId]
        : [],
    ),
  );
}

/** Why the bike chosen on a line can't be had for its dates; null: it can. */
export function keptOf(
  bikes: readonly Bike[],
  chosen: string | null,
  onOtherLines: ReadonlySet<string>,
): Kept | null {
  if (chosen === null) return null;
  const row = bikeRows(bikes, { chosen, onOtherLines }).find((r) => r.ticked);
  // Not in the list any more: moved, lost or sold since it was chosen.
  return row ? row.kept : { what: "transfer" };
}
