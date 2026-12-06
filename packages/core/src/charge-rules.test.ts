/**
 * Charge rules, stage CR1 (docs/platform/charge-rules-plan.md, draft 7):
 * the day counting, the grace, the hourly late charge, and the late charge
 * as `quote()` prices it through the `lateReturn` line flag.
 *
 * Every row of the plan's baht tables is a test here, row for row:
 * §4.2 (bookings and quotes), §4.3 (late returns: the 24-hour table, the
 * calendar table, the mid-period booking, the hourly bookings and flat
 * per-hour fees, the latest boundary at a grace of 1,440, the due-23:30
 * case, decision I's extras), §4.4 (D2), §4.5 (discounts carried, long
 * rentals), §5.3 (months), §5.4 (seasons). Then the clock changes
 * (Europe/London, America/New_York, America/Santiago), properties, and the
 * booking rules' minimum days.
 *
 * Amounts are the plan's: "+" is what the return adds to the booking.
 */

import { describe, expect, it } from "vitest";

import { planBookedCharges } from "./booked-charges";
import { bookable, type BookingRules } from "./booking-rules";
import type { ResolvedList } from "./price-list";
import { quote, type Discount, type QuoteLineInput } from "./quote";
import { pinnedQuotes, thb } from "./quote-pinned.fixtures";
import {
  chargeRulesOf,
  DEFAULT_RULES,
  isUnderOneDay,
  rentalDays,
  rentalMonths,
  type ChargeRules,
} from "./rental-days";
import { carryDiscount } from "./rental-period";
import {
  lateReturnPoint,
  lateReturnPrice,
  unitPrice,
  type Pricing,
} from "./rental-price";
import type { SeasonRule } from "./season";
import { zonedDateTime } from "./zoned";

// ------------------------------------------------------------------ helpers

const BKK = "Asia/Bangkok";
const LONDON = "Europe/London";
const NEW_YORK = "America/New_York";
const SANTIAGO = "America/Santiago";

// A plain week: Monday 4 January 2027.
const MON = "2027-01-04";
const TUE = "2027-01-05";
const WED = "2027-01-06";
const THU = "2027-01-07";
const FRI = "2027-01-08";

const at = (date: string, time: string, timeZone = BKK) =>
  zonedDateTime(date, time, timeZone);

const ZERO = BigInt(0);

/** ฿daily × days, up to ฿monthly, for 30 days; optional hourly price. */
function dayList(
  daily: string,
  options: { monthly?: string; hourly?: string } = {},
): ResolvedList {
  const step = thb(daily);
  const cap = options.monthly ? thb(options.monthly) : null;
  return {
    days: Array.from({ length: 30 }, (_, i) => {
      const total = step * BigInt(i + 1);
      return cap !== null && total > cap ? cap : total;
    }),
    hourly: options.hourly ? thb(options.hourly) : null,
  };
}

const tiered = (list: ResolvedList): Pricing => ({ method: "tiered", list });

/** ฿300, ฿600, ฿900, ฿1,200, … with no hourly price. */
const bike = tiered(dayList("300"));
/** The same with ฿50 an hour. */
const bikeHourly = tiered(dayList("300", { hourly: "50" }));

type Counting = ChargeRules["dayCounting"];
const rules = (
  dayCounting: Counting,
  graceMinutes = 0,
  lateHourly = false,
): ChargeRules => ({ dayCounting, graceMinutes, lateHourly });

const H24: Counting = "periods_24h";
const CAL: Counting = "calendar_days";

/** A booking of one line, priced by `quote()`: its total. */
function book(
  pricing: Pricing,
  start: Date,
  end: Date,
  chargeRules: ChargeRules | undefined,
  seasonRules: SeasonRule[] = [],
  timeZone = BKK,
): bigint {
  const q = quote({
    taxInclusive: true,
    couponsEnabled: false,
    deposit: { shop: { mode: "none" } },
    seasonRules,
    lines: [
      {
        id: "bike",
        productId: "bike",
        pricing,
        quantity: 1,
        taxRateBp: null,
        vehicle: true,
        span: { start, end, timeZone, rules: chargeRules },
      },
    ],
  });
  if (!q.ok) throw new Error("unpriced");
  return q.totals.total;
}

type LateLine = {
  id: string;
  pricing: Pricing;
  /** The line's own pickup and booked end. */
  pickup: Date;
  bookedEnd: Date;
  /** The vehicle line it is an extra of. */
  extraOf?: string;
};

function lateInput(
  lines: LateLine[],
  returnedAt: Date,
  chargeRules: ChargeRules,
  timeZone: string,
): QuoteLineInput[] {
  return lines.map((line) => ({
    id: line.id,
    productId: line.id,
    pricing: line.pricing,
    quantity: 1,
    taxRateBp: null,
    vehicle: !line.extraOf,
    span: {
      start: line.bookedEnd,
      end: returnedAt,
      timeZone,
      rules: chargeRules,
    },
    lateReturn: { rentalStart: line.pickup },
    extraOf: line.extraOf
      ? { lineId: line.extraOf, includedQuantity: 0 }
      : null,
  }));
}

/** A late charge priced by `quote()` through the `lateReturn` flag: its total. */
function lateCharge(
  lines: LateLine[],
  returnedAt: Date,
  chargeRules: ChargeRules,
  options: {
    discounts?: Discount[];
    seasonRules?: SeasonRule[];
    timeZone?: string;
  } = {},
): bigint {
  const q = quote({
    taxInclusive: true,
    couponsEnabled: false,
    deposit: { shop: { mode: "none" } },
    seasonRules: options.seasonRules ?? [],
    discounts: options.discounts ?? [],
    lines: lateInput(lines, returnedAt, chargeRules, options.timeZone ?? BKK),
  });
  if (!q.ok) throw new Error("unpriced");
  return q.totals.total;
}

/**
 * One vehicle returned: what the return adds. A return at or before the
 * booked end is on time, so no late line is priced and it adds ฿0 (the
 * plan's "on time" rows); `lateReturnPrice()` refuses one (tested below).
 */
const late = (
  pricing: Pricing,
  pickup: Date,
  bookedEnd: Date,
  returnedAt: Date,
  chargeRules: ChargeRules,
  timeZone = BKK,
) =>
  returnedAt.getTime() <= bookedEnd.getTime()
    ? ZERO
    : lateCharge(
        [{ id: "bike", pricing, pickup, bookedEnd }],
        returnedAt,
        chargeRules,
        {
          timeZone,
        },
      );

/** The four columns of §4.3's tables: grace 0 and 60, hourly late off and on. */
const COLUMNS = [
  { name: "grace 0, hourly off", grace: 0, hourly: false },
  { name: "grace 0, hourly on", grace: 0, hourly: true },
  { name: "grace 60, hourly off", grace: 60, hourly: false },
  { name: "grace 60, hourly on", grace: 60, hourly: true },
] as const;

type Row = [
  label: string,
  returned: Date,
  plus: [string, string, string, string],
];

