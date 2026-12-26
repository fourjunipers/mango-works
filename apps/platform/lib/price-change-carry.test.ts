import { describe, expect, it } from "vitest";
import { chargeDifference, type DifferenceCharge } from "@mango/core/charge-difference";
import { changesToCarry, markOwn, ownRatios, chargedBeforeTyped, isTakenBack, markCarried, type ChangedLine } from "./price-change-carry";

// The change in force, as the app reads it (review of PR 110 at c1d3396, S1;
// Mark, 4 Dec 2026): a rental's most recently written period line on a live
// charge, leaving out a line a later credit took back whole. If that line
// has no change, there is none.
const line = (over: Partial<ChangedLine>): ChangedLine => ({
  rental_id: "r1",
  charge_id: "c1",
  kind: "period",
  period_start: "2026-12-01T00:00:00Z",
  period_end: "2026-12-05T00:00:00Z",
  amount: 60_000,
  price_change_num: null,
  price_change_den: null,
  created_at: "2026-12-01T10:00:00Z",
  id: "a",
  live: true,
  ...over,
  // Each charge written by its own call, in the order of their ids (c1, c2,
  // ...) unless a test says.
  charge_batch: over.charge_batch ?? Number((over.charge_id ?? "c1").slice(1)),
});
const changed = (over: Partial<ChangedLine>) => line({ price_change_num: 1, price_change_den: 2, ...over });
const carryOf = (lines: ChangedLine[], charges = ["c1", "c2"]) => changesToCarry(lines, charges, (r) => `line-${r}`);

describe("changesToCarry", () => {
  it("carries the change on the rental's latest line", () => {
    expect(carryOf([changed({})]).get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(2) });
  });

  it("a later line with no change (not taken back) means no change in force, even beside an older changed line", () => {
    const lines = [
      changed({ charge_id: "c1", id: "a", created_at: "2026-12-01T10:00:00Z" }),
      line({ charge_id: "c2", id: "b", created_at: "2026-12-02T10:00:00Z", amount: 90_000 }),
    ];
    expect(carryOf(lines).size).toBe(0);
  });

  it("of two changes, the later one is in force", () => {
    const lines = [
      changed({ charge_id: "c1", id: "a", created_at: "2026-12-01T10:00:00Z" }),
      changed({ charge_id: "c2", id: "b", created_at: "2026-12-02T10:00:00Z", price_change_num: 1, price_change_den: 4 }),
    ];
    expect(carryOf(lines).get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(4) });
  });

  // One order page, 14.4: "This month" is that month's price alone.
  it("a price typed for one month alone is never carried: the one before it is in force", () => {
    const month = { period_start: "2026-12-05T00:00:00Z", period_end: "2027-01-05T00:00:00Z" };
    expect(carryOf([changed({ price_change_once: true })]).size).toBe(0);
    const lines = [changed({}), changed({ ...month, charge_id: "c2", id: "b", price_change_den: 9, price_change_once: true })];
    expect(carryOf(lines).get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(2) });
  });

  it("one month back at the list doesn't end the price typed from now on", () => {
    const month = { period_start: "2026-12-05T00:00:00Z", period_end: "2027-01-05T00:00:00Z" };
    const lines = [changed({}), line({ ...month, charge_id: "c2", id: "b", price_change_once: true })];
    expect(carryOf(lines).get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(2) });
  });

  it("the rental's last period says the price in force, not an earlier one that was written again since", () => {
    const lines = [
      changed({ charge_id: "c1", period_start: "2026-12-05T00:00:00Z", period_end: "2027-01-05T00:00:00Z" }),
      line({ charge_id: "c2", id: "b", created_at: "2026-12-09T10:00:00Z" }),
    ];
    expect(carryOf(lines).get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(2) });
  });

  it("a later line taken back whole by a live credit is left out: the change before it is in force again", () => {
    const lines = [
      changed({ charge_id: "c1", id: "a", created_at: "2026-12-01T10:00:00Z" }),
      line({ charge_id: "c2", id: "b", created_at: "2026-12-02T10:00:00Z", amount: 90_000 }),
      line({ charge_id: "c3", id: "c", kind: "credit", created_at: "2026-12-03T10:00:00Z", amount: -90_000 }),
    ];
    expect(carryOf(lines).get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(2) });
  });

  // Review of PR 110 (last round): a credit line takes back part of an
  // earlier charge; it is not a price, so it never decides the change in
  // force, nor is it marked as carrying one.
  it("a credit line is not a price line: a later partial credit on the rental leaves the change in force", () => {
    const lines = [
      changed({ charge_id: "c1", id: "a", created_at: "2026-12-01T10:00:00Z" }),
      // Later than the changed line, on a charge being re-priced, and not
      // taking it back whole (a different amount).
      line({ charge_id: "c2", id: "b", kind: "credit", created_at: "2026-12-02T10:00:00Z", amount: -10_000 }),
    ];
    expect(carryOf(lines).get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(2) });
  });

  it("a credit line is not a price line: one with a ratio on it carries nothing", () => {
    const lines = [changed({ kind: "credit", amount: -60_000 })];
    expect(carryOf(lines).size).toBe(0);
  });

  it("markCarried leaves a credit line unmarked", () => {
    const credit: Record<string, unknown> = { kind: "credit", amount: "-10000", snapshot: { id: "l1" } };
    const period: Record<string, unknown> = { kind: "period", amount: "45000", snapshot: { id: "l1" } };
    markCarried([credit, period], new Map([["l1", BigInt(15_000)]]));
    expect(credit).not.toHaveProperty("price_change_carried");
    expect(credit).not.toHaveProperty("price_change_off");
    expect(period).toMatchObject({ price_change_carried: true, price_change_off: "15000" });
  });

  it("a line on a void charge is left out", () => {
    const lines = [
      changed({ charge_id: "c1", id: "a", created_at: "2026-12-01T10:00:00Z" }),
      line({ charge_id: "c2", id: "b", created_at: "2026-12-02T10:00:00Z", live: false }),
    ];
    expect(carryOf(lines).get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(2) });
  });
});

