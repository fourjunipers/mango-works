/**
 * Issue 142 (Mark, 14 Dec 2026): on the nights the clocks change, a later
 * return never costs less than an earlier one, a night is still one day, and
 * Bangkok is unchanged to the minute.
 *
 *  1. The shared table (clock-change-days.cases.ts), which the database's
 *     charged_days() runs too (apps/platform/tests/db/clock-change-days.test.ts).
 *  2. The prices: the triage's example, the repeated hour's edges, hourly
 *     late charging and the grace, a 1-day and a multi-day rental, London,
 *     Havana and Santiago, the Extend dialog's default (+24 real hours, kept
 *     on purpose), an early return and a recorded return in the second
 *     reading of the hour, the clocks going forward, Bangkok.
 *  3. Sweeps, minute by minute across each night: the day count and the
 *     late charge never fall as the return gets later.
 */

import { describe, expect, it } from "vitest";

import {
  CLOCK_CHANGE_CASES,
  CLOCK_CHANGE_NIGHTS,
} from "./clock-change-days.cases";
import type { ResolvedList } from "./price-list";
import { quote, type QuoteLineInput } from "./quote";
import { thb } from "./quote-pinned.fixtures";
import { rentalDays, type ChargeRules } from "./rental-days";
import { earlyReturn } from "./rental-period";
import { lateReturnPrice, type Pricing } from "./rental-price";

const NY = "America/New_York";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function dayList(daily: string, hourly: string | null): ResolvedList {
  return {
    days: Array.from({ length: 30 }, (_, i) => thb(daily) * BigInt(i + 1)),
    hourly: hourly === null ? null : thb(hourly),
  };
}
/** ฿300 a day; with an hourly price of ฿50 for hourly late charging. */
const bike: Pricing = { method: "tiered", list: dayList("300", null) };
const bikeHourly: Pricing = { method: "tiered", list: dayList("300", "50") };

const d = (iso: string) => new Date(iso);

function count(
  start: Date,
  end: Date,
  zone: string,
  rules: ChargeRules = {},
): number | null {
  try {
    return rentalDays(start, end, { timeZone: zone, rules });
  } catch {
    return null;
  }
}

function total(lines: QuoteLineInput[]): bigint {
  const q = quote({
    taxInclusive: true,
    couponsEnabled: false,
    deposit: { shop: { mode: "none" } },
    seasonRules: [],
    lines,
  });
  if (!q.ok) throw new Error("unpriced");
  return q.totals.total;
}

const line = (
  pricing: Pricing,
  start: Date,
  end: Date,
  zone: string,
  rules: ChargeRules,
): QuoteLineInput => ({
  id: "bike",
  productId: "bike",
  pricing,
  quantity: 1,
  taxRateBp: null,
  vehicle: true,
  span: { start, end, timeZone: zone, rules },
});

/** A recorded return's late charge, as the return and edit flows price it (a late line). */
function late(
  pickup: string,
  due: string,
  back: string,
  zone = NY,
  rules: ChargeRules = {},
  pricing: Pricing = bike,
): bigint {
  return total([
    {
      ...line(pricing, d(due), d(back), zone, rules),
      lateReturn: { rentalStart: d(pickup) },
    },
  ]);
}

// ------------------------------------------------------------------ 1. table

describe("the shared table: rentalDays() gives every row's count (issue 142)", () => {
  for (const c of CLOCK_CHANGE_CASES) {
    it(`${c.what} (${c.mode}): ${c.days}${c.today === c.days ? "" : `, was ${String(c.today)}`}`, () => {
      expect(count(d(c.start), d(c.end), c.zone, { dayCounting: c.mode })).toBe(
        c.days,
      );
    });
  }
});

// ----------------------------------------------------------------- 2. prices

