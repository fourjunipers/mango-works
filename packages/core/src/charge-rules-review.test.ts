/**
 * Charge rules CR1: Fable's review of PR 140 (6 Dec 2026).
 *
 *  1. A late piece with money always has a season period (a booking priced
 *     by the hour, then counted in days).
 *  2. A late return on a night the clocks skip an hour: the boundary is the
 *     instant the clocks jump, and a snapped return counts exactly the days
 *     to it (America/New_York 14 Mar 2027, America/Santiago 5 Sep 2027).
 *  3. A capped hourly amount's periods are stored as days.
 *  4. Calendar days without a time zone are refused.
 */

import { describe, expect, it } from "vitest";

import type { ResolvedList } from "./price-list";
import { quote, type QuoteLineInput } from "./quote";
import { contextFor, input, line, thb } from "./quote-pinned.fixtures";
import { snapshotQuote } from "./quote-snapshot";
import { rentalDays, type ChargeRules } from "./rental-days";
import { lateReturnPrice, type Pricing } from "./rental-price";
import { chargedPeriodStarts, type SeasonRule } from "./season";
import { zonedDateTime } from "./zoned";

const BKK = "Asia/Bangkok";
const NEW_YORK = "America/New_York";
const SANTIAGO = "America/Santiago";
const ZERO = BigInt(0);

const at = (date: string, time: string, timeZone = BKK) =>
  zonedDateTime(date, time, timeZone);
const utc = (iso: string) => new Date(`${iso}Z`);

function dayList(daily: string, hourly: string | null): ResolvedList {
  return {
    days: Array.from({ length: 30 }, (_, i) => thb(daily) * BigInt(i + 1)),
    hourly: hourly === null ? null : thb(hourly),
  };
}
const bike: Pricing = { method: "tiered", list: dayList("300", null) };
const bikeHourly: Pricing = { method: "tiered", list: dayList("300", "50") };

const rules = (
  dayCounting: "periods_24h" | "calendar_days",
  graceMinutes = 0,
  lateHourly = false,
): ChargeRules => ({ dayCounting, graceMinutes, lateHourly });

/** A season over the week of Mon 4 Jan 2027. */
const week = (adjustBp: number): SeasonRule[] => [
  {
    id: "week",
    startsOn: "2027-01-04",
    endsOn: "2027-01-10",
    repeatsYearly: false,
    adjustBp,
    products: "all",
  },
];

function total(lines: QuoteLineInput[], seasonRules: SeasonRule[] = []) {
  const q = quote({
    taxInclusive: true,
    couponsEnabled: false,
    deposit: { shop: { mode: "none" } },
    seasonRules,
    lines,
  });
  if (!q.ok) throw new Error("unpriced");
  return q.totals.total;
}

const plain = (
  pricing: Pricing,
  start: Date,
  end: Date,
  r: ChargeRules,
  timeZone = BKK,
): QuoteLineInput => ({
  id: "bike",
  productId: "bike",
  pricing,
  quantity: 1,
  taxRateBp: null,
  vehicle: true,
  span: { start, end, timeZone, rules: r },
});

const lateLine = (
  pricing: Pricing,
  pickup: Date,
  due: Date,
  back: Date,
  r: ChargeRules,
  timeZone = BKK,
): QuoteLineInput => ({
  ...plain(pricing, due, back, r, timeZone),
  lateReturn: { rentalStart: pickup },
});

// --------------------------------------------------------------- blocker 1