function checkRows(
  counting: Counting,
  pricing: Pricing,
  pickup: Date,
  bookedEnd: Date,
  rows: Row[],
) {
  for (const [label, returned, plus] of rows) {
    it(label, () => {
      COLUMNS.forEach((column, i) => {
        expect(
          late(
            pricing,
            pickup,
            bookedEnd,
            returned,
            rules(counting, column.grace, column.hourly),
          ),
          `${label}, ${column.name}`,
        ).toBe(thb(plus[i]));
      });
    });
  }
}

// ---------------------------------------------------------------- the type

describe("ChargeRules (§3.2)", () => {
  it("defaults to today's rule: 24-hour periods, no grace, no hourly late charge", () => {
    expect(DEFAULT_RULES).toEqual({
      dayCounting: "periods_24h",
      graceMinutes: 0,
      lateHourly: false,
    });
    expect(chargeRulesOf(undefined)).toEqual(DEFAULT_RULES);
    expect(chargeRulesOf({})).toEqual(DEFAULT_RULES);
    expect(chargeRulesOf({ dayCounting: "calendar_days" })).toEqual({
      ...DEFAULT_RULES,
      dayCounting: "calendar_days",
    });
  });

  it("refuses a value outside the settings' ranges, and a rule that isn't built", () => {
    for (const bad of [
      { dayCounting: "weekly" },
      { graceMinutes: -1 },
      { graceMinutes: 1441 },
      { graceMinutes: 1.5 },
      { lateHourly: "yes" },
      { skipSundays: true },
    ]) {
      expect(() => chargeRulesOf(bad as never), JSON.stringify(bad)).toThrow(
        RangeError,
      );
    }
    expect(chargeRulesOf({ graceMinutes: 1440 }).graceMinutes).toBe(1440);
  });
});

// ----------------------------------------------------------------- §4.2

describe("§4.2 bookings and quotes: 24-hour periods and calendar days", () => {
  const rows: Array<
    [
      label: string,
      pricing: Pricing,
      start: Date,
      end: Date,
      h24: string,
      cal: string,
    ]
  > = [
    [
      "Mon 10:00 → Mon 18:00, no hourly price",
      bike,
      at(MON, "10:00"),
      at(MON, "18:00"),
      "300",
      "300",
    ],
    [
      "Mon 10:00 → Mon 13:00, hourly ฿50",
      bikeHourly,
      at(MON, "10:00"),
      at(MON, "13:00"),
      "150",
      "150",
    ],
    [
      "Mon 22:00 → Tue 01:00, hourly ฿50 (Q6)",
      bikeHourly,
      at(MON, "22:00"),
      at(TUE, "01:00"),
      "150",
      "150",
    ],
    [
      "Mon 22:00 → Tue 01:00, no hourly price (Q6)",
      bike,
      at(MON, "22:00"),
      at(TUE, "01:00"),
      "300",
      "600",
    ],
    [
      "Mon 18:00 → Tue 09:00 (D3), no hourly price",
      bike,
      at(MON, "18:00"),
      at(TUE, "09:00"),
      "300",
      "600",
    ],
    [
      "Mon 18:00 → Tue 09:00, hourly ฿50: 15 h capped",
      bikeHourly,
      at(MON, "18:00"),
      at(TUE, "09:00"),
      "300",
      "600",
    ],
    [
      "Mon 18:00 → Tue 09:00, hourly ฿30: 15 h = ฿450",
      tiered(dayList("300", { hourly: "30" })),
      at(MON, "18:00"),
      at(TUE, "09:00"),
      "300",
      "450",
    ],
    [
      "Mon 08:00 → Mon 20:00, hourly ฿50: 12 h capped",
      bikeHourly,
      at(MON, "08:00"),
      at(MON, "20:00"),
      "300",
      "300",
    ],
    [
      "Mon 10:00 → Tue 10:00, exactly 24 h",
      bike,
      at(MON, "10:00"),
      at(TUE, "10:00"),
      "300",
      "600",
    ],
    [
      "Mon 10:00 → Tue 00:00, ends at midnight",
      bike,
      at(MON, "10:00"),
      at(TUE, "00:00"),
      "300",
      "300",
    ],
    [
      "Mon 10:00 → Tue 00:01",
      bike,
      at(MON, "10:00"),
      at(TUE, "00:01"),
      "300",
      "600",
    ],
    [
      "Mon 10:00 → Wed 10:00",
      bike,
      at(MON, "10:00"),
      at(WED, "10:00"),
      "600",
      "900",
    ],
    [
      "Mon 10:00 → Wed 10:45 (D2, as a booking)",
      bike,
      at(MON, "10:00"),
      at(WED, "10:45"),
      "900",
      "900",
    ],
  ];
  for (const [label, pricing, start, end, h24, cal] of rows) {
    it(label, () => {
      expect(book(pricing, start, end, rules(H24)), "24-hour periods").toBe(
        thb(h24),
      );
      expect(book(pricing, start, end, rules(CAL)), "calendar days").toBe(
        thb(cal),
      );
      // The grace never changes a booking (Q1).
      expect(book(pricing, start, end, rules(H24, 60, true))).toBe(thb(h24));
      expect(book(pricing, start, end, rules(CAL, 1440, true))).toBe(thb(cal));
    });
  }

  it("the default rules, and no rules, price as 24-hour periods", () => {
    for (const [, pricing, start, end, h24] of rows) {
      expect(book(pricing, start, end, undefined)).toBe(thb(h24));
      expect(book(pricing, start, end, DEFAULT_RULES)).toBe(thb(h24));
    }
  });

  it("calendar days count the dates touched; 00:00 ends the day before", () => {
    const cal = { timeZone: BKK, rules: rules(CAL) };
    expect(rentalDays(at(MON, "18:00"), at(TUE, "09:00"), cal)).toBe(2);
    expect(rentalDays(at(MON, "10:00"), at(TUE, "00:00"), cal)).toBe(1);
    expect(rentalDays(at(MON, "00:00"), at(TUE, "00:00"), cal)).toBe(1);
    expect(rentalDays(at(MON, "23:59"), at(TUE, "00:01"), cal)).toBe(2);
    expect(rentalDays(at(MON, "10:00"), at(WED, "10:00"), cal)).toBe(3);
  });

  it("isUnderOneDay() measures the real pickup and return, never the widened span (§2.1)", () => {
    const cal = { timeZone: BKK, rules: rules(CAL) };
    expect(isUnderOneDay(at(MON, "22:00"), at(TUE, "01:00"), cal)).toBe(true);
    expect(isUnderOneDay(at(MON, "18:00"), at(TUE, "09:00"), cal)).toBe(true);
    expect(isUnderOneDay(at(MON, "10:00"), at(TUE, "10:00"), cal)).toBe(false);
  });

  it("the hours basis records which cap applied on calendar days (capDays 1 or 2)", () => {
    const span = (start: Date, end: Date) => ({
      start,
      end,
      timeZone: BKK,
      rules: rules(CAL),
    });
    expect(
      unitPrice(bikeHourly, span(at(MON, "18:00"), at(TUE, "09:00"))).basis,
    ).toMatchObject({ kind: "hours", hours: 15, capped: true, capDays: 2 });
    expect(
      unitPrice(bikeHourly, span(at(MON, "08:00"), at(MON, "20:00"))).basis,
    ).toMatchObject({ kind: "hours", hours: 12, capped: true, capDays: 1 });
  });
});