describe("New York, Sun 7 Nov 2027 (02:00 EDT becomes 01:00 EST): pickup Fri 01:30 EDT, due Sat 01:30 (1 day, ฿300)", () => {
  const P = "2027-11-05T01:30:00-04:00";
  const D = "2027-11-06T01:30:00-04:00";

  it("the triage's example: back 01:54 EDT +฿600, and 01:01 EST, seven minutes later, +฿600 too (was +฿300)", () => {
    expect(late(P, D, "2027-11-07T01:54:00-04:00")).toBe(thb("600"));
    expect(late(P, D, "2027-11-07T01:01:00-05:00")).toBe(thb("600"));
  });

  it("the repeated hour's edges: 01:00 EDT and 01:30 EDT +฿300; 01:59:59 EDT +฿600", () => {
    expect(late(P, D, "2027-11-07T01:00:00-04:00")).toBe(thb("300"));
    expect(late(P, D, "2027-11-07T01:30:00-04:00")).toBe(thb("300"));
    expect(late(P, D, "2027-11-07T01:59:59-04:00")).toBe(thb("600"));
  });

  it("the second reading: 01:00:00 EST, 01:29 EST and 01:30 EST +฿600 (were +฿300); 01:59 EST and 02:00 EST +฿600", () => {
    for (const back of [
      "01:00:00",
      "01:29:00",
      "01:30:00",
      "01:59:00",
      "02:00:00",
    ]) {
      expect(late(P, D, `2027-11-07T${back}-05:00`), back).toBe(thb("600"));
    }
  });

  it("hourly late on (฿50 an hour): 01:54 EDT +฿350, 01:01 EST +฿350 (was +฿300), 01:31 EST +฿400", () => {
    const r = { lateHourly: true };
    expect(late(P, D, "2027-11-07T01:54:00-04:00", NY, r, bikeHourly)).toBe(
      thb("350"),
    );
    expect(late(P, D, "2027-11-07T01:01:00-05:00", NY, r, bikeHourly)).toBe(
      thb("350"),
    );
    expect(late(P, D, "2027-11-07T01:31:00-05:00", NY, r, bikeHourly)).toBe(
      thb("400"),
    );
  });

  it("a grace of 60 minutes: 01:54 EDT and 01:01 EST snap to Sun 01:30 EDT (+฿300); 01:40 EST is past it (+฿600)", () => {
    const r = { graceMinutes: 60 };
    expect(late(P, D, "2027-11-07T01:54:00-04:00", NY, r)).toBe(thb("300"));
    expect(late(P, D, "2027-11-07T01:01:00-05:00", NY, r)).toBe(thb("300"));
    expect(late(P, D, "2027-11-07T01:40:00-05:00", NY, r)).toBe(thb("600"));
  });

  it("calendar days: 01:54 EDT and 01:01 EST are both Sunday (+฿300)", () => {
    const r: ChargeRules = { dayCounting: "calendar_days" };
    expect(late(P, D, "2027-11-07T01:54:00-04:00", NY, r)).toBe(thb("300"));
    expect(late(P, D, "2027-11-07T01:01:00-05:00", NY, r)).toBe(thb("300"));
  });
});

describe("one-day and multi-day rentals across the change", () => {
  it("Sat 10:00 EDT to Sun 10:00 EST (25 hours) is one day, ฿300", () => {
    expect(
      total([
        line(
          bike,
          d("2027-11-06T10:00:00-04:00"),
          d("2027-11-07T10:00:00-05:00"),
          NY,
          {},
        ),
      ]),
    ).toBe(thb("300"));
  });

  it("a recorded return in the second reading: pickup Sat 01:30 EDT, due Sun 01:30 EDT; back 01:54 EDT +฿300, back 01:10 EST +฿300 (was +฿0)", () => {
    const P = "2027-11-06T01:30:00-04:00";
    const D = "2027-11-07T01:30:00-04:00";
    expect(late(P, D, "2027-11-07T01:54:00-04:00")).toBe(thb("300"));
    expect(late(P, D, "2027-11-07T01:10:00-05:00")).toBe(thb("300"));
  });

  it("booked Sat 01:30 EDT to Sun 01:30 EST: 2 days, ฿600 (was 1 day, ฿300; Mark, 14 Dec: accepted)", () => {
    expect(
      total([
        line(
          bike,
          d("2027-11-06T01:30:00-04:00"),
          d("2027-11-07T01:30:00-05:00"),
          NY,
          {},
        ),
      ]),
    ).toBe(thb("600"));
  });

  it("pickup Thu 01:30 EDT, due Sat 01:30 (2 days, ฿600): back 01:54 EDT +฿600, back 01:01 EST +฿600 (was +฿300)", () => {
    const P = "2027-11-04T01:30:00-04:00";
    const D = "2027-11-06T01:30:00-04:00";
    expect(late(P, D, "2027-11-07T01:54:00-04:00")).toBe(thb("600"));
    expect(late(P, D, "2027-11-07T01:01:00-05:00")).toBe(thb("600"));
  });
});

