/** The zone the cash tests' shops are given, at every hour (no database). */
import { describe, expect, it } from "vitest";
import { isTimeZone } from "@/lib/tenant-settings";
import { FIXED_PLACES, fitsMidday, middayZone } from "./midday-zone";

const HOUR = 3_600_000;
const hours = Array.from(
  { length: (Date.UTC(2029, 0, 1) - Date.UTC(2026, 11, 1)) / HOUR },
  (_, h) => new Date(Date.UTC(2026, 11, 1) + h * HOUR),
);

describe("middayZone()", () => {
  it.each([
    ["with the real shops' places first", undefined],
    ["with the fixed places alone", []],
  ])(
    "%s: at every hour through 2028 a zone a location may have, where it is about midday",
    (_, candidates) => {
      const wrong = hours.flatMap((now) => {
        const zone = middayZone(now, candidates);
        return isTimeZone(zone) && fitsMidday(zone, now)
          ? []
          : [`${now.toISOString()} ${zone}`];
      });
      expect(wrong).toEqual([]);
    },
    60_000,
  );

  it("the fixed places are UTC-11 to UTC+12 in order, on every day through 2028", () => {
    const wrong = FIXED_PLACES.flatMap((zone, i) => {
      const clock = new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        hourCycle: "h23",
        hour: "numeric",
      });
      const there = (now: Date) => Number(clock.format(now));
      return hours
        .filter((_, h) => h % 24 === 0)
        .filter((now) => there(now) !== (i - 11 + 24) % 24)
        .map((now) => `${now.toISOString()} ${zone}`);
    });
    expect(FIXED_PLACES).toHaveLength(24);
    expect(wrong).toEqual([]);
  });
});