// ----------------------------------------------------------------- §4.3

describe("§4.3 late returns on 24-hour periods (booked Mon 10:00 → Wed 10:00, ฿600)", () => {
  checkRows(H24, bikeHourly, at(MON, "10:00"), at(WED, "10:00"), [
    [
      "Wed 10:00, on time, on the boundary",
      at(WED, "10:00"),
      ["0", "0", "0", "0"],
    ],
    ["Wed 10:01", at(WED, "10:01"), ["300", "50", "0", "0"]],
    ["Wed 10:30 (F)", at(WED, "10:30"), ["300", "50", "0", "0"]],
    ["Wed 10:45 (D2)", at(WED, "10:45"), ["300", "50", "0", "0"]],
    ["Wed 11:00, exactly the grace", at(WED, "11:00"), ["300", "50", "0", "0"]],
    [
      "Wed 11:01, just past the grace",
      at(WED, "11:01"),
      ["300", "100", "300", "100"],
    ],
    [
      "Wed 13:00 (D4: 3 h late)",
      at(WED, "13:00"),
      ["300", "150", "300", "150"],
    ],
    [
      "Wed 16:00, 6 h, exactly the cap",
      at(WED, "16:00"),
      ["300", "300", "300", "300"],
    ],
    [
      "Wed 18:30, 9 h, over the cap",
      at(WED, "18:30"),
      ["300", "300", "300", "300"],
    ],
    [
      "Thu 10:00, exactly one day late, on a boundary",
      at(THU, "10:00"),
      ["300", "300", "300", "300"],
    ],
    [
      "Thu 10:30 (F: within Thursday's grace)",
      at(THU, "10:30"),
      ["600", "350", "300", "300"],
    ],
    [
      "Thu 11:00, exactly Thursday's grace",
      at(THU, "11:00"),
      ["600", "350", "300", "300"],
    ],
    [
      "Thu 11:01, just past Thursday's grace",
      at(THU, "11:01"),
      ["600", "400", "600", "400"],
    ],
    ["Thu 12:00 (F)", at(THU, "12:00"), ["600", "400", "600", "400"]],
    ["Thu 18:30, over the cap", at(THU, "18:30"), ["600", "600", "600", "600"]],
    [
      "Fri 10:45, within Friday's grace",
      at(FRI, "10:45"),
      ["900", "650", "600", "600"],
    ],
  ]);

  it("Mark's four examples (F) as totals: ฿600, ฿600, ฿900, ฿1,200; ฿1,000 with hourly late on", () => {
    const booked = thb("600");
    const total = (returned: Date, hourly = false) =>
      booked +
      late(
        bike,
        at(MON, "10:00"),
        at(WED, "10:00"),
        returned,
        rules(H24, 60, hourly),
      );
    expect(total(at(WED, "10:00"))).toBe(thb("600"));
    expect(total(at(WED, "10:30"))).toBe(thb("600"));
    expect(total(at(THU, "10:30"))).toBe(thb("900"));
    expect(total(at(THU, "12:00"))).toBe(thb("1200"));
    expect(
      booked +
        late(
          bikeHourly,
          at(MON, "10:00"),
          at(WED, "10:00"),
          at(THU, "12:00"),
          rules(H24, 60, true),
        ),
    ).toBe(thb("1000"));
  });

  it("the latest boundary wins: grace 1,440, back Thu 09:59 +฿0, Thu 10:00 +฿300, Thu 10:30 +฿300", () => {
    const r = rules(H24, 1440);
    const due = (returned: Date) =>
      late(bike, at(MON, "10:00"), at(WED, "10:00"), returned, r);
    expect(due(at(THU, "09:59"))).toBe(ZERO);
    expect(due(at(THU, "10:00"))).toBe(thb("300"));
    expect(due(at(THU, "10:30"))).toBe(thb("300"));
  });

  it("a booking that ends mid-period (due Tue 16:00, paid to Wed 10:00): G (1)", () => {
    const pickup = at(MON, "10:00");
    const due = at(TUE, "16:00");
    const each = (returned: Date, plus: [string, string, string, string]) =>
      COLUMNS.forEach((column, i) =>
        expect(
          late(
            bikeHourly,
            pickup,
            due,
            returned,
            rules(H24, column.grace, column.hourly),
          ),
          `${returned.toISOString()} ${column.name}`,
        ).toBe(thb(plus[i])),
      );
    each(at(TUE, "16:45"), ["0", "0", "0", "0"]);
    each(at(TUE, "19:00"), ["0", "0", "0", "0"]);
    each(at(WED, "09:59"), ["0", "0", "0", "0"]);
    each(at(WED, "10:30"), ["300", "50", "0", "0"]);
    each(at(WED, "11:30"), ["300", "100", "300", "100"]);
  });
});

describe("§4.3 late returns on calendar days (booked Mon 10:00 → Wed 10:00, ฿900)", () => {
  checkRows(CAL, bikeHourly, at(MON, "10:00"), at(WED, "10:00"), [
    ["Wed 10:00", at(WED, "10:00"), ["0", "0", "0", "0"]],
    [
      "Wed 23:59, any time on the return date",
      at(WED, "23:59"),
      ["0", "0", "0", "0"],
    ],
    [
      "Thu 00:00, midnight on the boundary: ends Wednesday",
      at(THU, "00:00"),
      ["0", "0", "0", "0"],
    ],
    [
      "Thu 00:30, within the grace after midnight",
      at(THU, "00:30"),
      ["300", "50", "0", "0"],
    ],
    ["Thu 01:00, exactly the grace", at(THU, "01:00"), ["300", "50", "0", "0"]],
    [
      "Thu 01:01, just past the grace",
      at(THU, "01:01"),
      ["300", "100", "300", "100"],
    ],
    [
      "Thu 09:00, 9 h into Thursday",
      at(THU, "09:00"),
      ["300", "300", "300", "300"],
    ],
    [
      "Fri 00:00, exactly the end of Thursday: a full day",
      at(FRI, "00:00"),
      ["300", "300", "300", "300"],
    ],
    [
      "Fri 00:30, within Friday's grace",
      at(FRI, "00:30"),
      ["600", "350", "300", "300"],
    ],
    [
      "Fri 01:01, just past Friday's grace",
      at(FRI, "01:01"),
      ["600", "400", "600", "400"],
    ],
    ["Fri 13:00", at(FRI, "13:00"), ["600", "600", "600", "600"]],
  ]);

  it("due Wed 23:30, back Thu 00:15: +฿0 with grace 60; +฿300 or +฿50 with grace 0", () => {
    const due = (r: ChargeRules) =>
      late(bikeHourly, at(MON, "10:00"), at(WED, "23:30"), at(THU, "00:15"), r);
    expect(due(rules(CAL, 60))).toBe(ZERO);
    expect(due(rules(CAL, 60, true))).toBe(ZERO);
    expect(due(rules(CAL, 0))).toBe(thb("300"));
    expect(due(rules(CAL, 0, true))).toBe(thb("50"));
  });
});