describe("the flows that can reach the second reading without a typed time (Mark, 14 Dec)", () => {
  it("Extend's default new end (the end + 24 real hours): pickup Fri 01:45 EDT, due Sat 02:15 EDT (2 days, ฿600), new end Sun 01:15 EST: 3 days, +฿300 (was 2 days, +฿0)", () => {
    const pickup = d("2027-11-05T01:45:00-04:00");
    const due = d("2027-11-06T02:15:00-04:00");
    const newEnd = new Date(due.getTime() + DAY);
    expect(newEnd.toISOString()).toBe(
      d("2027-11-07T01:15:00-05:00").toISOString(),
    );
    expect(total([line(bike, pickup, due, NY, {})])).toBe(thb("600"));
    expect(rentalDays(pickup, newEnd, { timeZone: NY })).toBe(3);
    // The extension's line, as extensionFor() prices it: from the old end, with the rental's pickup.
    expect(
      total([{ ...line(bike, due, newEnd, NY, {}), rentalStart: pickup }]),
    ).toBe(thb("300"));
  });

  it("an early return at Sun 01:20 EST (pickup Sat 01:40 EDT, booked to Mon 01:40, ฿600): 2 days used, nothing back (was 1 day, ฿300 back)", () => {
    const pickup = d("2027-11-06T01:40:00-04:00");
    const at = d("2027-11-07T01:20:00-05:00");
    expect(rentalDays(pickup, at, { timeZone: NY })).toBe(2);
    const done = earlyReturn(
      {
        rentalStart: pickup,
        start: pickup,
        end: d("2027-11-08T01:40:00-05:00"),
        at,
        timeZone: NY,
        pricing: bike,
        priceBeforeDiscount: thb("600"),
        charged: thb("600"),
      },
      "refund",
      { period: 0n, left: 0n },
    );
    expect(done.usedList).toBe(thb("600"));
    expect(done.unusedCharged).toBe(thb("0"));
  });
});

describe("the clocks going forward: nothing changes", () => {
  it("New York, Sun 14 Mar 2027, pickup Fri 02:30 EST, due Sat 02:30: back 01:59 EST +฿300, 03:00 EDT (the jump) +฿300, 03:01 EDT +฿600", () => {
    const P = "2027-03-12T02:30:00-05:00";
    const D = "2027-03-13T02:30:00-05:00";
    expect(late(P, D, "2027-03-14T01:59:00-05:00")).toBe(thb("300"));
    expect(late(P, D, "2027-03-14T03:00:00-04:00")).toBe(thb("300"));
    expect(late(P, D, "2027-03-14T03:01:00-04:00")).toBe(thb("600"));
  });

  it("Sat 10:00 EST to Sun 10:00 EDT (23 hours) is one day, ฿300", () => {
    expect(
      total([
        line(
          bike,
          d("2027-03-13T10:00:00-05:00"),
          d("2027-03-14T10:00:00-04:00"),
          NY,
          {},
        ),
      ]),
    ).toBe(thb("300"));
  });

  it("London, Sun 28 Mar 2027, pickup Fri 01:30 GMT, due Sat: back 00:59 GMT +฿300, 02:00 BST +฿300, 02:01 BST +฿600", () => {
    const P = "2027-03-26T01:30:00+00:00";
    const D = "2027-03-27T01:30:00+00:00";
    const L = "Europe/London";
    expect(late(P, D, "2027-03-28T00:59:00+00:00", L)).toBe(thb("300"));
    expect(late(P, D, "2027-03-28T02:00:00+01:00", L)).toBe(thb("300"));
    expect(late(P, D, "2027-03-28T02:01:00+01:00", L)).toBe(thb("600"));
  });
});

