/**
 * Issue 220 (Mark, 14 Dec 2026, option B): the unused part credited for the
 * old bike is split by each day's real price, season included (list +
 * season), not by its list price alone. A season on only some days of the
 * period is no longer spread evenly over it: the days left carry their own
 * season, as Prorated (issue 206) already takes it. Everything else of #206
 * stays (the difference taken whole, one rounding half up, decision 1's
 * season on the days left, the discountTo cap).
 *
 * Mark's example: an old ฿300-a-day bike booked for 3 days (1 to 4 Mar
 * 2027, 10:00), swapped on day 2 (1 day left) or day 1 (2 days left) to a
 * ฿500 bike. Seasons are one-year-only rules on single days, priced by
 * quote() as a continuation from the pickup, as the platform prices them.
 */
import { describe, expect, it } from "vitest";
import { fillPriceList, type ResolvedList } from "./price-list";
import { quote } from "./quote";
import {
  earlyReturn,
  extensionPrice,
  swapAmounts,
  unusedPart,
  type OpenPeriod,
  type SwapSeasons,
} from "./rental-period";
import type { Pricing } from "./rental-price";
import type { SeasonRule } from "./season";

/** Baht as a string ("116.66") → satang, with no float on the way. */
function thb(amount: string): bigint {
  const negative = amount.startsWith("-");
  const [whole, fraction = ""] = amount.replace(/[-,]/g, "").split(".");
  const satang =
    BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0").slice(0, 2));
  return negative ? -satang : satang;
}

const BANGKOK = "Asia/Bangkok";
const bkk = (date: string, time = "10:00") =>
  new Date(`${date}T${time}:00+07:00`);

const perDay = (baht: string): Pricing => ({
  method: "per_period",
  amount: thb(baht),
  period: "day",
});
const OLD = perDay("300");
const NEW = perDay("500");

const START = bkk("2027-03-01");
const END = bkk("2027-03-04");
/** Day 2 at 15:00: days 1 and 2 used, day 3 left. */
const DAY_2 = bkk("2027-03-02", "15:00");
/** Day 1 at 15:00: day 1 used, days 2 and 3 left (the day-earlier twin). */
const DAY_1 = bkk("2027-03-01", "15:00");
const DATES = ["2027-03-01", "2027-03-02", "2027-03-03"];

/** A one-year season of `bp` on the given days, for one product. */
function season(productId: string, bp: number, days: string[]): SeasonRule[] {
  return days.map((day, i) => ({
    id: `${productId}-${bp}-${i}`,
    startsOn: day,
    endsOn: day,
    repeatsYearly: false,
    adjustBp: bp,
    products: [productId],
  }));
}

/** `productId` priced by quote() from `from` to `end`, a continuation from START. */
function priced(
  productId: string,
  pricing: Pricing,
  rules: readonly SeasonRule[],
  from: Date,
  end: Date = END,
  rentalStart: Date = START,
) {
  const result = quote({
    taxInclusive: true,
    couponsEnabled: false,
    deposit: { shop: { mode: "none" } },
    seasonRules: rules,
    lines: [
      {
        id: "0",
        productId,
        pricing,
        quantity: 1,
        span: { start: from, end, timeZone: BANGKOK },
        rentalStart:
          from.getTime() > rentalStart.getTime() ? rentalStart : null,
        taxRateBp: 700,
        vehicle: true,
      },
    ],
  });
  if (!result.ok) throw new Error("expected a priced line");
  return result.lines[0];
}
const seasonOf = (line: { listPrice: bigint; seasonPrice: bigint }) =>
  line.seasonPrice - line.listPrice;

type Case = {
  oldRules?: SeasonRule[];
  newRules?: SeasonRule[];
  /** Basis points off the old period (a staff discount after seasons). */
  offBp?: number;
  at?: Date;
};

/**
 * Mark's swap, end to end as swapFor() builds it: the old period charged
 * at its price after seasons less the discount, both bikes' seasons priced
 * by quote(), and the new line brought to the option's figure by a
 * discount, never above its own price (discountTo's cap).
 */
