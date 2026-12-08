/**
 * The Charge rules card's pure parts (charge-rules-plan §3.3, stage CR4):
 * the example line, the count of products with no hourly price, the form,
 * and the card's history lines.
 */
import { describe, expect, it } from "vitest";
import { chargeRulesOf, type FullChargeRules } from "@mango/core/rental-days";
import { lateReturnPrice, unitPrice, type Pricing } from "@mango/core/rental-price";
import type { AuditRow } from "./history";
import {
  chargeRulesExample,
  chargeRulesHistory,
  countWithoutHourly,
  readChargeRulesForm,
} from "./charge-rules-card";

const rules = (
  dayCounting: FullChargeRules["dayCounting"],
  graceMinutes: number,
  lateHourly: boolean,
) => chargeRulesOf({ dayCounting, graceMinutes, lateHourly });

/** The example's rental, priced straight by @mango/core (§4.3's booking). */
function byCore(r: FullChargeRules, unit: bigint) {
  const pricing: Pricing = {
    method: "tiered",
    list: {
      days: Array.from({ length: 30 }, (_, i) => BigInt(300) * unit * BigInt(i + 1)),
      hourly: BigInt(50) * unit,
    },
  };
  const span = {
    start: new Date("2027-01-04T10:00:00Z"),
    end: new Date("2027-01-06T10:00:00Z"),
    timeZone: "UTC",
    rules: r,
  };
  const booked = unitPrice(pricing, span).amount;
  const late = lateReturnPrice(pricing, span, new Date("2027-01-06T13:00:00Z")).amount;
  return { booked, late, total: booked + late };
}

describe("the example line: Mon 10:00, due Wed 10:00, back Wed 13:00", () => {
  // §4.3, the Wed 13:00 row of both tables (฿300/day, ฿50/hour).
  const table: [FullChargeRules, bigint][] = [
    [rules("periods_24h", 0, false), BigInt(90000)],
    [rules("periods_24h", 0, true), BigInt(75000)],
    [rules("periods_24h", 60, false), BigInt(90000)],
    [rules("periods_24h", 60, true), BigInt(75000)],
    [rules("calendar_days", 0, false), BigInt(90000)],
    [rules("calendar_days", 0, true), BigInt(90000)],
    [rules("calendar_days", 60, false), BigInt(90000)],
    [rules("calendar_days", 60, true), BigInt(90000)],
    // Exactly the grace (3 hours): within it, nothing more.
    [rules("periods_24h", 180, false), BigInt(60000)],
    [rules("periods_24h", 180, true), BigInt(60000)],
    // One minute short of it.
    [rules("periods_24h", 179, false), BigInt(90000)],
  ];
  for (const [r, total] of table) {
    it(`${r.dayCounting}, grace ${r.graceMinutes}, hourly ${r.lateHourly ? "on" : "off"}: ${total}`, () => {
      const example = chargeRulesExample(r, "THB");
      expect(example.total).toBe(total);
      // Never its own arithmetic: equal to the pricer's figures.
      const core = byCore(r, BigInt(100));
      expect(example.booked).toBe(core.booked);
      expect(example.late).toBe(core.late);
      expect(example.total).toBe(core.total);
    });
  }

  it("is in the shop's currency: 300 and 50 whole units at its exponent", () => {
    const thb = chargeRulesExample(rules("periods_24h", 0, true), "THB");
    expect([thb.day, thb.hour]).toEqual([BigInt(30000), BigInt(5000)]);
    const jpy = chargeRulesExample(rules("periods_24h", 0, true), "JPY");
    expect([jpy.day, jpy.hour, jpy.total]).toEqual([BigInt(300), BigInt(50), BigInt(750)]);
    expect(jpy.total).toBe(byCore(rules("periods_24h", 0, true), BigInt(1)).total);
  });
});

describe("the count of products with no hourly price", () => {
  it("counts lists with no hourly price and flat fees by the day, week or month", () => {
    expect(
      countWithoutHourly([
        { pricing_method: "tiered", price_period: null, hourly: null },
        { pricing_method: "tiered", price_period: null, hourly: "5000" },
        { pricing_method: "tiered", price_period: null, hourly: 5000 },
        { pricing_method: "per_period", price_period: "day", hourly: null },
        { pricing_method: "per_period", price_period: "week", hourly: null },
        { pricing_method: "per_period", price_period: "hour", hourly: null },
        { pricing_method: "fixed", price_period: null, hourly: null },
        { pricing_method: "free", price_period: null, hourly: null },
        { pricing_method: null, price_period: null, hourly: null },
      ]),
    ).toBe(3);
    expect(countWithoutHourly([])).toBe(0);
  });
});

