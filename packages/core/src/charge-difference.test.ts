import { describe, expect, it } from "vitest";
import {
  chargeDifference,
  type DifferenceCharge,
  type DifferenceLine,
} from "./charge-difference";

const n = (value: number) => BigInt(value);

/** A line at a rate, VAT included, with its VAT worked out by the caller. */
const line = (
  amount: number,
  vat: number,
  rateBp: number | null,
  taxInclusive = true,
): DifferenceLine => ({
  amount: n(amount),
  taxAmount: n(vat),
  taxRateBp: rateBp,
  taxInclusive,
});

/** A charge whose groups are its lines' sums (as quote() leaves them). */
function charge(lines: DifferenceLine[]): DifferenceCharge {
  const groups = new Map<number, { gross: bigint; vat: bigint }>();
  let total = n(0);
  let taxTotal = n(0);
  for (const l of lines) {
    const gross = l.taxInclusive ? l.amount : l.amount + l.taxAmount;
    total += gross;
    taxTotal += l.taxAmount;
    if (l.taxRateBp === null) continue;
    const g = groups.get(l.taxRateBp) ?? { gross: n(0), vat: n(0) };
    g.gross += gross;
    g.vat += l.taxAmount;
    groups.set(l.taxRateBp, g);
  }
  return {
    total,
    taxTotal,
    groups: [...groups].map(([rateBp, g]) => ({
      rateBp,
      gross: g.gross,
      net: g.gross - g.vat,
      vat: g.vat,
    })),
    lines,
  };
}

/** What a difference comes to, worked from its lines: each must add up. */
function linesOf(
  picks: ReturnType<typeof chargeDifference>[number]["lines"],
  old: DifferenceCharge[],
  next: DifferenceCharge,
) {
  return picks.map((p) => {
    if (p.from === "next") return next.lines[p.index];
    const l = old[p.charge].lines[p.index];
    return { ...l, amount: -l.amount, taxAmount: -l.taxAmount };
  });
}

function addsUp(
  old: DifferenceCharge[],
  next: DifferenceCharge,
  diffs: ReturnType<typeof chargeDifference>,
) {
  for (const d of diffs) {
    const lines = linesOf(d.lines, old, next);
    const gross = lines.reduce(
      (s, l) => s + (l.taxInclusive ? l.amount : l.amount + l.taxAmount),
      n(0),
    );
    const vat = lines.reduce((s, l) => s + l.taxAmount, n(0));
    expect(gross).toBe(d.total);
    expect(vat).toBe(d.taxTotal);
    expect(d.groups.reduce((s, g) => s + g.gross, n(0)) + d.nonTaxable).toBe(
      d.total,
    );
    expect(d.groups.reduce((s, g) => s + g.vat, n(0))).toBe(d.taxTotal);
    // All one way (§14): every part has the total's sign.
    const sign = d.total > 0 ? 1 : -1;
    expect(d.total).not.toBe(n(0));
    for (const g of d.groups) {
      expect(g.gross * BigInt(sign) >= 0).toBe(true);
      expect(g.vat * BigInt(sign) >= 0).toBe(true);
      expect(g.net * BigInt(sign) >= 0).toBe(true);
      expect(g.gross).toBe(g.net + g.vat);
    }
    expect(d.nonTaxable * BigInt(sign) >= 0).toBe(true);
  }
  const moved = diffs.reduce((s, d) => s + d.total, n(0));
  expect(moved).toBe(next.total - old.reduce((s, c) => s + c.total, n(0)));
}