function swap({ oldRules = [], newRules = [], offBp = 0, at = DAY_2 }: Case) {
  const rules = [...oldRules, ...newRules];
  const whole = priced("old", OLD, rules, START);
  const before = whole.seasonPrice;
  const charged = before - (before * BigInt(offBp) + 5000n) / 10000n;
  const period: OpenPeriod = {
    rentalStart: START,
    start: START,
    end: END,
    at,
    timeZone: BANGKOK,
    pricing: OLD,
    priceBeforeDiscount: before,
    charged,
  };
  const newPlain = priced("new", NEW, rules, at);
  const seasons: SwapSeasons = {
    old: seasonOf(priced("old", OLD, rules, at)),
    new: seasonOf(newPlain),
    oldPeriod: seasonOf(whole),
  };
  const amounts = swapAmounts(period, NEW, seasons);
  const target = amounts.unusedCharged + amounts.proratedDifference.amount;
  const floored = target < 0n ? 0n : target;
  const line = floored > newPlain.seasonPrice ? newPlain.seasonPrice : floored;
  // Extend onto day 4 on the new bike: the Prorated line's charged ÷
  // (list + season), its day 4 out of season.
  const extend = extensionPrice({
    pricing: NEW,
    rentalStart: START,
    currentEnd: END,
    newEnd: bkk("2027-03-05"),
    timeZone: BANGKOK,
    lastPeriod: { priceBeforeDiscount: newPlain.seasonPrice, charged: line },
  }).keepDiscount;
  return {
    period,
    seasons,
    amounts,
    unused: amounts.unusedCharged,
    line,
    extra: line - amounts.unusedCharged,
    extend,
    early: earlyReturn(period, "credit", {
      period: seasons.oldPeriod,
      left: seasons.old,
    }).unusedCharged,
  };
}

const up = (days: string[]) => season("old", 2000, days);
const down = (days: string[]) => season("old", -2000, days);
const NEW_UP = season("new", 2000, DATES);

describe("issue 220: Mark's examples (old ฿300 × 3 days, Prorated on day 2 to ฿500)", () => {
  it("old +20% on day 3 only (charged ฿960): unused ฿360 (not ฿320), the line ฿500 (not ฿460), extra ฿140, Extend day 4 ฿500 (not ฿460)", () => {
    const s = swap({ oldRules: up([DATES[2]]) });
    expect(s.period.charged).toBe(thb("960"));
    expect(s).toMatchObject({
      unused: thb("360"),
      line: thb("500"),
      extra: thb("140"),
      extend: thb("500"),
    });
  });

  it("old −20% on day 3 only (charged ฿840): unused ฿240 (not ฿280), the line ฿500 with no cap needed (not ฿540 capped), extra ฿260 (not ฿220)", () => {
    const s = swap({ oldRules: down([DATES[2]]) });
    expect(s.period.charged).toBe(thb("840"));
    expect(s.unused + s.amounts.proratedDifference.amount).toBe(thb("500"));
    expect(s).toMatchObject({
      unused: thb("240"),
      line: thb("500"),
      extra: thb("260"),
    });
  });

  it("early return after day 2: ฿360 (not ฿320) for +20% on day 3, ฿240 (not ฿280) for −20%", () => {
    expect(swap({ oldRules: up([DATES[2]]) }).early).toBe(thb("360"));
    expect(swap({ oldRules: down([DATES[2]]) }).early).toBe(thb("240"));
  });

  it("a pin: no season ฿300, and +20% on all 3 days ฿360, either way", () => {
    expect(swap({}).unused).toBe(thb("300"));
    expect(swap({}).early).toBe(thb("300"));
    const all = swap({ oldRules: up(DATES) });
    expect(all.period.charged).toBe(thb("1080"));
    expect(all.unused).toBe(thb("360"));
    expect(all.early).toBe(thb("360"));
  });

  it("10% off, old +20% on day 3: the line and Extend day 4 ฿464 (not ฿428); the no-season twin ฿470 (a pin)", () => {
    const s = swap({ oldRules: up([DATES[2]]), offBp: 1000 });
    expect(s.period.charged).toBe(thb("864"));
    expect(s).toMatchObject({
      unused: thb("324"),
      line: thb("464"),
      extend: thb("464"),
    });
    const plain = swap({ offBp: 1000 });
    expect(plain).toMatchObject({
      unused: thb("270"),
      line: thb("470"),
      extend: thb("470"),
    });
  });
});