describe("the card's form", () => {
  const form = (values: Record<string, string>) => (name: string) => values[name] ?? "";
  it("reads the three settings", () => {
    expect(
      readChargeRulesForm(
        form({ day_counting: "calendar_days", late_return_grace_minutes: "60", late_hourly: "on" }),
      ),
    ).toEqual({
      ok: true,
      payload: { day_counting: "calendar_days", late_return_grace_minutes: 60, late_hourly: true },
    });
    expect(
      readChargeRulesForm(form({ day_counting: "periods_24h", late_return_grace_minutes: " 0 " })),
    ).toEqual({
      ok: true,
      payload: { day_counting: "periods_24h", late_return_grace_minutes: 0, late_hourly: false },
    });
  });
  it("refuses a grace outside 0 to 1,440 and an unknown counting", () => {
    for (const grace of ["-1", "1441", "1.5", "", "abc"])
      expect(
        readChargeRulesForm(form({ day_counting: "periods_24h", late_return_grace_minutes: grace })),
      ).toEqual({ ok: false, errors: { late_return_grace_minutes: "chargeRules.errors.grace" } });
    expect(
      readChargeRulesForm(form({ day_counting: "weeks", late_return_grace_minutes: "0" })),
    ).toEqual({ ok: false, errors: { day_counting: "chargeRules.errors.dayCounting" } });
  });
});

describe("the card's history", () => {
  let id = 0;
  const row = (
    entity: string,
    action: string,
    after: Record<string, unknown>,
    at: string,
    actor: string | null = "u1",
  ): AuditRow => ({ id: ++id, entity, entity_id: "t", action, actor, before: null, after, at });

  it("words each change to the three settings, newest first, and nothing else", () => {
    const changes = chargeRulesHistory([
      row("tenants", "update", { late_return_grace_minutes: 60 }, "2026-12-08T01:00:00Z"),
      row("tenants", "update", { time_step_minutes: 30 }, "2026-12-08T02:00:00Z"),
      row("pricing_settings", "update", { day_counting: "calendar_days" }, "2026-12-08T03:00:00Z"),
      row(
        "pricing_settings",
        "update",
        { late_hourly: true, swap_default: "manual" },
        "2026-12-08T04:00:00Z",
        null,
      ),
      row("tenants", "update", { no_show_wait_minutes: 30 }, "2026-12-08T05:00:00Z"),
    ]);
    expect(changes).toEqual([
      { at: "2026-12-08T04:00:00Z", actor: null, kind: "lateHourly", on: true },
      { at: "2026-12-08T03:00:00Z", actor: "u1", kind: "dayCounting", value: "calendar_days" },
      { at: "2026-12-08T01:00:00Z", actor: "u1", kind: "grace", minutes: 60 },
    ]);
  });

  it("a shop's first pricing save names only what differs from the defaults", () => {
    expect(
      chargeRulesHistory([
        row(
          "pricing_settings",
          "insert",
          { day_counting: "periods_24h", late_hourly: false, swap_default: "remainder" },
          "2026-12-08T01:00:00Z",
        ),
      ]),
    ).toEqual([]);
    expect(
      chargeRulesHistory([
        row(
          "pricing_settings",
          "insert",
          { day_counting: "calendar_days", late_hourly: false },
          "2026-12-08T01:00:00Z",
        ),
      ]),
    ).toEqual([
      { at: "2026-12-08T01:00:00Z", actor: "u1", kind: "dayCounting", value: "calendar_days" },
    ]);
  });

  it("keeps the latest few", () => {
    const rows = Array.from({ length: 12 }, (_, k) =>
      row("tenants", "update", { late_return_grace_minutes: k }, `2026-12-08T${String(k).padStart(2, "0")}:00:00Z`),
    );
    const changes = chargeRulesHistory(rows, 5);
    expect(changes).toHaveLength(5);
    expect(changes[0]).toMatchObject({ kind: "grace", minutes: 11 });
  });
});