describe("§4.3 hourly bookings and flat per-hour fees (decisions A and G)", () => {
  const pickup = at(MON, "10:00");
  const due = at(MON, "13:00");
  const each = (
    counting: Counting,
    returned: Date,
    plus: [string, string, string, string],
  ) =>
    COLUMNS.forEach((column, i) =>
      expect(
        late(
          bikeHourly,
          pickup,
          due,
          returned,
          rules(counting, column.grace, column.hourly),
        ),
        `${counting} ${returned.toISOString()} ${column.name}`,
      ).toBe(thb(plus[i])),
    );

  it("under 24 hours after pickup both modes agree: the one grace is at the booked end", () => {
    for (const counting of [H24, CAL]) {
      each(counting, at(MON, "13:45"), ["50", "50", "0", "0"]);
      each(counting, at(MON, "14:00"), ["50", "50", "0", "0"]);
      each(counting, at(MON, "14:01"), ["100", "100", "100", "100"]);
      each(counting, at(MON, "16:00"), ["150", "150", "150", "150"]);
      each(counting, at(MON, "18:00"), ["150", "150", "150", "150"]);
    }
  });

  it("24-hour periods, past 24 hours: the grace at each charged-day boundary (G)", () => {
    each(H24, at(TUE, "10:00"), ["150", "150", "150", "150"]);
    each(H24, at(TUE, "10:30"), ["450", "200", "150", "150"]);
    each(H24, at(TUE, "11:00"), ["450", "200", "150", "150"]);
    each(H24, at(TUE, "11:01"), ["450", "250", "450", "250"]);
    each(H24, at(TUE, "12:00"), ["450", "250", "450", "250"]);
  });

  it("calendar days: no grace at a midnight before 24 hours; the part-day runs from 00:00", () => {
    each(CAL, at(TUE, "00:30"), ["450", "450", "450", "450"]);
    each(CAL, at(TUE, "10:30"), ["450", "450", "450", "450"]);
    each(CAL, at(WED, "00:00"), ["450", "450", "450", "450"]);
    each(CAL, at(WED, "00:30"), ["750", "500", "450", "450"]);
    each(CAL, at(WED, "01:01"), ["750", "550", "750", "550"]);
  });

  it("a flat fee of ฿80 an hour: late hours from the booked end; × 24 with the grace past a day, × 25 without", () => {
    const perHour: Pricing = {
      method: "per_period",
      amount: thb("80"),
      period: "hour",
    };
    const lateFee = (returned: Date, grace: number) =>
      late(perHour, pickup, due, returned, rules(H24, grace));
    expect(lateFee(at(MON, "15:00"), 0)).toBe(thb("160"));
    expect(lateFee(at(MON, "15:00"), 60)).toBe(thb("160"));
    expect(lateFee(at(TUE, "10:30"), 0)).toBe(thb("1760"));
    expect(lateFee(at(TUE, "10:30"), 60)).toBe(thb("1680"));
  });
});

describe("§4.3 extras follow their vehicle (decision I)", () => {
  const helmet = tiered(dayList("20"));

  it("a helmet added Tue 15:00 snaps with its bike at Thu 10:00, never at its own Thu 15:00", () => {
    const lines: LateLine[] = [
      {
        id: "bike",
        pricing: bike,
        pickup: at(MON, "10:00"),
        bookedEnd: at(WED, "10:00"),
      },
      {
        id: "helmet",
        pricing: helmet,
        pickup: at(TUE, "15:00"),
        bookedEnd: at(WED, "10:00"),
        extraOf: "bike",
      },
    ];
    expect(lateCharge(lines, at(THU, "10:30"), rules(H24, 0))).toBe(thb("620"));
    expect(lateCharge(lines, at(THU, "10:30"), rules(H24, 60))).toBe(
      thb("320"),
    );
    expect(lateCharge(lines, at(THU, "15:30"), rules(H24, 0))).toBe(thb("640"));
    expect(lateCharge(lines, at(THU, "15:30"), rules(H24, 60))).toBe(
      thb("640"),
    );
  });

  it("a helmet priced by the hour never makes the rental hourly (calendar days)", () => {
    const bikeNoHourly = bike;
    const hourlyHelmet = tiered(dayList("20", { hourly: "10" }));
    const lines: LateLine[] = [
      {
        id: "bike",
        pricing: bikeNoHourly,
        pickup: at(MON, "10:00"),
        bookedEnd: at(MON, "13:00"),
      },
      {
        id: "helmet",
        pricing: hourlyHelmet,
        pickup: at(MON, "10:00"),
        bookedEnd: at(MON, "13:00"),
        extraOf: "bike",
      },
    ];
    expect(lateCharge(lines, at(TUE, "00:30"), rules(CAL, 0))).toBe(thb("320"));
    expect(lateCharge(lines, at(TUE, "00:30"), rules(CAL, 0, true))).toBe(
      thb("320"),
    );
    expect(lateCharge(lines, at(TUE, "00:30"), rules(CAL, 60))).toBe(ZERO);
    expect(lateCharge(lines, at(TUE, "00:30"), rules(CAL, 60, true))).toBe(
      ZERO,
    );
  });

  it("a fixed-price vehicle gives the boundaries from its own pickup and booked end; class day", () => {
    const tour: Pricing = { method: "fixed", amount: thb("1000") };
    const same: LateLine[] = [
      {
        id: "bike",
        pricing: tour,
        pickup: at(MON, "10:00"),
        bookedEnd: at(WED, "10:00"),
      },
      {
        id: "helmet",
        pricing: helmet,
        pickup: at(MON, "10:00"),
        bookedEnd: at(WED, "10:00"),
        extraOf: "bike",
      },
    ];
    expect(lateCharge(same, at(WED, "10:30"), rules(H24, 0))).toBe(thb("20"));
    expect(lateCharge(same, at(WED, "10:30"), rules(H24, 60))).toBe(ZERO);
    expect(lateCharge(same, at(THU, "10:30"), rules(H24, 0))).toBe(thb("40"));
    expect(lateCharge(same, at(THU, "10:30"), rules(H24, 60))).toBe(thb("20"));
    const added: LateLine[] = [
      same[0],
      {
        id: "helmet",
        pricing: helmet,
        pickup: at(TUE, "10:30"),
        bookedEnd: at(WED, "10:00"),
        extraOf: "bike",
      },
    ];
    expect(lateCharge(added, at(THU, "10:45"), rules(H24, 0))).toBe(thb("40"));
    expect(lateCharge(added, at(THU, "10:45"), rules(H24, 60))).toBe(thb("20"));
  });

  it("lateReturnPoint() is worked out once per rental, from the vehicle's line", () => {
    const point = lateReturnPoint(
      {
        pricing: { method: "free" },
        span: {
          start: at(MON, "10:00"),
          end: at(WED, "10:00"),
          timeZone: BKK,
          rules: rules(H24, 60),
        },
      },
      at(THU, "10:30"),
    );
    expect(point.rentalClass).toBe("day");
    expect(point.withinGrace).toBe(true);
    expect(point.chargedTo).toEqual(at(THU, "10:00"));
    expect(point.returnedAt).toEqual(at(THU, "10:30"));
    const hourly = lateReturnPoint(
      {
        pricing: bikeHourly,
        span: {
          start: at(MON, "10:00"),
          end: at(MON, "13:00"),
          timeZone: BKK,
          rules: rules(CAL, 60),
        },
      },
      at(TUE, "00:30"),
    );
    expect(hourly.rentalClass).toBe("hour");
    expect(hourly.withinGrace).toBe(false);
    expect(hourly.chargedTo).toEqual(at(TUE, "00:30"));
  });

  it("an extra's late line needs its vehicle's late line on the same invoice", () => {
    const lines = lateInput(
      [
        {
          id: "bike",
          pricing: bike,
          pickup: at(MON, "10:00"),
          bookedEnd: at(WED, "10:00"),
        },
        {
          id: "helmet",
          pricing: helmet,
          pickup: at(MON, "10:00"),
          bookedEnd: at(WED, "10:00"),
          extraOf: "bike",
        },
      ],
      at(THU, "10:30"),
      rules(H24, 60),
      BKK,
    );
    const { lateReturn: _gone, ...plainBike } = lines[0];
    void _gone;
    expect(() =>
      quote({
        taxInclusive: true,
        couponsEnabled: false,
        deposit: { shop: { mode: "none" } },
        lines: [plainBike, lines[1]],
      }),
    ).toThrow(/late/);
  });
});

