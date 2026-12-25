import { describe, expect, it } from "vitest";
import { listProblems } from "./price-list";
import { quote, type QuoteLineInput } from "./quote";
import {
  bike300,
  bkk,
  BANGKOK,
  fixed,
  input,
  line,
  LOW_SEASON,
  perDay,
  thb,
} from "./quote-pinned.fixtures";
import {
  continuationPrice,
  unitPrice,
  type PricePeriod,
  type Pricing,
} from "./rental-price";

/**
 * Damage cover on a price list (online-booking.md, chapter 4, way a). The
 * pricing code does not change for it: a service may now use the lists that
 * vehicles have. This file holds two things: what such a list comes to for
 * BSR's two covers, and that the prices services have today stay to the
 * satang.
 */

const DAY = 24 * 60 * 60 * 1000;
const start = bkk("2027-11-01");
const span = (days: number) => ({
  start,
  end: new Date(start.getTime() + days * DAY),
  timeZone: BANGKOK,
});

/** A list in steps: [first day, total from that day on]. */
const stepped = (
  steps: readonly (readonly [number, string])[],
  longStay: string,
): Pricing => ({
  method: "tiered",
  list: {
    days: Array.from({ length: 30 }, (_, i) =>
      thb(steps.filter(([from]) => from <= i + 1).at(-1)![1]),
    ),
    hourly: null,
  },
  longStayDay: thb(longStay),
});

/** Older and smaller bikes: 50 a day, 100 a week, 200 a month. */
const smaller = stepped(
  [[1, "50"], [2, "100"], [8, "150"], [9, "200"]],
  "20",
);
/** Newer and bigger bikes: 75, 150, 300. */
const bigger = stepped(
  [[1, "75"], [2, "150"], [8, "225"], [9, "300"]],
  "30",
);

const lengths = [1, 3, 5, 10, 30, 45] as const;
const totals = (pricing: Pricing) =>
  lengths.map((days) => unitPrice(pricing, span(days)).amount);

describe("BSR's two covers on a price list", () => {
  it("older and smaller bikes: 1, 3, 5, 10, 30 and 45 days", () => {
    expect(totals(smaller)).toEqual(
      ["50", "100", "100", "200", "200", "400"].map((v) => thb(v)),
    );
  });

  it("newer and bigger bikes: 1, 3, 5, 10, 30 and 45 days", () => {
    expect(totals(bigger)).toEqual(
      ["75", "150", "150", "300", "300", "600"].map((v) => thb(v)),
    );
  });

  it("both can be saved: no day is lower than the day before", () => {
    for (const pricing of [smaller, bigger])
      expect(
        pricing.method === "tiered" && listProblems(pricing.list.days),
      ).toEqual([]);
  });

  it("extending takes only the difference: 5 to 7 days nothing, 7 to 10 days 100", () => {
    const more = (from: number, to: number) =>
      continuationPrice(
        smaller,
        { ...span(to), start: span(from).end },
        start,
      ).amount;
    expect(more(5, 7)).toBe(0n);
    expect(more(7, 10)).toBe(thb("100"));
  });

  it("beside a bike it is a line of its own and leaves the bike's as it is", () => {
    const bike = line("bike", bike300(), { days: 5 });
    const cover: QuoteLineInput = line("cover", smaller, {
      days: 5,
      vehicle: false,
      extraOf: { lineId: "bike", includedQuantity: 0 },
    });
    const alone = quote(input({ lines: [bike] }));
    const both = quote(input({ lines: [bike, cover] }));
    if (!alone.ok || !both.ok) throw new Error("expected priced quotes");
    expect(both.lines[0]).toEqual(alone.lines[0]);
    expect(both.lines[1].amount).toBe(thb("100"));
    expect(both.totals.total).toBe(alone.totals.total + thb("100"));
  });

  it("a season for all products changes the cover too; one that names the bike does not", () => {
    const july = bkk("2027-07-01");
    const summer = {
      span: {
        start: july,
        end: new Date(july.getTime() + 5 * DAY),
        timeZone: BANGKOK,
      },
    };
    const covers = (products: typeof LOW_SEASON.products) => {
      const answer = quote(
        input({
          lines: [
            line("bike", bike300(), summer),
            line("cover", smaller, { ...summer, vehicle: false }),
          ],
          seasonRules: [{ ...LOW_SEASON, products }],
        }),
      );
      if (!answer.ok) throw new Error("expected a priced quote");
      return answer.lines[1].amount;
    };
    expect(covers("all")).toBe(thb("80"));
    expect(covers(["bike"])).toBe(thb("100"));
  });
});

describe("the prices services have today", () => {
  const flat = (amount: string, period: PricePeriod): Pricing => ({
    ...(perDay(thb(amount)) as Extract<Pricing, { method: "per_period" }>),
    period,
  });

  it("stay to the satang", () => {
    const today: [string, Pricing, string[]][] = [
      ["50 a day", flat("50", "day"), ["50", "150", "250", "500", "1500", "2250"]],
      ["100 a week", flat("100", "week"), ["100", "100", "100", "200", "500", "700"]],
      ["200 a month", flat("200", "month"), ["200", "200", "200", "200", "200", "400"]],
      ["33.33 a day", flat("33.33", "day"), ["33.33", "99.99", "166.65", "333.30", "999.90", "1499.85"]],
      ["delivery 200", fixed("200"), ["200", "200", "200", "200", "200", "200"]],
      ["free", { method: "free" }, ["0", "0", "0", "0", "0", "0"]],
    ];
    for (const [name, pricing, expected] of today)
      expect(totals(pricing), name).toEqual(expected.map((v) => thb(v)));
  });
});
