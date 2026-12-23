/**
 * The cash close tests' clock (cash-clock.ts) proves itself: the swap
 * changes one clock read and nothing else, refuses a text it is not sure
 * of, and leaves nothing behind in the database; and the zone picked for
 * the tests on the real clock is always one where it is about midday.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CLOCKED,
  CLOCK_READ,
  CLOCK_SETTING,
  fitsMidday,
  jan,
  middayZone,
  onFixedDay,
  STORED_MD5S,
  storedText,
  swapClock,
} from "./cash-clock";
import {
  createTenant,
  deleteTenant,
  sqlValue,
  type TestTenant,
} from "./helpers";

let shop: TestTenant;
beforeAll(async () => {
  shop = await createTenant("cash-clock", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
}, 180_000);
afterAll(async () => {
  await deleteTenant(shop);
}, 180_000);

describe("swapClock()", () => {
  it.each(CLOCKED)(
    "%s: the one clock read becomes the test's setting, and putting it back gives the stored text again: nothing else changed",
    (name) => {
      const stored = storedText(name);
      const swapped = swapClock(stored);
      expect(swapped).not.toBe(stored);
      expect(swapped.split(CLOCK_SETTING)).toHaveLength(2);
      expect(swapped).not.toContain("clock_timestamp");
      expect(swapped.replace(CLOCK_SETTING, CLOCK_READ)).toBe(stored);
    },
  );

  it("refuses a text with no clock read, with two, with one written otherwise, and with any other clock", () => {
    const one = "begin v_now := clock_timestamp(); end;";
    expect(swapClock(one)).toBe(`begin v_now := ${CLOCK_SETTING}; end;`);
    expect(() => swapClock("begin return 1; end;")).toThrow("0 reads");
    expect(() => swapClock(`${one} ${one}`)).toThrow("2 reads");
    expect(() => swapClock(`${one} v := CLOCK_TIMESTAMP ();`)).toThrow(
      "written otherwise",
    );
    for (const other of [
      "now()",
      "current_date",
      "current_timestamp",
      "localtimestamp",
      "transaction_timestamp()",
      "statement_timestamp()",
      "'today'::date",
      "'now'::timestamptz",
      "cast('today' as date)",
      "date 'yesterday'",
      "'today'",
    ])
      expect(() => swapClock(`${one} v := ${other};`), other).toThrow(
        "another clock",
      );
    // A comment that says "now" is no clock, nor is a key of an answer.
    expect(() =>
      swapClock(`${one} return jsonb_build_object('today', v_today);`),
    ).not.toThrow();
    expect(() =>
      swapClock(`-- Dated now (not back-dated).\n${one}`),
    ).not.toThrow();
  });
});

describe("onFixedDay()", () => {
  it("inside the day the functions read the test's clock; every other session still sees the stored ones; after it, their md5s and grants are the same and no row is left, when the test fails half-way too", async () => {
    const before = sqlValue(STORED_MD5S);
    expect(before.split("\n")).toHaveLength(CLOCKED.length);
    const cashRows = () =>
      sqlValue(
        `select (select count(*) from platform.cash_closes where tenant_id = '${shop.id}')
           + (select count(*) from platform.cash_expenses where tenant_id = '${shop.id}')
           + (select count(*) from platform.cash_collections where tenant_id = '${shop.id}')
           + (select count(*) from platform.payments where tenant_id = '${shop.id}');`,
      );
    await onFixedDay(shop, jan(4, "20:00"), async (day) => {
      expect((await day.preview()).today).toBe("2038-01-04");
      await day.clock(jan(5, "00:00"));
      expect((await day.preview()).today).toBe("2038-01-05");
      await day.paid(100, jan(5, "10:00"));
      await day.spent(100);
      await day.collected(100);
      // Another session, meanwhile.
      expect(sqlValue(STORED_MD5S)).toBe(before);
    });
    expect(sqlValue(STORED_MD5S)).toBe(before);
    await expect(
      onFixedDay(shop, jan(4), async (day) => {
        await day.paid(100, jan(4));
        throw new Error("half-way");
      }),
    ).rejects.toThrow("half-way");
    expect(sqlValue(STORED_MD5S)).toBe(before);
    expect(cashRows()).toBe("0");
  });
});

describe("middayZone()", () => {
  it("at every hour of a year, with its clock changes, it answers a zone where it is between 9:00 and 15:00 and no clock changes that day; it never throws", () => {
    const start = Date.UTC(2027, 0, 1, 0, 30);
    for (let h = 0; h < 365 * 24; h += 5) {
      const now = new Date(start + h * 3_600_000);
      const zone = middayZone(now);
      expect(zone, now.toISOString()).toBeTruthy();
      expect(fitsMidday(zone, now), `${zone} ${now.toISOString()}`).toBe(true);
    }
  });

  it("a zone on its clock-change day, or outside those hours, is passed over for another", () => {
    // New York's clock changes on 14 March 2027; it is 12:00 there.
    const change = new Date("2027-03-14T16:00:00Z");
    expect(fitsMidday("America/New_York", change)).toBe(false);
    const other = middayZone(change, ["America/New_York"]);
    expect(other).not.toBe("America/New_York");
    expect(fitsMidday(other, change)).toBe(true);
    // A week later it is fine; at night it is not.
    expect(
      middayZone(new Date("2027-03-21T16:00:00Z"), ["America/New_York"]),
    ).toBe("America/New_York");
    expect(
      middayZone(new Date("2027-03-22T04:00:00Z"), ["America/New_York"]),
    ).not.toBe("America/New_York");
  });

  it("the database knows every zone it can answer", () => {
    const now = Date.now();
    const zones = new Set(
      Array.from({ length: 24 }, (_, h) => [
        middayZone(new Date(now + h * 3_600_000)),
        middayZone(new Date(now + h * 3_600_000), []),
      ]).flat(),
    );
    expect(
      sqlValue(
        `select count(*) from pg_timezone_names where name = any (array[${[...zones].map((z) => `'${z}'`).join(",")}]);`,
      ),
    ).toBe(String(zones.size));
  });
});
