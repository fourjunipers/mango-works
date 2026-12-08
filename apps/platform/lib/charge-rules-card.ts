/**
 * Settings › Pricing and tax, the Charge rules card (charge-rules-plan
 * §3.3, stage CR4): day counting, the grace on returns and hourly late
 * charging, saved through platform.save_order_settings() with only these
 * three keys. Pure: the reads are in lib/charge-rules-data.ts, the save in
 * lib/charge-rules-save.ts.
 *
 * The example line is priced by @mango/core's own pricer (`unitPrice()` for
 * the booking, `lateReturnPrice()` for the late return), never by sums of
 * its own, so it always says what a return would really cost.
 */
import { currencyExponent } from "@mango/core/currency";
import {
  MAX_GRACE_MINUTES,
  type DayCounting,
  type FullChargeRules,
} from "@mango/core/rental-days";
import {
  lateReturnPrice,
  unitPrice,
  type Pricing,
} from "@mango/core/rental-price";
import type { AuditRow } from "./history";

// ------------------------------------------------------------ the example

/**
 * The example's rental (§3.3 `example`, §4.3's booking): 300 a day and 50 an
 * hour in the shop's currency (whole units at its exponent: ฿300, ¥300),
 * picked up Monday 10:00, due back Wednesday 10:00, returned Wednesday
 * 13:00. Fixed dates on UTC's clock, which has no clock change, so the
 * example never depends on where the shop is.
 */
export const exampleRental = {
  pickup: new Date("2027-01-04T10:00:00Z"), // a Monday
  due: new Date("2027-01-06T10:00:00Z"),
  returned: new Date("2027-01-06T13:00:00Z"),
  timeZone: "UTC",
  day: 300,
  hour: 50,
} as const;

export type ChargeRulesExample = {
  /** One day's price, minor units. */
  day: bigint;
  /** One hour's price, minor units. */
  hour: bigint;
  /** The booking: pickup to the due time. */
  booked: bigint;
  /** What the late return adds (lateReturnPrice()). */
  late: bigint;
  /** booked + late. */
  total: bigint;
};

/** The example line's figures under these rules, in this currency. */
export function chargeRulesExample(
  rules: FullChargeRules,
  currency: string,
): ChargeRulesExample {
  const unit = BigInt(10) ** BigInt(currencyExponent(currency));
  const day = BigInt(exampleRental.day) * unit;
  const hour = BigInt(exampleRental.hour) * unit;
  const pricing: Pricing = {
    method: "tiered",
    list: {
      days: Array.from({ length: 30 }, (_, i) => day * BigInt(i + 1)),
      hourly: hour,
    },
  };
  const span = {
    start: exampleRental.pickup,
    end: exampleRental.due,
    timeZone: exampleRental.timeZone,
    rules,
  };
  const booked = unitPrice(pricing, span).amount;
  const late = lateReturnPrice(pricing, span, exampleRental.returned).amount;
  return { day, hour, booked, late, total: booked + late };
}

// ------------------------------------------------------------ the warning

/** A product's pricing row as the count reads it; `hourly` is its list's. */
export type PricingRowForCount = {
  pricing_method: string | null;
  price_period: string | null;
  hourly: string | number | null;
};

/**
 * How many products a late return charges the full day (or the full
 * period) even with hourly late charging on (§3.3 `lateHourlyNoPrice`,
 * Q4): a price list with no hourly price, and a flat fee per day, week or
 * month. A flat fee per hour already charges by the hour; a fixed price or
 * a free product is never late-charged; a product with no price can't be
 * booked.
 */
export function countWithoutHourly(rows: readonly PricingRowForCount[]): number {
  return rows.filter(
    (r) =>
      (r.pricing_method === "tiered" && (r.hourly === null || r.hourly === undefined)) ||
      (r.pricing_method === "per_period" && r.price_period !== "hour"),
  ).length;
}

// ------------------------------------------------------------ the form

export const dayCountings = ["periods_24h", "calendar_days"] as const satisfies readonly DayCounting[];

/** What the card sends to save_order_settings(): these three keys only. */
export type ChargeRulesSent = {
  day_counting: DayCounting;
  late_return_grace_minutes: number;
  late_hourly: boolean;
};

/**
 * The card's form: `get` answers a field's value ("" when missing, "on"
 * for a ticked box). Errors are "Settings.pricing" keys, by field.
 */
export function readChargeRulesForm(
  get: (name: string) => string,
):
  | { ok: true; payload: ChargeRulesSent }
  | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const counting = get("day_counting");
  if (!(dayCountings as readonly string[]).includes(counting))
    errors.day_counting = "chargeRules.errors.dayCounting";
  const graceText = get("late_return_grace_minutes").trim();
  const grace = /^\d{1,4}$/.test(graceText) ? Number(graceText) : null;
  if (grace === null || grace > MAX_GRACE_MINUTES)
    errors.late_return_grace_minutes = "chargeRules.errors.grace";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    payload: {
      day_counting: counting as DayCounting,
      late_return_grace_minutes: grace!,
      late_hourly: get("late_hourly") === "on",
    },
  };
}

// ------------------------------------------------------------ history

export type ChargeRuleChange =
  | { at: string; actor: string | null; kind: "dayCounting"; value: DayCounting }
  | { at: string; actor: string | null; kind: "grace"; minutes: number }
  | { at: string; actor: string | null; kind: "lateHourly"; on: boolean };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The card's history: each change to the three settings, from the shop's
 * audit rows (`tenants_audit` keeps the changed columns of the shop's row,
 * `pricing_settings_audit` those of its pricing settings), newest first,
 * the latest `limit`. A shop's first pricing save (an insert) names only
 * what differs from the defaults, since the rest was never changed.
 */
export function chargeRulesHistory(
  rows: readonly AuditRow[],
  limit = 10,
): ChargeRuleChange[] {
  const out: ChargeRuleChange[] = [];
  for (const row of rows) {
    if (!isRecord(row.after)) continue;
    const after = row.after;
    const insert = row.action === "insert";
    const base = { at: row.at, actor: row.actor };
    if (row.entity === "tenants" && (row.action === "update" || insert)) {
      const g = after.late_return_grace_minutes;
      if (typeof g === "number" && !(insert && g === 0))
        out.push({ ...base, kind: "grace", minutes: g });
    }
    if (row.entity === "pricing_settings" && (row.action === "update" || insert)) {
      const d = after.day_counting;
      if ((d === "periods_24h" || d === "calendar_days") && !(insert && d === "periods_24h"))
        out.push({ ...base, kind: "dayCounting", value: d });
      const h = after.late_hourly;
      if (typeof h === "boolean" && !(insert && h === false))
        out.push({ ...base, kind: "lateHourly", on: h });
    }
  }
  return out
    .map((c, i) => ({ c, i }))
    .sort((a, b) => Date.parse(b.c.at) - Date.parse(a.c.at) || b.i - a.i)
    .slice(0, limit)
    .map(({ c }) => c);
}