describe("issue 220: the grid, Prorated on day 2 (day 3 left)", () => {
  // [what, old rules, unused, line, extra] with the new bike plain; the
  // same with the new bike at +20% on every day (line +฿100, extra +฿100).
  const rows: Array<[string, () => SeasonRule[], string, string, string]> = [
    [
      "+20% day 1 (was ฿320, line ฿500 capped, extra ฿180)",
      () => up([DATES[0]]),
      "300",
      "500",
      "200",
    ],
    [
      "+20% day 2 (was ฿320, line ฿500 capped, extra ฿180)",
      () => up([DATES[1]]),
      "300",
      "500",
      "200",
    ],
    [
      "+20% day 3 (was ฿320, line ฿460)",
      () => up([DATES[2]]),
      "360",
      "500",
      "140",
    ],
    ["+20% all days (a pin)", () => up(DATES), "360", "500", "140"],
    [
      "−20% day 1 (was ฿280, line ฿480)",
      () => down([DATES[0]]),
      "300",
      "500",
      "200",
    ],
    [
      "−20% day 2 (was ฿280, line ฿480)",
      () => down([DATES[1]]),
      "300",
      "500",
      "200",
    ],
    [
      "−20% day 3 (was ฿280, line ฿500 capped, extra ฿220)",
      () => down([DATES[2]]),
      "240",
      "500",
      "260",
    ],
    ["−20% all days (a pin)", () => down(DATES), "240", "500", "260"],
    ["no season (a pin)", () => [], "300", "500", "200"],
  ];
  for (const [what, rules, unused, line, extra] of rows) {
    it(`old ${what}: unused ฿${unused}, the line ฿${line}, extra ฿${extra}; with the new bike at +20%, ฿${unused}, ฿${Number(line) + 100}, ฿${Number(extra) + 100}`, () => {
      expect(swap({ oldRules: rules() })).toMatchObject({
        unused: thb(unused),
        line: thb(line),
        extra: thb(extra),
        early: thb(unused),
      });
      expect(swap({ oldRules: rules(), newRules: NEW_UP })).toMatchObject({
        unused: thb(unused),
        line: thb(String(Number(line) + 100)),
        extra: thb(String(Number(extra) + 100)),
      });
    });
  }

  it("with no discount, B puts every Prorated line at the new bike's own price for the days left", () => {
    for (const [, rules] of rows) {
      for (const newRules of [[], NEW_UP]) {
        const s = swap({ oldRules: rules(), newRules });
        expect(s.unused + s.amounts.proratedDifference.amount).toBe(
          priced("new", NEW, [...rules(), ...newRules], DAY_2).seasonPrice,
        );
      }
    }
  });
});

describe("issue 220: the day-earlier twins, Prorated on day 1 (days 2 and 3 left)", () => {
  it("+20% on day 3: unused ฿660 (not ฿640), the line ฿1,000 (not ฿980), Extend ฿500 (not ฿490), early return ฿660 (not ฿640)", () => {
    expect(swap({ oldRules: up([DATES[2]]), at: DAY_1 })).toMatchObject({
      unused: thb("660"),
      line: thb("1000"),
      extra: thb("340"),
      extend: thb("500"),
      early: thb("660"),
    });
  });

  it("−20% on day 3: unused ฿540 (not ฿560), the line ฿1,000 (not ฿1,020 capped), extra ฿460 (not ฿440), early return ฿540", () => {
    expect(swap({ oldRules: down([DATES[2]]), at: DAY_1 })).toMatchObject({
      unused: thb("540"),
      line: thb("1000"),
      extra: thb("460"),
      early: thb("540"),
    });
  });

  it("10% off, +20% on day 3: the line ฿934 (not ฿916), Extend ฿467 (not ฿458); the no-season twin ฿940, ฿470 (a pin)", () => {
    expect(
      swap({ oldRules: up([DATES[2]]), offBp: 1000, at: DAY_1 }),
    ).toMatchObject({
      unused: thb("594"),
      line: thb("934"),
      extend: thb("467"),
    });
    expect(swap({ offBp: 1000, at: DAY_1 })).toMatchObject({
      unused: thb("540"),
      line: thb("940"),
      extend: thb("470"),
    });
  });
});

describe("issue 220: Remainder, 100% off, and what does not change", () => {
  it("Remainder's extra is its figure less the new unused part: full price ฿500 − ฿360 = ฿140 (not ฿180); kept at 10% off ฿450 − ฿324 = ฿126 (not ฿162)", () => {
    const full = swap({ oldRules: up([DATES[2]]) }).amounts.remainder;
    expect(full.fullPrice).toEqual({
      newCharged: thb("500"),
      extra: thb("140"),
    });
    const kept = swap({ oldRules: up([DATES[2]]), offBp: 1000 }).amounts
      .remainder;
    expect(kept.keepDiscount).toEqual({
      newCharged: thb("450"),
      extra: thb("126"),
    });
  });

  it("a pin: 100% off credits nothing, and Prorated is the difference alone (฿140)", () => {
    const s = swap({ oldRules: up([DATES[2]]), offBp: 10000 });
    expect(s.period.charged).toBe(0n);
    expect(s).toMatchObject({ unused: 0n, early: 0n, line: thb("140") });
  });

  it("a pin: the Prorated difference itself is unchanged (฿200 − the old bike's ฿60 on day 3)", () => {
    expect(
      swap({ oldRules: up([DATES[2]]) }).amounts.proratedDifference.amount,
    ).toBe(thb("140"));
  });

  it("a pin: no season (all zero) is today's list-only split, the early-return fallback", () => {
    const period = swap({ oldRules: up([DATES[2]]) }).period;
    expect(unusedPart(period, { period: 0n, left: 0n }).unusedCharged).toBe(
      thb("320"),
    );
    expect(
      earlyReturn(period, "credit", { period: 0n, left: 0n }).unusedCharged,
    ).toBe(thb("320"));
  });

  it("clamps the unused part to [0, charged] (a guard: real seasons never reach it)", () => {
    const period = swap({}).period;
    expect(
      unusedPart(period, { period: 0n, left: thb("5000") }).unusedCharged,
    ).toBe(thb("900"));
    expect(
      unusedPart(period, { period: 0n, left: thb("-400") }).unusedCharged,
    ).toBe(0n);
  });
});