/**
 * Fable's review of PR 136: a line is taken back only by a credit line on a
 * charge written AFTER the line's own charge, by a later call (`charge_batch`,
 * order_charges.batch, since issue 139). When a price comes back to an earlier value (A→B→A),
 * the credits that took back the earlier line have the same period and
 * amount as the newest line, and without that rule every line counted as
 * taken back: nothing billed, nothing carried.
 */
describe("taken back only by a later charge's credit (Fable's review of PR 136)", () => {
  type Step = { seq: number; period: number; num: number; den: number; credits: number[] };
  /** One rental, one period: each charge's period line (with its own ratio) and credit lines. */
  function chain(steps: Step[], sameTime = false): ChangedLine[] {
    return steps.flatMap((s) => {
      const at = sameTime ? "2026-12-01T10:00:00Z" : `2026-12-0${s.seq}T10:00:00Z`;
      return [
        changed({
          charge_id: `c${s.seq}`,
          charge_batch: s.seq,
          id: `p${s.seq}`,
          created_at: at,
          amount: s.period,
          price_change_num: s.num,
          price_change_den: s.den,
        }),
        ...s.credits.map((amount, i) =>
          line({
            charge_id: `c${s.seq}`,
            charge_batch: s.seq,
            id: `k${s.seq}-${i}`,
            kind: "credit",
            created_at: at,
            amount,
          }),
        ),
      ];
    });
  }
  /** The period lines still billed (what billedLines() and lastPeriodOf() keep). */
  const billed = (lines: ChangedLine[]) => {
    const credits = lines.filter((l) => l.kind === "credit");
    return lines.filter((l) => l.kind === "period" && !isTakenBack(l, credits)).map((l) => l.id);
  };
  const carried = (lines: ChangedLine[]) =>
    changesToCarry(lines, ["c1", "c2", "c3", "c4"], (r) => `line-${r}`);

  // The end state of PR 136's DB test "issue 128 on the draft": ฿540, a
  // −฿40 difference (฿500), then back to ฿540 (its manual re-charge line is
  // no price line and is not read here).
  const negative: Step[] = [
    { seq: 1, period: 54_000, num: 1, den: 10, credits: [] },
    { seq: 2, period: 50_000, num: 1, den: 5, credits: [-54_000] },
    { seq: 3, period: 54_000, num: 1, den: 4, credits: [-54_000, -50_000] },
  ];
  const negativeAgain: Step = { seq: 4, period: 50_000, num: 1, den: 3, credits: [-54_000, -50_000, -54_000] };
  // A kept positive difference: ฿540, up to ฿700 (paid), back to ฿540.
  const positive: Step[] = [
    { seq: 1, period: 54_000, num: 1, den: 10, credits: [] },
    { seq: 2, period: 70_000, num: 1, den: 5, credits: [-54_000] },
    { seq: 3, period: 54_000, num: 1, den: 4, credits: [-54_000, -70_000] },
  ];
  const positiveAgain: Step = { seq: 4, period: 70_000, num: 1, den: 3, credits: [-54_000, -70_000, -54_000] };

  for (const [name, steps, again] of [
    ["a kept negative difference", negative, negativeAgain],
    ["a kept positive difference", positive, positiveAgain],
  ] as const) {
    it(`${name}, A→B→A: the newest period line is billed, and its change is the one carried`, () => {
      const lines = chain([...steps]);
      expect(billed(lines)).toEqual(["p3"]);
      const carry = carried(lines);
      expect(carry.size).toBe(1);
      expect(carry.get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(4) });
    });

    it(`${name}, A→B→A→B: the newest period line is billed, and its change is the one carried`, () => {
      const lines = chain([...steps, again]);
      expect(billed(lines)).toEqual(["p4"]);
      const carry = carried(lines);
      expect(carry.size).toBe(1);
      expect(carry.get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(3) });
    });

    it(`${name}, A→B→A written in one instant (created_at ties): the charge order decides, not the clock`, () => {
      const lines = chain([...steps], true);
      expect(billed(lines)).toEqual(["p3"]);
      expect(carried(lines).get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(4) });
    });
  }

  it("a credit on the line's own charge does not take it back, nor one on an earlier charge", () => {
    const own = line({ charge_id: "c3", charge_batch: 3, amount: 54_000 });
    const credit = (batch: number) => ({ ...own, charge_id: `c${batch}`, charge_batch: batch, amount: -54_000 });
    expect(isTakenBack(own, [credit(3)])).toBe(false);
    expect(isTakenBack(own, [credit(2)])).toBe(false);
    expect(isTakenBack(own, [credit(4)])).toBe(true);
  });

  it("issue 139: a credit on another charge of the same call (the same batch) does not take it back", () => {
    const own = line({ charge_id: "c3", charge_batch: 3, amount: 54_000 });
    // c4, a later charge of the same call as c3.
    const sameCall = line({ charge_id: "c4", charge_batch: 3, kind: "credit", amount: -54_000 });
    expect(isTakenBack(own, [sameCall])).toBe(false);
  });
});