describe("chargeDifference: a paid charge kept, the change charged beside it (plan §6.3, S5)", () => {
  it("a longer rental at 7% included: one charge for the extra days, VAT the quotes' difference", () => {
    // ฿1,000 (VAT ฿65.42) paid; now ฿1,500 (VAT ฿98.13).
    const old = [charge([line(100000, 6542, 700)])];
    const next = charge([line(150000, 9813, 700)]);
    const diffs = chargeDifference(old, next);
    expect(diffs).toHaveLength(1);
    expect(diffs[0]).toMatchObject({
      total: n(50000),
      taxTotal: n(3271),
      nonTaxable: n(0),
      groups: [{ rateBp: 700, gross: n(50000), net: n(46729), vat: n(3271) }],
    });
    expect(diffs[0].lines).toEqual([
      { from: "next", index: 0 },
      { from: "old", charge: 0, index: 0 },
    ]);
    addsUp(old, next, diffs);
  });

  it("a shorter rental: a credit, below 0 in every part", () => {
    const old = [charge([line(150000, 9813, 700), line(20000, 0, null)])];
    const next = charge([line(100000, 6542, 700), line(10000, 0, null)]);
    const diffs = chargeDifference(old, next);
    expect(diffs).toHaveLength(1);
    expect(diffs[0]).toMatchObject({
      total: n(-60000),
      taxTotal: n(-3271),
      nonTaxable: n(-10000),
      groups: [
        { rateBp: 700, gross: n(-50000), net: n(-46729), vat: n(-3271) },
      ],
    });
    addsUp(old, next, diffs);
  });

  it("VAT added on top (a USD shop): the gross is amount plus VAT", () => {
    const old = [charge([line(10000, 800, 800, false)])];
    const next = charge([line(12500, 1000, 800, false)]);
    const diffs = chargeDifference(old, next);
    expect(diffs).toHaveLength(1);
    expect(diffs[0]).toMatchObject({ total: n(2700), taxTotal: n(200) });
    addsUp(old, next, diffs);
  });

  it("nothing changed: no charge", () => {
    const old = [charge([line(100000, 6542, 700)])];
    expect(chargeDifference(old, charge([line(100000, 6542, 700)]))).toEqual(
      [],
    );
  });

  it("a rental cancelled from a group: the credit takes back its line and keeps the others' at 0", () => {
    const old = [charge([line(50000, 3271, 700), line(50000, 3271, 700)])];
    const next = charge([line(50000, 3271, 700)]);
    const diffs = chargeDifference(old, next);
    expect(diffs).toHaveLength(1);
    expect(diffs[0].total).toBe(n(-50000));
    addsUp(old, next, diffs);
  });

  it("one rate up and another down: two charges, the one that went up first", () => {
    // A 7% scooter day swapped for a 0%-VAT (not taxable) service.
    const old = [charge([line(100000, 6542, 700), line(5000, 0, null)])];
    const next = charge([line(80000, 5234, 700), line(30000, 0, null)]);
    const diffs = chargeDifference(old, next);
    expect(diffs.map((d) => d.total)).toEqual([n(25000), n(-20000)]);
    expect(diffs[0].nonTaxable).toBe(n(25000));
    expect(diffs[1].groups).toEqual([
      { rateBp: 700, gross: n(-20000), net: n(-18692), vat: n(-1308) },
    ]);
    addsUp(old, next, diffs);
  });

  it("several kept charges are taken together (a booking and an addition, both paid)", () => {
    const old = [
      charge([line(100000, 6542, 700)]),
      charge([line(20000, 1308, 700)]),
    ];
    const next = charge([line(110000, 7196, 700)]);
    const diffs = chargeDifference(old, next);
    expect(diffs).toHaveLength(1);
    expect(diffs[0].total).toBe(n(-10000));
    expect(diffs[0].lines).toHaveLength(3);
    addsUp(old, next, diffs);
  });

  it("refuses a charge that does not add up (it could not have come from quote())", () => {
    const bad = { ...charge([line(100000, 6542, 700)]), taxTotal: n(1) };
    expect(() => chargeDifference([bad], charge([line(1, 0, null)]))).toThrow(
      RangeError,
    );
  });

  it("generated: in THB, USD and VND, both tax styles, every difference adds up and is all one way", () => {
    let seed = 7;
    const rand = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % max;
    };
    const rates = [null, 0, 700, 1000];
    for (let round = 0; round < 500; round++) {
      const inclusive = round % 2 === 0;
      const scale = [1, 100, 1000][round % 3];
      const make = () =>
        charge(
          Array.from({ length: 1 + rand(4) }, () => {
            const rate = rates[rand(rates.length)];
            const amount = (1 + rand(5000)) * scale;
            const vat =
              rate === null || rate === 0
                ? 0
                : inclusive
                  ? Math.round((amount * rate) / (10000 + rate))
                  : Math.round((amount * rate) / 10000);
            return line(amount, vat, rate, inclusive);
          }),
        );
      const old = Array.from({ length: 1 + rand(2) }, make);
      const next = make();
      addsUp(old, next, chargeDifference(old, next));
    }
  });
});

/**
 * Issue 128: a kept charge may be below 0 (a credit difference with money
 * on it). Its parts have its sign (store_charges(), §14 stage 5), so the
 * checks compare in the charge's own sign: what is not taxable (the total
 * less the taxed groups) is of the total's sign, and so is every group.
 */