describe("Fable 1: a late piece with money always takes its season (booked Mon 10:00–13:00, ฿50/hour)", () => {
  const pickup = at("2027-01-04", "10:00");
  const due = at("2027-01-04", "13:00");

  it("the booking itself: ฿150, ฿120 at −20%, ฿180 at +20%", () => {
    const booking = [plain(bikeHourly, pickup, due, rules("periods_24h"))];
    expect(total(booking)).toBe(thb("150"));
    expect(total(booking, week(-2000))).toBe(thb("120"));
    expect(total(booking, week(2000))).toBe(thb("180"));
  });

  const rows: Array<
    [label: string, back: Date, r: ChargeRules, minus: string, plus: string]
  > = [
    [
      "back Tue 10:30, grace 60 (snapped to Tue 10:00: ฿150)",
      at("2027-01-05", "10:30"),
      rules("periods_24h", 60),
      "120",
      "180",
    ],
    [
      "back Tue 12:00, hourly late on (฿150 + part-day ฿100)",
      at("2027-01-05", "12:00"),
      rules("periods_24h", 0, true),
      "200",
      "300",
    ],
    [
      "back Tue 12:00, hourly late off (฿450)",
      at("2027-01-05", "12:00"),
      rules("periods_24h", 0, false),
      "360",
      "540",
    ],
  ];
  for (const [label, back, r, minus, plus] of rows) {
    it(label, () => {
      const lines = [lateLine(bikeHourly, pickup, due, back, r)];
      expect(total(lines, week(-2000)), "−20%").toBe(thb(minus));
      expect(total(lines, week(2000)), "+20%").toBe(thb(plus));
    });
  }

  it("calendar days: booked Mon 22:00 → Tue 01:00 (capDays 2), back Tue 23:00: the ฿450 late piece takes its season", () => {
    const lines = [
      lateLine(
        bikeHourly,
        at("2027-01-04", "22:00"),
        at("2027-01-05", "01:00"),
        at("2027-01-05", "23:00"),
        rules("calendar_days"),
      ),
    ];
    expect(total(lines)).toBe(thb("450"));
    expect(total(lines, week(-2000))).toBe(thb("360"));
    expect(total(lines, week(2000))).toBe(thb("540"));
  });

  it("an extension to exactly 24 hours (Mon 13:00 → Tue 10:00, ฿150) takes its season", () => {
    const extension: QuoteLineInput = {
      ...plain(
        bikeHourly,
        due,
        at("2027-01-05", "10:00"),
        rules("periods_24h"),
      ),
      rentalStart: pickup,
    };
    expect(total([extension])).toBe(thb("150"));
    expect(total([extension], week(-2000))).toBe(thb("120"));
    expect(total([extension], week(2000))).toBe(thb("180"));
  });

  it("property: every piece with money has at least one period", () => {
    let seed = 140;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const minutes = (n: number) => n * 60_000;
    const base = at("2027-01-04", "00:00").getTime();
    let checked = 0;
    for (let i = 0; i < 400; i++) {
      const start = new Date(base + minutes(Math.floor(next() * 1440 * 2)));
      // Mostly under a day, so the booking is priced by the hour.
      const booked = minutes(
        next() < 0.8
          ? 30 + Math.floor(next() * 1409)
          : 1440 + Math.floor(next() * 1440 * 5),
      );
      const end = new Date(start.getTime() + booked);
      const back = new Date(
        end.getTime() + minutes(1 + Math.floor(next() * 1440 * 3)),
      );
      const r = rules(
        next() < 0.5 ? "periods_24h" : "calendar_days",
        [0, 30, 60, 1440][Math.floor(next() * 4)],
        next() < 0.5,
      );
      const pricing = next() < 0.5 ? bikeHourly : bike;
      const span = { start, end, timeZone: BKK, rules: r };
      const price = lateReturnPrice(pricing, span, back);
      if (price.basis.kind !== "late_return") throw new Error("basis");
      const days = price.basis.days;
      if (days !== null && days.amount > ZERO) {
        expect(
          chargedPeriodStarts(days, { ...span, start: end, end: back })?.length,
        ).toBeGreaterThan(0);
        checked += 1;
      }
      if (price.basis.hours !== null && price.basis.hours.amount > ZERO)
        checked += 1;
      // The same span as an extension (booked time, no grace).
      const extension = quote({
        taxInclusive: true,
        couponsEnabled: false,
        deposit: { shop: { mode: "none" } },
        lines: [{ ...plain(pricing, end, back, r), rentalStart: start }],
      });
      if (!extension.ok) throw new Error("unpriced");
      const unit = extension.lines[0].unit;
      if (unit.amount > ZERO) {
        expect(
          chargedPeriodStarts(unit, { ...span, start: end, end: back })?.length,
        ).toBeGreaterThan(0);
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});

// --------------------------------------------------------------- blocker 2

describe("Fable 2: a late return on a night the clocks skip an hour", () => {
  describe("America/New_York, pickup Fri 12 Mar 2027 02:30; 02:00–03:00 skipped on Sun 14 Mar", () => {
    const pickup = utc("2027-03-12T07:30:00"); // 02:30 EST
    const late = (
      due: Date,
      back: Date,
      r: ChargeRules,
      pricing = bikeHourly,
    ) => total([lateLine(pricing, pickup, due, back, r, NEW_YORK)]);

    it("due Sat 08:30, hourly late on: back 03:01 to 03:29 doesn't throw: the part-day runs from the jump (03:00)", () => {
      const due = utc("2027-03-13T13:30:00"); // 08:30 EST, 2 days
      for (const back of ["07:01", "07:15", "07:29"]) {
        expect(
          late(
            due,
            utc(`2027-03-14T${back}:00`),
            rules("periods_24h", 0, true),
          ),
          back,
        ).toBe(thb("50"));
      }
    });

    it("due Sat 08:30, grace 60, hourly late on: within the grace of the jump to 04:00, then hours from 03:00", () => {
      const due = utc("2027-03-13T13:30:00");
      for (const back of ["07:01", "07:36", "07:59", "08:00"]) {
        expect(
          late(
            due,
            utc(`2027-03-14T${back}:00`),
            rules("periods_24h", 60, true),
          ),
          back,
        ).toBe(ZERO);
      }
      expect(
        late(due, utc("2027-03-14T08:01:00"), rules("periods_24h", 60, true)),
      ).toBe(thb("100"));
      expect(
        late(due, utc("2027-03-14T08:25:00"), rules("periods_24h", 60, true)),
      ).toBe(thb("100"));
    });

    it("due Sat 02:30 (1 day, ฿300), grace 60, hourly off: back 03:40 and 03:10 are within the grace: +฿300", () => {
      const due = utc("2027-03-13T07:30:00");
      expect(
        late(due, utc("2027-03-14T07:40:00"), rules("periods_24h", 60)),
      ).toBe(thb("300"));
      expect(
        late(due, utc("2027-03-14T07:10:00"), rules("periods_24h", 60)),
      ).toBe(thb("300"));
      // Exactly at the jump: the end of day two, also with no grace.
      expect(
        late(due, utc("2027-03-14T07:00:00"), rules("periods_24h", 0)),
      ).toBe(thb("300"));
    });

    it("the same booking with grace 0: back 03:10 starts day three: +฿600, or +฿350 with hourly late on", () => {
      const due = utc("2027-03-13T07:30:00");
      expect(
        late(due, utc("2027-03-14T07:10:00"), rules("periods_24h", 0)),
      ).toBe(thb("600"));
      expect(
        late(due, utc("2027-03-14T07:10:00"), rules("periods_24h", 0, true)),
      ).toBe(thb("350"));
    });
  });

  describe("America/Santiago, pickup Fri 3 Sep 2027 00:30; 00:00–01:00 skipped on Sun 5 Sep", () => {
    const pickup = utc("2027-09-03T04:30:00"); // 00:30 −04
    const late = (due: Date, back: Date, r: ChargeRules) =>
      total([lateLine(bikeHourly, pickup, due, back, r, SANTIAGO)]);

    it("due Sat 06:30, hourly late on: back 01:01 doesn't throw: +฿50", () => {
      expect(
        late(
          utc("2027-09-04T10:30:00"),
          utc("2027-09-05T04:01:00"),
          rules("periods_24h", 0, true),
        ),
      ).toBe(thb("50"));
    });

    it("due Sat 00:30 (฿300), grace 60, hourly off: back 01:40 and 01:10: +฿300; grace 0: +฿600, hourly on +฿350", () => {
      const due = utc("2027-09-04T04:30:00");
      expect(
        late(due, utc("2027-09-05T04:40:00"), rules("periods_24h", 60)),
      ).toBe(thb("300"));
      expect(
        late(due, utc("2027-09-05T04:10:00"), rules("periods_24h", 60)),
      ).toBe(thb("300"));
      expect(
        late(due, utc("2027-09-05T04:10:00"), rules("periods_24h", 0)),
      ).toBe(thb("600"));
      expect(
        late(due, utc("2027-09-05T04:10:00"), rules("periods_24h", 0, true)),
      ).toBe(thb("350"));
    });
  });
});

// ------------------------------------------------------------------ minors

describe("Fable 3: a capped hourly amount's periods are stored as days", () => {
  it("15 hours capped: { unit: day, count: 1 } on 24-hour periods, 2 on calendar days", () => {
    for (const [dayCounting, count] of [
      ["periods_24h", 1],
      ["calendar_days", 2],
    ] as const) {
      const quoteInput = input({
        lines: [
          {
            ...line("bike", bikeHourly),
            span: {
              start: at("2027-01-04", "18:00"),
              end: at("2027-01-05", "09:00"),
              timeZone: BKK,
              rules: rules(dayCounting),
            },
          },
        ],
      });
      const stored = snapshotQuote(quoteInput, contextFor(quoteInput));
      const first = (stored.lines as Array<Record<string, unknown>>)[0];
      expect(first.periods, dayCounting).toEqual({ unit: "day", count });
    }
  });

  it("an hourly amount under its cap stays in hours", () => {
    const quoteInput = input({
      lines: [
        {
          ...line("bike", bikeHourly),
          span: {
            start: at("2027-01-04", "10:00"),
            end: at("2027-01-04", "13:00"),
            timeZone: BKK,
          },
        },
      ],
    });
    const stored = snapshotQuote(quoteInput, contextFor(quoteInput));
    expect((stored.lines as Array<Record<string, unknown>>)[0].periods).toEqual(
      {
        unit: "hour",
        count: 3,
      },
    );
  });
});

describe("Fable 4: calendar days need the location's time zone", () => {
  it("refuses calendar days with no time zone, instead of counting UTC dates", () => {
    expect(() =>
      rentalDays(at("2027-01-04", "06:00"), at("2027-01-04", "08:00"), {
        rules: { dayCounting: "calendar_days" },
      }),
    ).toThrow(/time zone/);
    // 24-hour periods without one are as before.
    expect(
      rentalDays(at("2027-01-04", "06:00"), at("2027-01-04", "08:00")),
    ).toBe(1);
  });
});
