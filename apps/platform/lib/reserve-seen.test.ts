/** What Reserve would store, against what the order page shows: the deposit and each line, not only the total. */
import { describe, expect, it } from "vitest";
import { sameSeen, seenAfter, seenChanges, seenOf, type SeenOrder } from "./reserve-seen";

const START = "2027-01-04T03:00:00+00:00";
const MONTH2 = "2027-02-04T03:00:00+00:00";
type Row = SeenOrder["lines"][number];
const line = (rental: string, amount: number, over: Partial<Row> = {}): Row => ({
  id: `${rental}-${over.period_start ?? START}`,
  charge_id: "c1",
  rental_id: rental,
  product_id: `p-${rental}`,
  kind: "period",
  period_start: START,
  period_end: MONTH2,
  amount,
  deposit: 0,
  tax_rate_bp: 700,
  void: false,
  ...over,
});
const order = (lines: Row[], deposit = 200000): SeenOrder => ({
  rentals: ["a", "b"].map((id) => ({
    id,
    parent_rental_id: null,
    status: "upcoming",
    product_name: `Bike ${id.toUpperCase()}`,
  })),
  lines,
  charges: [{ id: "c1", status: "open", total: 75000, deposit }],
});
const two = order([line("a", 40000), line("b", 35000)]);
/** A charge as repriceBooking() sends it: times written the other way, amounts as text. */
const sent = (amounts: [number, number][], deposit = 200000, tax = 700, start = "2027-01-04T03:00:00.000Z") => [
  {
    total: "75000",
    deposit: String(deposit),
    lines: amounts.map(([rental, amount]) => ({
      rental,
      kind: "period",
      product_id: `p-${"ab"[rental]}`,
      period_start: start,
      period_end: MONTH2,
      amount: String(amount),
      deposit: "0",
      tax_rate_bp: tax,
    })),
  },
];
const replace = [{ charge_id: "c1", allocated: "0" }];
const changes = (now: ReturnType<typeof seenOf>) => seenChanges(seenOf(two), now);

describe("what Reserve would store against what the page shows", () => {
  it("the same prices, deposit and VAT: the same, whatever the charge's id or how a time is written", () => {
    const now = seenAfter(two, replace, sent([[0, 40000], [1, 35000]]));
    expect(sameSeen(seenOf(two), now)).toBe(true);
    expect(changes(now)).toEqual({ deposit: null, lines: [], vat: false });
  });

  it("the deposit went from 2,000 to 3,000 at the same total", () => {
    const now = seenAfter(two, replace, sent([[0, 40000], [1, 35000]], 300000));
    expect(sameSeen(seenOf(two), now)).toBe(false);
    expect(changes(now)).toEqual({ deposit: { was: 200000, now: 300000 }, lines: [], vat: false });
  });

  it("one bike 50 up and another 50 down: both named", () => {
    const now = seenAfter(two, replace, sent([[0, 45000], [1, 30000]]));
    expect(sameSeen(seenOf(two), now)).toBe(false);
    expect(changes(now).lines).toEqual([
      { name: "Bike A", at: null, was: 40000, now: 45000 },
      { name: "Bike B", at: null, was: 35000, now: 30000 },
    ]);
  });

  it("one bike's month up and its next one down: the months are named by their day", () => {
    const months = order([line("a", 40000), line("a", 35000, { period_start: MONTH2 })]);
    const now = seenOf(order([line("a", 45000), line("a", 30000, { period_start: MONTH2 })]));
    expect(seenChanges(seenOf(months), now).lines).toEqual([
      { name: "Bike A", at: Date.parse(START), was: 40000, now: 45000 },
      { name: "Bike A", at: Date.parse(MONTH2), was: 35000, now: 30000 },
    ]);
  });

  it("the VAT inside the same price changed", () => {
    const now = seenAfter(two, replace, sent([[0, 40000], [1, 35000]], 200000, 1000));
    expect(sameSeen(seenOf(two), now)).toBe(false);
    expect(changes(now)).toEqual({ deposit: null, lines: [], vat: true });
  });

  it("a paid draft keeps its charge: only the difference beside it counts, and its deposit stays", () => {
    const paid = [{ charge_id: "c1", allocated: "75000" }];
    expect(sameSeen(seenOf(two), seenAfter(two, paid, []))).toBe(true);
    const beside = [
      { total: "0", deposit: "0", lines: [...sent([[0, 45000]])[0].lines, { ...sent([[0, -40000]])[0].lines[0], kind: "credit" }] },
    ];
    expect(changes(seenAfter(two, paid, beside))).toEqual({
      deposit: null,
      lines: [{ name: "Bike A", at: null, was: 40000, now: 45000 }],
      vat: false,
    });
  });

  it("a void line is not shown, and a free one is no change", () => {
    const more = order([...two.lines, line("a", 99900, { charge_id: "old", void: true }), line("b", 0, { product_id: "helmet" })]);
    expect(sameSeen(seenOf(two), seenOf(more))).toBe(true);
  });
});
