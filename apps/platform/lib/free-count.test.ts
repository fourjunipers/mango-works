import { describe, expect, it } from "vitest";
import {
  askKey,
  asksFor,
  countLines,
  holdUntil,
  linesWithNext,
  namedTwice,
  reasonsFor,
  saveState,
  type CountLine,
  type FreeRow,
  type Keeper,
} from "./free-count";

/**
 * The free count of New order (one-order-page.md part C): what each line of
 * an unsaved order finds free, with the order's other lines taken off, and
 * what the Save buttons may do. Pure: the database's counts are given.
 */

const CLICK = "00000000-0000-4000-8000-000000000001";
const HELMET = "00000000-0000-4000-8000-000000000002";
const DELIVERY = "00000000-0000-4000-8000-000000000003";
const day = (d: number, h = 3) => `2026-12-${String(d).padStart(2, "0")}T${String(h).padStart(2, "0")}:00:00.000Z`;
const line = (over: Partial<CountLine> = {}): CountLine => ({
  productId: CLICK,
  pickupAt: day(20),
  returnAt: day(23),
  quantity: 1,
  unitId: null,
  ...over,
});
const row = (available: number | null, stock = available ?? 0): FreeRow => ({
  available,
  stock,
  unlimited: available === null,
});

/** Answers every ask with what `free` says of it. */
const count = (lines: CountLine[], free: (a: { productId: string; pickupAt: string; returnAt: string }) => FreeRow) =>
  countLines(lines, new Map(asksFor(lines).map((a) => [askKey(a), free(a)])));

describe("asksFor(): one call for all lines", () => {
  it("lines with the same model and dates are asked once", () => {
    expect(asksFor([line(), line(), line()])).toHaveLength(1);
  });
  it("ten models are ten items of one call, not ten calls", () => {
    const ten = Array.from({ length: 10 }, (_, i) => line({ productId: `${CLICK.slice(0, -2)}${10 + i}` }));
    expect(asksFor(ten)).toHaveLength(10);
  });
  it("lines whose dates overlap also ask for the time they share", () => {
    expect(asksFor([line(), line({ pickupAt: day(22), returnAt: day(25) })])).toContainEqual({
      productId: CLICK,
      pickupAt: day(22),
      returnAt: day(23),
    });
  });
  it("a return before the pickup is not asked", () => {
    expect(asksFor([line({ returnAt: day(19) })])).toEqual([]);
  });
});

describe("countLines()", () => {
  it("one free: the first line has it, the second line of the model is short", () => {
    expect(count([line(), line()], () => row(1))).toEqual([
      { free: 1, short: 0, own: false },
      { free: 0, short: 1, own: true },
    ]);
  });
  it("two free: two lines, none short", () => {
    expect(count([line(), line()], () => row(2)).map((c) => c?.short)).toEqual([0, 0]);
  });
  it("other dates that don't meet take nothing from each other", () => {
    expect(
      count([line(), line({ pickupAt: day(25), returnAt: day(27) })], () => row(1)).map((c) => c?.short),
    ).toEqual([0, 0]);
  });
  it("another model takes nothing", () => {
    expect(count([line(), line({ productId: HELMET })], () => row(1)).map((c) => c?.short)).toEqual([0, 0]);
  });
  it("one bike in the shop, back on the 23rd and out again at that minute: the database refuses it, so it is short", () => {
    const counts = count([line(), line({ pickupAt: day(23), returnAt: day(25) })], () => row(1, 1));
    expect(counts.map((c) => c?.short)).toEqual([0, 1]);
  });
  it("overlapping dates and two different bikes: never called short when it can be booked", () => {
    // A is free all week, B only on the 20th to the 21st. The first line can take B.
    const free = (a: { returnAt: string }) => row(a.returnAt === day(21) ? 2 : 1, 2);
    const counts = count([line({ returnAt: day(21) }), line({ returnAt: day(27) })], free);
    expect(counts.map((c) => c?.short)).toEqual([0, 0]);
  });
  it("a line that names its bike is served first, as the database does", () => {
    const counts = count([line(), line({ unitId: "u1" })], () => row(1));
    expect(counts.map((c) => c?.short)).toEqual([1, 0]);
  });
  it("five helmets, two free: three short", () => {
    expect(count([line({ productId: HELMET, quantity: 5 })], () => row(2))).toEqual([
      { free: 2, short: 3, own: false },
    ]);
  });
  it("a service has nothing to count, and a line not counted says nothing", () => {
    expect(count([line({ productId: DELIVERY })], () => row(null))).toEqual([{ free: null, short: 0, own: false }]);
    expect(countLines([line()], new Map())).toEqual([null]);
  });
});

describe("linesWithNext(): what the search says", () => {
  it("one free and already on the order: the search says 0 free", () => {
    const lines = [line()];
    const all = linesWithNext(lines, { pickupAt: day(20), returnAt: day(23) });
    expect(all.next).toEqual([CLICK]);
    const counts = count(all.lines, () => row(1));
    expect(counts[lines.length]?.free).toBe(0);
  });
});