describe("§4.4 D2 as Mark gave it", () => {
  it("Mon 10:00 at ฿300/day, back Wed 10:45: 3 days ฿900 with no grace, 2 days ฿600 with a 1-hour grace", () => {
    const booked = thb("600");
    const plus = (grace: number) =>
      late(
        bike,
        at(MON, "10:00"),
        at(WED, "10:00"),
        at(WED, "10:45"),
        rules(H24, grace),
      );
    expect(booked + plus(0)).toBe(thb("900"));
    expect(booked + plus(60)).toBe(thb("600"));
  });
});

describe("the late line's pieces (§4.1 steps 2 and 3, §6.4)", () => {
  it("a part-day is its own piece: started hours from the day's start, capped at that day's price", () => {
    const price = lateReturnPrice(
      bikeHourly,
      {
        start: at(MON, "10:00"),
        end: at(WED, "10:00"),
        timeZone: BKK,
        rules: rules(H24, 0, true),
      },
      at(THU, "12:00"),
    );
    expect(price.amount).toBe(thb("400"));
    expect(price.basis).toMatchObject({
      kind: "late_return",
      chargedTo: at(THU, "12:00"),
      hours: {
        hours: 2,
        hourly: thb("50"),
        capped: false,
        dayPrice: thb("300"),
        amount: thb("100"),
        dayStart: at(THU, "10:00"),
      },
    });
    if (price.basis.kind !== "late_return") throw new Error("basis");
    expect(price.basis.days?.amount).toBe(thb("300"));
  });

  it("no part-day with no hourly price, with the setting off, or under 24 hours", () => {
    const span = {
      start: at(MON, "10:00"),
      end: at(WED, "10:00"),
      timeZone: BKK,
    };
    for (const [pricing, r] of [
      [bike, rules(H24, 0, true)],
      [bikeHourly, rules(H24, 0, false)],
    ] as const) {
      const price = lateReturnPrice(
        pricing,
        { ...span, rules: r },
        at(WED, "13:00"),
      );
      expect(price.amount).toBe(thb("300"));
      if (price.basis.kind !== "late_return") throw new Error("basis");
      expect(price.basis.hours).toBeNull();
    }
  });

  it("nothing to pay inside the grace at the booked end: amount 0, no pieces", () => {
    const price = lateReturnPrice(
      bike,
      {
        start: at(MON, "10:00"),
        end: at(WED, "10:00"),
        timeZone: BKK,
        rules: rules(H24, 60),
      },
      at(WED, "10:30"),
    );
    expect(price.amount).toBe(ZERO);
    expect(price.basis).toMatchObject({
      kind: "late_return",
      days: null,
      hours: null,
    });
  });

  it("refuses a return that is not after the booked end", () => {
    const span = {
      start: at(MON, "10:00"),
      end: at(WED, "10:00"),
      timeZone: BKK,
    };
    expect(() => lateReturnPrice(bike, span, at(WED, "10:00"))).toThrow(
      RangeError,
    );
    expect(() => lateReturnPrice(bike, span, at(TUE, "10:00"))).toThrow(
      RangeError,
    );
  });
});

// ----------------------------------------------------------------- §4.5

describe("§4.5 discounts carried as Extend carries them, and long rentals (B, C)", () => {
  /** The `keep_last_discount` staff discount on the vehicle line, as extensionFor() builds it. */
  function carried(
    lines: LateLine[],
    returnedAt: Date,
    r: ChargeRules,
    last: { charged: string; priceBeforeDiscount: string },
  ): bigint {
    const plain = quote({
      taxInclusive: true,
      couponsEnabled: false,
      deposit: { shop: { mode: "none" } },
      lines: lateInput(lines, returnedAt, r, BKK),
    });
    if (!plain.ok) throw new Error("unpriced");
    const list = plain.lines[0].listPrice;
    const off =
      list -
      carryDiscount(list, {
        charged: thb(last.charged),
        priceBeforeDiscount: thb(last.priceBeforeDiscount),
      });
    return lateCharge(lines, returnedAt, r, {
      discounts:
        off > ZERO
          ? [
              {
                id: "keep_last_discount",
                source: "staff",
                lines: ["bike"],
                amount: off,
              },
            ]
          : [],
    });
  }
  const fiveSixths = { charged: "2500", priceBeforeDiscount: "3000" };
  // Ten days booked at ฿300 a day: ฿3,000 list.
  const tenDays: LateLine = {
    id: "bike",
    pricing: bikeHourly,
    pickup: at(MON, "10:00"),
    bookedEnd: at("2027-01-14", "10:00"),
  };

  it("one extra day at ฿300 with ฿2,500 charged against ฿3,000: ฿250", () => {
    expect(
      carried([tenDays], at("2027-01-15", "10:00"), rules(H24), fiveSixths),
    ).toBe(thb("250"));
  });

  it("3 hours late at ฿50, hourly late on: ฿150 × 5/6 = ฿125", () => {
    expect(
      carried(
        [tenDays],
        at("2027-01-14", "13:00"),
        rules(H24, 0, true),
        fiveSixths,
      ),
    ).toBe(thb("125"));
  });

  it("with a helmet at ฿20 a day: the ratio is the vehicle line's only, ฿250 + ฿20 = ฿270", () => {
    const helmet: LateLine = {
      id: "helmet",
      pricing: tiered(dayList("20")),
      pickup: tenDays.pickup,
      bookedEnd: tenDays.bookedEnd,
      extraOf: "bike",
    };
    expect(
      carried(
        [tenDays, helmet],
        at("2027-01-15", "10:00"),
        rules(H24),
        fiveSixths,
      ),
    ).toBe(thb("270"));
  });

  it("a staff price change in force (1/6) is carried once, never stacked: ฿250, not ฿208.33", () => {
    // The change in force is carried in place of the ratio: one carry.
    const once = carried(
      [tenDays],
      at("2027-01-15", "10:00"),
      rules(H24),
      fiveSixths,
    );
    expect(once).toBe(thb("250"));
    expect(once).not.toBe(thb("208.33"));
  });

  it("a booking that charged ฿0 carries nothing: the late day is full price", () => {
    expect(
      carried([tenDays], at("2027-01-15", "10:00"), rules(H24), {
        charged: "0",
        priceBeforeDiscount: "0",
      }),
    ).toBe(thb("300"));
  });

  describe("a month, ฿3,000/month, long-stay ฿100, 1 Jan 10:00 → 1 Feb 10:00", () => {
    const month: LateLine = {
      id: "bike",
      pricing: tiered(dayList("300", { monthly: "3000", hourly: "50" })),
      pickup: at("2027-01-01", "10:00"),
      bookedEnd: at("2027-02-01", "10:00"),
    };
    const none = { charged: "3000", priceBeforeDiscount: "3000" };

    it("one day late is the long-stay rate: ฿100 (C)", () => {
      expect(
        carried([month], at("2027-02-02", "10:00"), rules(H24), none),
      ).toBe(thb("100"));
    });
    it("with ฿2,500 charged: ฿83.33", () => {
      expect(
        carried([month], at("2027-02-02", "10:00"), rules(H24), fiveSixths),
      ).toBe(thb("83.33"));
    });
    it("3 hours late, hourly late on: min(฿150, ฿100) = ฿100", () => {
      expect(
        carried([month], at("2027-02-01", "13:00"), rules(H24, 0, true), none),
      ).toBe(thb("100"));
    });
    it("1 hour late, hourly late on, ฿2,500 charged: ฿41.67", () => {
      expect(
        carried(
          [month],
          at("2027-02-01", "11:00"),
          rules(H24, 0, true),
          fiveSixths,
        ),
      ).toBe(thb("41.67"));
    });
  });
});