describe("other zones that go back", () => {
  it("London, Sun 31 Oct 2027, pickup Fri 01:30 BST, due Sat: 01:54 BST +฿600; 01:01 GMT and 01:30 GMT +฿600 (were +฿300); 02:00 GMT +฿600", () => {
    const P = "2027-10-29T01:30:00+01:00";
    const D = "2027-10-30T01:30:00+01:00";
    const L = "Europe/London";
    expect(late(P, D, "2027-10-31T01:54:00+01:00", L)).toBe(thb("600"));
    expect(late(P, D, "2027-10-31T01:01:00+00:00", L)).toBe(thb("600"));
    expect(late(P, D, "2027-10-31T01:30:00+00:00", L)).toBe(thb("600"));
    expect(late(P, D, "2027-10-31T02:00:00+00:00", L)).toBe(thb("600"));
  });

  it("Havana, calendar days, pickup Fri 10:00, due Sat 10:00 (฿600): back 00:30 CDT +฿300; the second midnight, 00:00 CST, +฿300 (was +฿0)", () => {
    const P = "2027-11-05T10:00:00-04:00";
    const D = "2027-11-06T10:00:00-04:00";
    const r: ChargeRules = { dayCounting: "calendar_days" };
    const H = "America/Havana";
    expect(late(P, D, "2027-11-07T00:30:00-04:00", H, r)).toBe(thb("300"));
    expect(late(P, D, "2027-11-07T00:00:00-05:00", H, r)).toBe(thb("300"));
    expect(late(P, D, "2027-11-07T00:10:00-05:00", H, r)).toBe(thb("300"));
  });

  it("Santiago, pickup Thu 23:30 −03, due Fri: back Sat 23:54 −03 +฿600, back Sat 23:10 −04 +฿600 (was +฿300)", () => {
    const P = "2027-04-01T23:30:00-03:00";
    const D = "2027-04-02T23:30:00-03:00";
    const S = "America/Santiago";
    expect(late(P, D, "2027-04-03T23:54:00-03:00", S)).toBe(thb("600"));
    expect(late(P, D, "2027-04-03T23:10:00-04:00", S)).toBe(thb("600"));
  });
});

describe("Bangkok: unchanged to the minute", () => {
  const B = "Asia/Bangkok";
  it("Mon 10:00, due Tue 10:00: back Tue 10:00:01 +฿300, Wed 10:00 +฿300, Wed 10:01 +฿600", () => {
    const P = "2027-01-04T10:00:00+07:00";
    const D = "2027-01-05T10:00:00+07:00";
    expect(late(P, D, "2027-01-05T10:00:01+07:00", B)).toBe(thb("300"));
    expect(late(P, D, "2027-01-06T10:00:00+07:00", B)).toBe(thb("300"));
    expect(late(P, D, "2027-01-06T10:01:00+07:00", B)).toBe(thb("600"));
  });

  it("on New York's night (7 Nov 2027): back 01:54 +฿600, 01:01 +฿300, as the clock reads", () => {
    const P = "2027-11-05T01:30:00+07:00";
    const D = "2027-11-06T01:30:00+07:00";
    expect(late(P, D, "2027-11-07T01:54:00+07:00", B)).toBe(thb("600"));
    expect(late(P, D, "2027-11-07T01:01:00+07:00", B)).toBe(thb("300"));
  });

  it("a year of returns, every 91 minutes from a pickup at 10:00: the count is every started 24 elapsed hours", () => {
    const pickup = Date.parse("2027-01-01T03:00:00Z");
    const wrong: string[] = [];
    for (
      let end = pickup + MINUTE;
      end < pickup + 365 * DAY;
      end += 91 * MINUTE
    ) {
      const got = rentalDays(new Date(pickup), new Date(end), { timeZone: B });
      if (got !== Math.ceil((end - pickup) / DAY))
        wrong.push(new Date(end).toISOString());
    }
    expect(wrong).toEqual([]);
  });
});