describe("issue 220: a month at a monthly rate", () => {
  // The owner's bike A: ฿3,000 a month, ฿1,500 for two weeks. January
  // (31 days), swapped on 15 Jan (17 days left, ฿1,500 of list), +20% on
  // 25 to 31 Jan (7 days, all left): the period's season 3,000 × 20% × 7 ÷
  // 31 = ฿135.48, the days left 1,500 × 20% × 7 ÷ 17 = ฿123.53. Charged
  // ฿3,135.48: unused 3,135.48 × 1,623.53 ÷ 3,135.48 = ฿1,623.53 (not
  // 3,135.48 × 1,500 ÷ 3,000 = ฿1,567.74).
  const filled = fillPriceList(
    {
      daily: thb("300"),
      weekly: thb("900"),
      twoWeeks: thb("1500"),
      monthly: thb("3000"),
    },
    new Map(),
    thb("10"),
  );
  const A: Pricing = {
    method: "tiered",
    list: {
      days: filled.days.map((d) => d.total),
      hourly: null,
    } as ResolvedList,
    longStayDay: thb("100"),
  };
  const jan = bkk("2027-01-01");
  const feb = bkk("2027-02-01");
  const at = bkk("2027-01-15");
  const range = (from: string, to: string): SeasonRule[] => [
    {
      id: `a-${from}`,
      startsOn: from,
      endsOn: to,
      repeatsYearly: false,
      adjustBp: 2000,
      products: ["a"],
    },
  ];
  const rules = range("2027-01-25", "2027-01-31");

  it("unused ฿1,623.53 (not ฿1,567.74); a later month (February) the same way", () => {
    const whole = priced("a", A, rules, jan, feb, jan);
    const left = priced("a", A, rules, at, feb, jan);
    expect([seasonOf(whole), seasonOf(left)]).toEqual([
      thb("135.48"),
      thb("123.53"),
    ]);
    const period: OpenPeriod = {
      rentalStart: jan,
      start: jan,
      end: feb,
      at,
      timeZone: BANGKOK,
      pricing: A,
      priceBeforeDiscount: whole.seasonPrice,
      charged: whole.seasonPrice,
    };
    expect(
      unusedPart(period, { period: seasonOf(whole), left: seasonOf(left) })
        .unusedCharged,
    ).toBe(thb("1623.53"));
  });

  it("month 2 (1 Feb to 1 Mar), +20% on 22 to 28 Feb, swapped on 15 Feb: the days left carry their season", () => {
    const mar = bkk("2027-03-01");
    const at2 = bkk("2027-02-15");
    const feb22 = range("2027-02-22", "2027-02-28");
    const whole = priced("a", A, feb22, feb, mar, jan);
    const left = priced("a", A, feb22, at2, mar, jan);
    // A: the month ฿3,000, the 14 days used 14 × ฿100, ฿1,600 left over 14
    // days: ฿3,000 × 20% × 7 ÷ 28 = ฿150 for the month, ฿1,600 × 20% × 7 ÷
    // 14 = ฿160 left; unused 3,150 × 1,760 ÷ 3,150 = ฿1,760 (not ฿1,680).
    expect([
      whole.listPrice,
      seasonOf(whole),
      left.listPrice,
      seasonOf(left),
    ]).toEqual([thb("3000"), thb("150"), thb("1600"), thb("160")]);
    const period: OpenPeriod = {
      rentalStart: jan,
      start: feb,
      end: mar,
      at: at2,
      timeZone: BANGKOK,
      pricing: A,
      priceBeforeDiscount: whole.seasonPrice,
      charged: whole.seasonPrice,
    };
    expect(
      unusedPart(period, { period: thb("150"), left: thb("160") })
        .unusedCharged,
    ).toBe(thb("1760"));
    // The clamp holds: never above what was charged.
    expect(
      unusedPart(period, { period: thb("150"), left: thb("160") })
        .unusedCharged <= period.charged,
    ).toBe(true);
  });
});