// Issue 139: one call can write two differences (one rate up, another
// down: chargeDifference() answers the up charge first, then the down one).
// A line moved from one tax rate to another at the same amount is then the
// up charge's new line, and the down charge's credit taking back the old
// line has the same rental, period and minus the same amount. That credit
// must take back only the old line: the new line was written by the same
// call, so nothing of that call can take it back.
describe("issue 139: one call writing two differences", () => {
  const period = { start: "2026-12-01T00:00:00Z", end: "2026-12-03T00:00:00Z" };
  // A 10000 line with 7% in it (inclusive: 654.21 of VAT, 654 whole).
  const taxed: DifferenceCharge = {
    total: BigInt(10_000),
    taxTotal: BigInt(654),
    groups: [{ rateBp: 700, gross: BigInt(10_000), net: BigInt(9_346), vat: BigInt(654) }],
    lines: [{ amount: BigInt(10_000), taxAmount: BigInt(654), taxRateBp: 700, taxInclusive: true }],
  };
  // The same line, not taxable now (the product's tax changed).
  const untaxed: DifferenceCharge = {
    total: BigInt(10_000),
    taxTotal: BigInt(0),
    groups: [],
    lines: [{ amount: BigInt(10_000), taxAmount: BigInt(0), taxRateBp: null, taxInclusive: true }],
  };

  /**
   * The order's lines after the paid booking (charge c1) is re-priced from
   * `old` to `next` by one call, the differences written in the order
   * chargeDifference() answers them, as editCharges() and store_charges()
   * write them (c2, c3, ...: the call's charges, one batch).
   */
  function repriced(old: DifferenceCharge, next: DifferenceCharge): ChangedLine[] {
    const differences = chargeDifference([old], next);
    const lines: ChangedLine[] = [line({ charge_id: "c1", id: "old", amount: 10_000 })];
    differences.forEach((d, i) => {
      const charge = `c${i + 2}`;
      d.lines.forEach((pick, j) =>
        lines.push(
          pick.from === "next"
            ? changed({
                charge_id: charge,
                charge_batch: 2,
                id: `new-${i}-${j}`,
                amount: Number(next.lines[pick.index].amount),
              })
            : line({
                charge_id: charge,
                charge_batch: 2,
                id: `credit-${i}-${j}`,
                kind: "credit",
                amount: -Number(old.lines[pick.index].amount),
              }),
        ),
      );
    });
    return lines.map((l) => ({ ...l, period_start: period.start, period_end: period.end }));
  }

  for (const [name, from, to] of [
    ["7% to not taxable", taxed, untaxed],
    ["not taxable to 7%", untaxed, taxed],
  ] as const)
    it(`a line moved from ${name} at the same amount: two differences; the old line is taken back, the new one is not, and its change is carried`, () => {
      const lines = repriced(from, to);
      // Two differences, one up and one down: the case the issue is about.
      expect(new Set(lines.map((l) => l.charge_id))).toEqual(new Set(["c1", "c2", "c3"]));
      const credits = lines.filter((l) => l.kind === "credit");
      const old = lines.find((l) => l.id === "old")!;
      const fresh = lines.find((l) => l.id.startsWith("new-"))!;
      expect(isTakenBack(old, credits)).toBe(true);
      expect(isTakenBack(fresh, credits)).toBe(false);
      expect(changesToCarry(lines, ["c1", "c2", "c3"], (r) => `line-${r}`).get("line-r1")).toEqual({
        num: BigInt(1),
        den: BigInt(2),
      });
    });
});