// ------------------------------------------------------------------ 3. sweeps

/** Pickups whose day boundary falls in or around the hour the clocks change, 1 to 3 days before. */
function pickupsFor(night: { at: string; minutes: number }, step = 15): Date[] {
  const at = Date.parse(night.at);
  const width = Math.max(Math.abs(night.minutes), 60);
  const out: Date[] = [];
  for (const days of [1, 2, 3]) {
    for (let m = -width - 10; m <= 10; m += step)
      out.push(new Date(at + m * MINUTE - days * DAY));
  }
  return out;
}

/** Every minute from `minutes` before the change to `minutes` after, and the seconds either side of it. */
function returnsFor(night: { at: string }, minutes = 180): Date[] {
  const at = Date.parse(night.at);
  const out: Date[] = [];
  for (let m = -minutes; m <= minutes; m++) out.push(new Date(at + m * MINUTE));
  out.push(new Date(at - 1000), new Date(at + 1000));
  return out.sort((a, b) => a.getTime() - b.getTime());
}

describe("sweeps: a later return never counts fewer days", () => {
  for (const night of CLOCK_CHANGE_NIGHTS) {
    for (const mode of ["periods_24h", "calendar_days"] as const) {
      it(`${night.zone} ${night.at} (${night.minutes} min), ${mode}`, () => {
        const falls: string[] = [];
        for (const pickup of pickupsFor(night)) {
          let before = 0;
          for (const end of returnsFor(night)) {
            if (end.getTime() <= pickup.getTime()) continue;
            const n =
              count(pickup, end, night.zone, { dayCounting: mode }) ?? -1;
            if (n < before)
              falls.push(
                `${pickup.toISOString()} → ${end.toISOString()}: ${before} then ${n}`,
              );
            before = Math.max(before, n);
          }
        }
        expect(falls.slice(0, 5)).toEqual([]);
      });
    }
  }
});

describe("sweeps: a later return never costs less", () => {
  const variants: { what: string; rules: ChargeRules; pricing: Pricing }[] = [
    { what: "24-hour periods", rules: {}, pricing: bike },
    { what: "a 60-minute grace", rules: { graceMinutes: 60 }, pricing: bike },
    {
      what: "hourly late on",
      rules: { lateHourly: true },
      pricing: bikeHourly,
    },
    {
      what: "calendar days",
      rules: { dayCounting: "calendar_days" },
      pricing: bike,
    },
  ];
  for (const night of CLOCK_CHANGE_NIGHTS) {
    for (const v of variants) {
      it(`${night.zone} ${night.at} (${night.minutes} min), ${v.what}`, () => {
        const falls: string[] = [];
        for (const pickup of pickupsFor(night, 30).filter(
          (p) => Date.parse(night.at) - p.getTime() > DAY + 4 * HOUR,
        )) {
          const span = {
            start: pickup,
            end: new Date(pickup.getTime() + DAY),
            timeZone: night.zone,
            rules: v.rules,
          };
          let before = BigInt(-1);
          // ±130 minutes: past the longest change back (Troll's 2 hours).
          for (const end of returnsFor(night, 130)) {
            if (end.getTime() <= span.end.getTime()) continue;
            const amount = lateReturnPrice(v.pricing, span, end).amount;
            if (amount < before)
              falls.push(
                `${pickup.toISOString()} → ${end.toISOString()}: ${before} then ${amount}`,
              );
            if (amount > before) before = amount;
          }
        }
        expect(falls.slice(0, 5)).toEqual([]);
      });
    }
  }
});