describe("reasonsFor(): what keeps the bike", () => {
  const order = (over: Partial<Extract<Keeper, { kind: "order" }>> = {}): Keeper => ({
    kind: "order",
    unitId: "u1",
    orderId: "o1038",
    from: day(19),
    until: day(22, 11),
    late: false,
    waiting: false,
    ...over,
    blockedFrom: over.blockedFrom ?? over.from ?? day(19),
    blockedUntil: over.blockedUntil ?? over.until ?? day(22, 11),
  });

  it("the order that has it, until when", () => {
    expect(reasonsFor(line(), [order()])).toEqual([
      { kind: "order", orderId: "o1038", until: day(22, 11), late: false, waiting: false, several: false },
    ]);
  });
  it("two bikes: the one that comes back first", () => {
    const [first] = reasonsFor(line(), [order({ until: day(26) }), order({ unitId: "u2", orderId: "o2" })]);
    expect(first).toMatchObject({ orderId: "o2", several: true });
  });
  it("one bike on two orders within the dates: the last of them, it is free only then", () => {
    const [first] = reasonsFor(
      line(),
      [order({ until: day(21) }), order({ orderId: "o2", from: day(22), until: day(26) })],
    );
    expect(first).toMatchObject({ orderId: "o2", until: day(26) });
  });
  it("in repair is said as well", () => {
    expect(
      reasonsFor(line(), [order(), { kind: "repair", unitId: "u2", plate: "1กข 2345", from: day(1), until: day(24) }]),
    ).toMatchObject([
      { kind: "order", orderId: "o1038" },
      { kind: "repair", plate: "1กข 2345", until: day(24), count: 1 },
    ]);
  });
  it("orders at other times are not named", () => {
    expect(reasonsFor(line(), [order({ from: day(1), until: day(5) })])).toEqual([]);
  });
  it("a bike not brought back is named whatever the dates", () => {
    expect(reasonsFor(line(), [order({ from: day(1), until: day(17), late: true })])).toMatchObject([
      { late: true, until: day(17) },
    ]);
  });
  it("a line that names its bike hears only of that bike", () => {
    expect(
      reasonsFor(line({ unitId: "u2" }), [order(), order({ unitId: "u2", orderId: "o2" })]),
    ).toMatchObject([{ orderId: "o2", several: false }]);
  });
  it("a hold: until it runs out, not until the return", () => {
    const hold = { until: day(20, 8), asOf: day(20, 7) };
    expect(reasonsFor(line(), [order({ hold })])).toMatchObject([{ until: day(20, 8), hold }]);
  });
  it("a hold on one bike and a booking on another: the hold runs out first", () => {
    const hold = { until: day(20, 8), asOf: day(20, 7) };
    expect(
      reasonsFor(line(), [order({ until: day(21) }), order({ unitId: "u2", orderId: "o2", until: day(26), hold })]),
    ).toMatchObject([{ orderId: "o2", several: true, hold }]);
  });

  describe("the time between two rentals", () => {
    const day24 = { before: 0, after: 24 * 60 };
    it("back on the 19th, but its bike is kept a day longer: in the way, until then", () => {
      const back = order({ from: day(15), until: day(19, 11), blockedUntil: day(20, 11) });
      expect(reasonsFor(line(), [back])).toMatchObject([{ between: "after", until: day(20, 11) }]);
      expect(reasonsFor(line({ pickupAt: day(20, 11) }), [back])).toEqual([]);
    });
    it("this rental needs a day after it, and the next one starts sooner: in the way, and by when to be back", () => {
      const next = order({ from: day(23, 11), until: day(26) });
      expect(reasonsFor(line(), [next], day24)).toMatchObject([{ between: "before", until: day(22, 11) }]);
      // Staff not bound by it ("MW Online Booking Rules"): free.
      expect(reasonsFor(line(), [next])).toEqual([]);
    });
    it("this rental needs time before it", () => {
      const back = order({ from: day(15), until: day(20) });
      expect(reasonsFor(line(), [back])).toEqual([]);
      expect(reasonsFor(line(), [back], { before: 120, after: 0 })).toMatchObject([
        { between: "after", until: day(20, 5) },
      ]);
    });
    it("a bike back already is never said to be with its last customer", () => {
      const back = order({ from: day(15), until: day(21), returned: true, blockedUntil: day(20, 11) });
      expect(reasonsFor(line(), [back])).toMatchObject([{ between: "after", until: day(20, 11) }]);
    });
    it("the same bike twice on one order needs it too", () => {
      const lines = [line({ unitId: "u1" }), line({ unitId: "u1", pickupAt: day(23, 9), returnAt: day(25) })];
      expect(namedTwice(lines, 1)).toBe(false);
      expect(namedTwice(lines, 1, day24)).toBe(true);
    });
  });

  it("an order still waiting for a bike of its own", () => {
    expect(reasonsFor(line(), [order({ unitId: null, waiting: true })])).toMatchObject([{ waiting: true }]);
  });
});

describe("saveState(): Reserve", () => {
  const ok = { free: 1, short: 0, own: false, taken: false };
  const short = { free: 0, short: 1, own: false, taken: false };
  it("all free: Reserve", () => expect(saveState([ok], false)).toEqual({ can: true, short: 0 }));
  it("overbooking off and one short: Reserve is off", () =>
    expect(saveState([ok, short], false)).toEqual({ can: false, short: 1 }));
  it("overbooking on: Reserve, 1 short", () =>
    expect(saveState([ok, short], true)).toEqual({ can: true, short: 1 }));
  it("a bike chosen by its plate and taken is never saved short", () =>
    expect(saveState([{ ...short, taken: true }], true)).toEqual({ can: false, short: 1 }));
  it("not counted yet, or no answer: the database decides, as today", () => {
    expect(saveState([null], false)).toEqual({ can: true, short: 0 });
    expect(saveState(null, false)).toEqual({ can: true, short: 0 });
  });
});

describe("holdUntil()", () => {
  it("the moment, not the minutes", () => {
    expect(holdUntil(new Date("2026-12-25T07:40:12Z"), 60)).toBe("2026-12-25T08:40:12.000Z");
  });
});