// ----------------------------------------------------------------- §5.3

describe("§5.3 months in both counting modes (decision D; 30-day total ฿5,500, long-stay ฿183.33)", () => {
  const monthly = tiered(dayList("300", { monthly: "5500", hourly: "50" }));
  const jan1 = at("2027-01-01", "10:00");

  it("1 Jan 10:00 → 1 Feb 10:00: exactly a month on 24-hour periods; a month and 1 Feb on calendar days", () => {
    expect(book(monthly, jan1, at("2027-02-01", "10:00"), rules(H24))).toBe(
      thb("5500"),
    );
    expect(book(monthly, jan1, at("2027-02-01", "10:00"), rules(CAL))).toBe(
      thb("5683.33"),
    );
  });

  it("1 Jan 10:00 → 31 Jan 18:00: ฿5,500 in both modes", () => {
    expect(book(monthly, jan1, at("2027-01-31", "18:00"), rules(H24))).toBe(
      thb("5500"),
    );
    expect(book(monthly, jan1, at("2027-01-31", "18:00"), rules(CAL))).toBe(
      thb("5500"),
    );
  });

  it("1 Jan 10:00 → 3 Feb 09:00: ฿5,866.66 on 24-hour periods, ฿6,049.99 on calendar days", () => {
    expect(book(monthly, jan1, at("2027-02-03", "09:00"), rules(H24))).toBe(
      thb("5866.66"),
    );
    expect(book(monthly, jan1, at("2027-02-03", "09:00"), rules(CAL))).toBe(
      thb("6049.99"),
    );
  });

  it("booked to 1 Feb 10:00, back 1 Feb 13:00 with grace 0: +฿183.33; hourly late on +฿150; calendar +฿0", () => {
    const due = at("2027-02-01", "10:00");
    const back = at("2027-02-01", "13:00");
    expect(late(monthly, jan1, due, back, rules(H24))).toBe(thb("183.33"));
    expect(late(monthly, jan1, due, back, rules(H24, 0, true))).toBe(
      thb("150"),
    );
    expect(late(monthly, jan1, due, back, rules(CAL))).toBe(ZERO);
  });

  it("back 1 Feb 10:45 with grace 60: +฿0 in both modes", () => {
    const due = at("2027-02-01", "10:00");
    const back = at("2027-02-01", "10:45");
    expect(late(monthly, jan1, due, back, rules(H24, 60))).toBe(ZERO);
    expect(late(monthly, jan1, due, back, rules(CAL, 60))).toBe(ZERO);
  });

  it("calendar months run from 00:00 on the pickup date: picked up 11 Jan 18:00, month one is 11 Jan to 10 Feb", () => {
    const opts = { timeZone: BKK, rules: rules(CAL) };
    expect(
      rentalMonths(at("2027-01-11", "18:00"), at("2027-02-10", "23:00"), opts),
    ).toEqual({
      months: 1,
      leftoverDays: 0,
    });
    expect(
      rentalMonths(at("2027-01-11", "18:00"), at("2027-02-11", "08:00"), opts),
    ).toEqual({
      months: 1,
      leftoverDays: 1,
    });
    expect(rentalMonths(jan1, at("2027-01-31", "18:00"), opts)).toEqual({
      months: 1,
      leftoverDays: 0,
    });
  });

  it("a 4-hour return past a month at ฿50/hour pays ฿183.33, not ฿200 (the cap is the long-stay day, §6.4)", () => {
    const due = at("2027-02-01", "10:00");
    expect(
      late(monthly, jan1, due, at("2027-02-01", "13:00"), rules(H24, 0, true)),
    ).toBe(thb("150"));
    expect(
      late(monthly, jan1, due, at("2027-02-01", "14:00"), rules(H24, 0, true)),
    ).toBe(thb("183.33"));
  });
});

// ----------------------------------------------------------------- §5.4