describe("chargeDifference: a kept charge below 0 (issue 128)", () => {
  /** A difference as it is stored, read back as a kept charge. */
  const kept = (
    d: ReturnType<typeof chargeDifference>[number],
    old: DifferenceCharge[],
    next: DifferenceCharge,
  ): DifferenceCharge => ({
    total: d.total,
    taxTotal: d.taxTotal,
    groups: d.groups,
    lines: linesOf(d.lines, old, next),
  });

  it("the issue's reproduction: ฿540 paid, a −฿40 difference kept, re-priced to ฿700: a ฿200 difference", () => {
    const paid: DifferenceCharge = {
      total: n(54000),
      taxTotal: n(0),
      groups: [],
      lines: [line(54000, 0, null)],
    };
    const credit: DifferenceCharge = {
      total: n(-4000),
      taxTotal: n(0),
      groups: [],
      lines: [line(-4000, 0, null)],
    };
    const next: DifferenceCharge = {
      total: n(70000),
      taxTotal: n(0),
      groups: [],
      lines: [line(70000, 0, null)],
    };
    const diffs = chargeDifference([paid, credit], next);
    expect(diffs).toHaveLength(1);
    expect(diffs[0].total).toBe(n(20000));
    expect(diffs[0].nonTaxable).toBe(n(20000));
    expect(diffs[0].groups).toEqual([]);
    addsUp([paid, credit], next, diffs);
  });

  it("a stored credit with VAT and a part not taxable, kept and re-priced up, then down again", () => {
    const booking = charge([line(53500, 3500, 700), line(10000, 0, null)]);
    const smaller = charge([line(42800, 2800, 700), line(5000, 0, null)]);
    const [credit] = chargeDifference([booking], smaller);
    expect(credit.total).toBe(n(-15700));
    expect(credit.nonTaxable).toBe(n(-5000));
    const stored = kept(credit, [booking], smaller);

    const bigger = charge([line(64200, 4200, 700), line(12000, 0, null)]);
    const up = chargeDifference([booking, stored], bigger);
    expect(up.map((d) => d.total)).toEqual([n(12700)]);
    addsUp([booking, stored], bigger, up);

    const down = chargeDifference([booking, stored], charge([line(21400, 1400, 700)]));
    expect(down.map((d) => d.total)).toEqual([n(-26100)]);
    addsUp([booking, stored], charge([line(21400, 1400, 700)]), down);
  });

  it("generated: re-priced again and again, every difference kept, each adds up and is all one way", () => {
    let seed = 128;
    const rand = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % max;
    };
    const quoteOf = (vatTimes100: number, untaxed: number) =>
      charge([
        line(vatTimes100 * 107, vatTimes100 * 7, 700),
        ...(untaxed > 0 ? [line(untaxed, 0, null)] : []),
      ]);
    for (let run = 0; run < 50; run++) {
      const chain: DifferenceCharge[] = [quoteOf(1 + rand(900), rand(5000))];
      for (let step = 0; step < 6; step++) {
        const next = quoteOf(1 + rand(900), rand(5000));
        const diffs = chargeDifference(chain, next);
        addsUp(chain, next, diffs);
        const old = [...chain];
        for (const d of diffs) chain.push(kept(d, old, next));
        expect(chain.reduce((s, c) => s + c.total, n(0))).toBe(next.total);
      }
    }
  });

  describe("still refuses a broken charge", () => {
    const fine = charge([line(1000, 0, null)]);

    it("rate groups above a positive total", () => {
      const bad = { ...charge([line(5350, 350, 700)]), total: n(4000) };
      bad.lines = [line(5350, 350, 700), line(-1350, 0, null)];
      expect(() => chargeDifference([bad], fine)).toThrow(
        /come to more than the total/,
      );
      expect(() => chargeDifference([fine], bad)).toThrow(
        /come to more than the total/,
      );
    });

    it("rate groups beyond a negative total (more credit taxed than the whole credit)", () => {
      const bad = charge([line(-5350, -350, 700), line(1350, 0, null)]);
      expect(bad.total).toBe(n(-4000));
      expect(() => chargeDifference([bad], fine)).toThrow(
        /come to more than the total/,
      );
    });

    it("a rate group against a negative total", () => {
      const bad = charge([line(1070, 70, 700), line(-5070, 0, null)]);
      expect(bad.total).toBe(n(-4000));
      expect(() => chargeDifference([bad], fine)).toThrow(
        /against the total/,
      );
    });

    it("a rate group against a positive total", () => {
      const bad = charge([line(-1070, -70, 700), line(5070, 0, null)]);
      expect(bad.total).toBe(n(4000));
      expect(() => chargeDifference([bad], fine)).toThrow(
        /against the total/,
      );
    });

    it("a group whose VAT pulls against its gross", () => {
      const bad = charge([line(-1000, 100, 700)]);
      expect(bad.groups[0].vat).toBe(n(100));
      expect(() => chargeDifference([bad], fine)).toThrow(
        /against the total/,
      );
    });
  });
});