// One-order-page plan, 14.9: a typed price never moves to another model, so
// a ratio read from its line ("keep the customer's discount") is taken from
// what the line was charged BEFORE the typed price came off.
describe("chargedBeforeTyped: what a line came to before its typed price", () => {
  const typed = {
    amount: 66_000,
    quantity: 1,
    list_price: 75_000,
    season_total: 0,
    price_change_num: 9_000,
    price_change_den: 75_000,
    snapshot: null as unknown,
  };
  const snapshot = (amount: number, off: number, over: Record<string, unknown> = {}) => ({
    amount: String(amount),
    quantity: 1,
    discounts: [
      { discount_id: "coupon", amount: "7500" },
      { discount_id: "price_change_0", amount: String(off) },
    ],
    ...over,
  });

  it("no typed price: the line's own amount", () => {
    expect(chargedBeforeTyped({ ...typed, price_change_num: null, price_change_den: null })).toBe(BigInt(66_000));
  });

  it("฿250 to ฿220 for 3 days: ฿750 (the fraction turned round)", () => {
    expect(chargedBeforeTyped(typed)).toBe(BigInt(75_000));
  });

  it("the line's own record goes first, to the satang; the coupon in it stays off", () => {
    expect(chargedBeforeTyped({ ...typed, amount: 60_000, snapshot: snapshot(60_000, 7_501) })).toBe(BigInt(67_501));
  });

  it("a kept typed price is found too (price_change_kept_<line>)", () => {
    const kept = { amount: "60000", quantity: 1, discounts: [{ discount_id: "price_change_kept_0", amount: "7500" }] };
    expect(chargedBeforeTyped({ ...typed, amount: 60_000, snapshot: kept })).toBe(BigInt(67_500));
  });

  it("one of two bikes booked on one line: its share", () => {
    expect(chargedBeforeTyped({ ...typed, snapshot: snapshot(132_000, 18_000, { quantity: 2 }) })).toBe(BigInt(75_000));
  });

  it("typed down to ฿0: from the record, else the list price with its season", () => {
    const free = { ...typed, amount: 0, price_change_num: 1, price_change_den: 1 };
    expect(chargedBeforeTyped({ ...free, snapshot: snapshot(0, 135_000, { quantity: 2 }) })).toBe(BigInt(67_500));
    expect(chargedBeforeTyped({ ...free, season_total: 5_000 })).toBe(BigInt(80_000));
  });
});