describe("§5.4 seasons (+20% from Wednesday; in the late rows from Thursday)", () => {
  const season = (from: string): SeasonRule[] => [
    {
      id: "high",
      startsOn: from,
      endsOn: "2027-12-31",
      repeatsYearly: false,
      adjustBp: 2000,
      products: "all",
    },
  ];
  const fromWed = season(WED);
  const fromThu = season(THU);

  it("Tue 18:00 → Wed 09:00, no hourly price: ฿300 on 24-hour periods, ฿660 on calendar days", () => {
    expect(
      book(bike, at(TUE, "18:00"), at(WED, "09:00"), rules(H24), fromWed),
    ).toBe(thb("300"));
    expect(
      book(bike, at(TUE, "18:00"), at(WED, "09:00"), rules(CAL), fromWed),
    ).toBe(thb("660"));
  });

  it("Tue 18:00 → Wed 09:00, hourly ฿50 capped: a capped amount's periods are its days: ฿300 and ฿660", () => {
    expect(
      book(bikeHourly, at(TUE, "18:00"), at(WED, "09:00"), rules(H24), fromWed),
    ).toBe(thb("300"));
    expect(
      book(bikeHourly, at(TUE, "18:00"), at(WED, "09:00"), rules(CAL), fromWed),
    ).toBe(thb("660"));
  });

  it("Tue 22:00 → Wed 01:00, hourly ฿50 not capped: hours are the periods, ฿160 in both modes", () => {
    expect(
      book(bikeHourly, at(TUE, "22:00"), at(WED, "01:00"), rules(H24), fromWed),
    ).toBe(thb("160"));
    expect(
      book(bikeHourly, at(TUE, "22:00"), at(WED, "01:00"), rules(CAL), fromWed),
    ).toBe(thb("160"));
  });

  it("Mon 10:00 → Thu 10:00: ฿960 on 24-hour periods, ฿1,320 on calendar days", () => {
    expect(
      book(bike, at(MON, "10:00"), at(THU, "10:00"), rules(H24), fromWed),
    ).toBe(thb("960"));
    expect(
      book(bike, at(MON, "10:00"), at(THU, "10:00"), rules(CAL), fromWed),
    ).toBe(thb("1320"));
  });

  it("late, season from Thursday, due Wed 10:00, back Thu 13:00, hourly late on: ฿300 + ฿180 = ฿480", () => {
    expect(
      lateCharge(
        [
          {
            id: "bike",
            pricing: bikeHourly,
            pickup: at(MON, "10:00"),
            bookedEnd: at(WED, "10:00"),
          },
        ],
        at(THU, "13:00"),
        rules(H24, 0, true),
        { seasonRules: fromThu },
      ),
    ).toBe(thb("480"));
  });

  it("the same, hourly late off: two late days, each side at its own rate: ฿660", () => {
    expect(
      lateCharge(
        [
          {
            id: "bike",
            pricing: bikeHourly,
            pickup: at(MON, "10:00"),
            bookedEnd: at(WED, "10:00"),
          },
        ],
        at(THU, "13:00"),
        rules(H24, 0, false),
        { seasonRules: fromThu },
      ),
    ).toBe(thb("660"));
  });

  it("calendar days, back Fri 03:00, hourly late on: Thursday ฿360 + part-day ฿180 = ฿540", () => {
    expect(
      lateCharge(
        [
          {
            id: "bike",
            pricing: bikeHourly,
            pickup: at(MON, "10:00"),
            bookedEnd: at(WED, "10:00"),
          },
        ],
        at(FRI, "03:00"),
        rules(CAL, 0, true),
        { seasonRules: fromThu },
      ),
    ).toBe(thb("540"));
  });
});

// ----------------------------------------------------------- clock changes

describe("clock changes: calendar days, month anchors and the grace", () => {
  const cal = (timeZone: string) => ({ timeZone, rules: rules(CAL) });

  it("Europe/London: a 23-hour and a 25-hour day are each one date", () => {
    // Clocks go forward on Sun 28 Mar 2027 and back on Sun 31 Oct 2027.
    expect(
      rentalDays(
        at("2027-03-27", "10:00", LONDON),
        at("2027-03-28", "10:00", LONDON),
        cal(LONDON),
      ),
    ).toBe(2);
    expect(
      rentalDays(
        at("2027-03-28", "00:00", LONDON),
        at("2027-03-29", "00:00", LONDON),
        cal(LONDON),
      ),
    ).toBe(1);
    expect(
      rentalDays(
        at("2027-10-30", "18:00", LONDON),
        at("2027-10-31", "09:00", LONDON),
        cal(LONDON),
      ),
    ).toBe(2);
    expect(
      rentalDays(
        at("2027-10-31", "00:00", LONDON),
        at("2027-11-01", "00:00", LONDON),
        cal(LONDON),
      ),
    ).toBe(1);
  });

  it("America/New_York: the grace after midnight on a night the clocks change", () => {
    // Clocks go back on Sun 7 Nov 2027 (01:00 happens twice).
    const pickup = at("2027-11-05", "10:00", NEW_YORK);
    const due = at("2027-11-06", "10:00", NEW_YORK);
    const back = at("2027-11-07", "00:45", NEW_YORK);
    expect(late(bike, pickup, due, back, rules(CAL, 60), NEW_YORK)).toBe(ZERO);
    expect(late(bike, pickup, due, back, rules(CAL, 0), NEW_YORK)).toBe(
      thb("300"),
    );
    // Spring forward on Sun 14 Mar 2027: Sat 18:00 → Sun 09:00 is two dates.
    expect(
      rentalDays(
        at("2027-03-13", "18:00", NEW_YORK),
        at("2027-03-14", "09:00", NEW_YORK),
        cal(NEW_YORK),
      ),
    ).toBe(2);
  });

  it("America/Santiago, where the clocks skip midnight (Sun 5 Sep 2027 starts at 01:00)", () => {
    const sat10 = at("2027-09-04", "10:00", SANTIAGO);
    // The first instant of Sunday is 01:00 on the clock: a return then ends Saturday.
    const sunStart = new Date("2027-09-05T04:00:00Z");
    expect(rentalDays(sat10, sunStart, cal(SANTIAGO))).toBe(1);
    expect(
      rentalDays(sat10, new Date("2027-09-05T04:01:00Z"), cal(SANTIAGO)),
    ).toBe(2);
    expect(
      rentalDays(sat10, new Date("2027-09-05T03:59:00Z"), cal(SANTIAGO)),
    ).toBe(1);
    // A pickup on the short day still counts its date.
    expect(
      rentalDays(
        at("2027-09-05", "10:00", SANTIAGO),
        at("2027-09-06", "09:00", SANTIAGO),
        cal(SANTIAGO),
      ),
    ).toBe(2);
  });

  it("America/Santiago: the grace runs from the day's first instant, 01:00", () => {
    const pickup = at("2027-09-03", "10:00", SANTIAGO);
    const due = at("2027-09-04", "10:00", SANTIAGO);
    const back = new Date("2027-09-05T04:30:00Z"); // Sun 01:30
    expect(late(bike, pickup, due, back, rules(CAL, 60), SANTIAGO)).toBe(ZERO);
    expect(late(bike, pickup, due, back, rules(CAL, 0), SANTIAGO)).toBe(
      thb("300"),
    );
    expect(
      late(bikeHourly, pickup, due, back, rules(CAL, 0, true), SANTIAGO),
    ).toBe(thb("50"));
    const point = lateReturnPoint(
      {
        pricing: bike,
        span: {
          start: pickup,
          end: due,
          timeZone: SANTIAGO,
          rules: rules(CAL, 60),
        },
      },
      back,
    );
    expect(point.chargedTo).toEqual(new Date("2027-09-05T04:00:00Z"));
  });

  it("America/Santiago: calendar months anchored on 00:00 of the pickup date", () => {
    const opts = cal(SANTIAGO);
    const pickup = at("2027-08-05", "18:00", SANTIAGO);
    expect(
      rentalMonths(pickup, at("2027-09-04", "23:00", SANTIAGO), opts),
    ).toEqual({
      months: 1,
      leftoverDays: 0,
    });
    expect(
      rentalMonths(pickup, new Date("2027-09-05T04:30:00Z"), opts),
    ).toEqual({
      months: 1,
      leftoverDays: 1,
    });
  });

  it("24-hour periods count on the wall clock across a change, as today", () => {
    const opts = { timeZone: LONDON, rules: rules(H24) };
    expect(
      rentalDays(
        at("2027-03-27", "10:00", LONDON),
        at("2027-03-28", "10:00", LONDON),
        opts,
      ),
    ).toBe(1);
    expect(
      rentalDays(
        at("2027-10-30", "10:00", LONDON),
        at("2027-10-31", "10:00", LONDON),
        opts,
      ),
    ).toBe(1);
  });
});