describe("a rental whose dates stay keeps each month's own price", () => {
  const at = (n: number) => new Date(Date.UTC(2026, n, 1));
  const month = (n: number, num: number | null) => ({
    period_start: at(n).toISOString(), period_end: at(n + 1).toISOString(), price_change_num: num, price_change_den: num === null ? null : 12, override_reason: "regular",
  });
  // March alone at a price of its own, April and later at another, February at the list.
  const own = new Map([["0", [month(1, null), month(2, 1), month(3, 3)]]]);
  const carry = new Map([["0", { num: BigInt(3), den: BigInt(12) }], ["1", { num: BigInt(1), den: BigInt(2) }]]);
  const quoted = (id: string, n: number) => ({ id, span: { start: at(n), end: at(n + 1) } });

  it("by the month a line bills; another rental's as it is in force", () => {
    expect(ownRatios([quoted("0", 1), quoted("1", 1)], own, carry)).toEqual(new Map([["1", { num: BigInt(1), den: BigInt(2) }]]));
    expect(ownRatios([quoted("0", 2)], own, carry).get("0")).toEqual({ num: BigInt(1), den: BigInt(12) });
  });

  it("the marks the database reads: none, its own, and the one in force carried", () => {
    const built = [1, 2, 3].map((n): Record<string, unknown> => ({
      kind: "period", period_start: at(n).toISOString(), period_end: at(n + 1).toISOString(), snapshot: { id: "0" },
      ...(n === 1 ? {} : { price_change_carried: true, price_change_off: "5" }),
    }));
    markOwn(built, own, carry);
    expect(built[0]).toMatchObject({ price_change_dropped: true });
    expect(built[1]).toMatchObject({ price_changed: true, price_change_num: "1", price_change_den: "12", override_reason: "regular" });
    expect(built[1]).not.toHaveProperty("price_change_carried");
    expect(built[2]).toMatchObject({ price_change_carried: true, price_change_off: "5" });
  });
});

describe("a price typed above the list (one-order-page plan, 14.5)", () => {
  it("reads as what the line came to before it: ฿900 was ฿750, by its record or by its fraction", () => {
    const line = {
      amount: 90_000,
      list_price: 75_000,
      season_total: 0,
      price_change_num: -15_000,
      price_change_den: 75_000,
    };
    expect(chargedBeforeTyped(line)).toBe(BigInt(75_000));
    expect(
      chargedBeforeTyped({
        ...line,
        snapshot: { amount: "90000", quantity: 1, discounts: [{ discount_id: "price_change_0", amount: "-15000" }] },
      }),
    ).toBe(BigInt(75_000));
  });
});