// --------------------------------------------------------------- properties

describe("properties", () => {
  // A small deterministic generator: the same cases every run.
  let seed = 20261206;
  const next = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const minutes = (n: number) => n * 60_000;
  const base = at(MON, "00:00").getTime();
  const lists = [
    bike,
    bikeHourly,
    tiered(dayList("300", { monthly: "5500", hourly: "50" })),
  ];
  const cases = Array.from({ length: 150 }, () => {
    const start = new Date(base + minutes(Math.floor(next() * 60 * 24 * 3)));
    const booked = minutes(30 + Math.floor(next() * 60 * 24 * 40));
    const lateBy = minutes(1 + Math.floor(next() * 60 * 24 * 4));
    return {
      pricing: lists[Math.floor(next() * lists.length)],
      start,
      end: new Date(start.getTime() + booked),
      returned: new Date(start.getTime() + booked + lateBy),
      rules: rules(
        next() < 0.5 ? H24 : CAL,
        [0, 30, 60, 1440][Math.floor(next() * 4)],
        next() < 0.5,
      ),
    };
  });

  it("more time never costs less, in both modes", () => {
    for (const c of cases) {
      const shorter = book(c.pricing, c.start, c.end, c.rules);
      const longer = book(c.pricing, c.start, c.returned, c.rules);
      expect(longer >= shorter).toBe(true);
    }
  });

  it("calendar days never cost less than 24-hour periods for the same span", () => {
    for (const c of cases) {
      expect(
        book(c.pricing, c.start, c.end, rules(CAL)) >=
          book(c.pricing, c.start, c.end, rules(H24)),
      ).toBe(true);
    }
  });

  it("a late charge is never negative, and a later return never costs less", () => {
    for (const c of cases) {
      const a = late(c.pricing, c.start, c.end, c.returned, c.rules);
      const b = late(
        c.pricing,
        c.start,
        c.end,
        new Date(c.returned.getTime() + minutes(61)),
        c.rules,
      );
      expect(a >= ZERO).toBe(true);
      expect(b >= a).toBe(true);
    }
  });

  it("the hourly part-day is never above that day's full price", () => {
    for (const c of cases) {
      const price = lateReturnPrice(
        c.pricing,
        { start: c.start, end: c.end, timeZone: BKK, rules: c.rules },
        c.returned,
      );
      if (price.basis.kind !== "late_return" || price.basis.hours === null)
        continue;
      expect(price.basis.hours.amount <= price.basis.hours.dayPrice).toBe(true);
    }
  });

  it("with the default rules a late charge is exactly today's continuation price", () => {
    for (const c of cases) {
      const today =
        book(c.pricing, c.start, c.returned, undefined) -
        book(c.pricing, c.start, c.end, undefined);
      expect(late(c.pricing, c.start, c.end, c.returned, DEFAULT_RULES)).toBe(
        today,
      );
    }
  });
});

// ------------------------------------------------------- pinned and others

describe("the pinned invoices with DEFAULT_RULES on every line", () => {
  it("price exactly as pinned", () => {
    for (const each of pinnedQuotes()) {
      const withRules = {
        ...each.input,
        lines: each.input.lines.map((line) => ({
          ...line,
          span: { ...line.span, rules: DEFAULT_RULES },
        })),
      };
      const plain = quote(each.input);
      const ruled = quote(withRules);
      expect(ruled, each.name).toEqual(plain);
    }
  });
});

describe("the booking rules' minimum days count charged days by the shop's counting (§2.1)", () => {
  const shop: BookingRules = {
    timeZone: BKK,
    hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday,
      open: "00:00",
      close: "23:59",
    })),
    closures: [],
    minNoticeHours: null,
    leadTimeHours: null,
    bookingCutoffMinutes: null,
    minDaysAdvance: 2,
    minDaysWalkin: 2,
  };
  const how = { channel: "walk_in", mode: "staff" } as const;

  it("Mon 18:00 → Tue 09:00 is 1 day on 24-hour periods (too short), 2 on calendar days (ok)", () => {
    const start = at(MON, "18:00");
    const end = at(TUE, "09:00");
    const now = at(MON, "17:00");
    expect(bookable(shop, start, end, how, now)).toMatchObject({
      ok: false,
      reason: "too_short",
      days: 1,
    });
    expect(
      bookable({ ...shop, dayCounting: "periods_24h" }, start, end, how, now),
    ).toMatchObject({
      ok: false,
      reason: "too_short",
    });
    expect(
      bookable({ ...shop, dayCounting: "calendar_days" }, start, end, how, now),
    ).toEqual({ ok: true });
  });
});

describe("a long rental's month charges on calendar days (§2.1, §5.3): cut as rentalMonths() counts", () => {
  it("1 Jan 10:00 → 15 Mar 18:00: months cut at 00:00 on 1 Feb and 1 Mar, the charges adding up to the whole", () => {
    const monthly = tiered(dayList("300", { monthly: "5500" }));
    const start = at("2027-01-01", "10:00");
    const end = at("2027-03-15", "18:00");
    const lines: QuoteLineInput[] = [
      {
        id: "bike",
        productId: "bike",
        pricing: monthly,
        quantity: 1,
        taxRateBp: null,
        vehicle: true,
        span: { start, end, timeZone: BKK, rules: rules(CAL) },
      },
    ];
    const plan = planBookedCharges({
      quote: {
        taxInclusive: true,
        couponsEnabled: false,
        deposit: { shop: { mode: "none" } },
        lines,
      },
      productTypes: { bike: "vehicle" },
      currency: "THB",
      now: at("2026-12-20", "10:00"),
      timeZone: BKK,
      channel: "walk_in",
      coupon: null,
      returningCustomer: null,
      completedRentals: 0,
    });
    if (plan.outcome !== "planned") throw new Error(plan.outcome);
    expect(plan.charges.map((c) => [c.start, c.end])).toEqual([
      [start, at("2027-02-01", "00:00")],
      [at("2027-02-01", "00:00"), at("2027-03-01", "00:00")],
      [at("2027-03-01", "00:00"), end],
    ]);
    const totals = plan.charges.map((c) => {
      const q = quote(c.quote);
      if (!q.ok) throw new Error("unpriced");
      return q.totals.total;
    });
    // Two whole months, then 1 to 15 Mar: 15 dates at the long-stay rate.
    expect(totals).toEqual([thb("5500"), thb("5500"), thb("2749.95")]);
    expect(totals.reduce((a, b) => a + b, ZERO)).toBe(
      book(monthly, start, end, rules(CAL)),
    );
  });
});
