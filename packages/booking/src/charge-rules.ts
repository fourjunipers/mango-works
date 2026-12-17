/**
 * The charge rules a caller prices with (docs/platform/charge-rules-plan.md
 * §2.2, §7.1): the shop's rules for a quote or a new booking, the order's
 * (`orders.charge_rules`, fixed when the order was made) for every later
 * pricing of it. store_charges() compares each charge's snapshot rules with
 * the order's and refuses a difference (`charge_rules_changed`, §7.3).
 *
 * The stored form (`orders.charge_rules`, a snapshot's `charge_rules`) is
 * snake case: `{ version: 1, day_counting, grace_minutes, late_hourly }`.
 * Nothing here prices anything.
 */
import {
  chargeRulesOf,
  type ChargeRules,
  type DayCounting,
  type FullChargeRules,
} from "@mango/core/rental-days";
import type { Json } from "@mango/core/quote-snapshot";

/** The rules as `orders.charge_rules` and a snapshot keep them. */
export type StoredChargeRules = {
  version: 1;
  day_counting: DayCounting;
  grace_minutes: number;
  late_hourly: boolean;
};

/** The stored form read as @mango/core's rules. Absent: the default rules. */
export function rulesFromStored(
  stored: Partial<StoredChargeRules> | null | undefined,
): FullChargeRules {
  if (stored === null || stored === undefined) return chargeRulesOf(undefined);
  return chargeRulesOf({
    version: stored.version,
    dayCounting: stored.day_counting,
    graceMinutes: stored.grace_minutes,
    lateHourly: stored.late_hourly,
  } as ChargeRules);
}

/**
 * @mango/core's rules in the stored form, as orders.charge_rules and a
 * snapshot keep them: rulesFromStored() the other way round. A charge that
 * no quote() call made (an early return) carries the order's rules so.
 */
export function storedRules(rules: FullChargeRules): StoredChargeRules {
  return {
    version: 1,
    day_counting: rules.dayCounting,
    grace_minutes: rules.graceMinutes,
    late_hourly: rules.lateHourly,
  };
}

/**
 * Whether a snapshot's stored rules are these: the four keys
 * orders.charge_rules has, and nothing else.
 */
export function sameStoredRules(stored: Json | undefined, rules: StoredChargeRules): boolean {
  if (stored === null || stored === undefined || typeof stored !== "object" || Array.isArray(stored))
    return false;
  return (
    stored.version === rules.version &&
    stored.day_counting === rules.day_counting &&
    stored.grace_minutes === rules.grace_minutes &&
    stored.late_hourly === rules.late_hourly &&
    Object.keys(stored).length === 4
  );
}

type Rows = PromiseLike<{
  data: Record<string, unknown>[] | null;
  error: { message: string } | null;
}>;

/** A client that can read the two rows the shop's rules live in. */
export type RulesDb = {
  from(table: "pricing_settings" | "tenants"): {
    select(columns: string): { eq(column: string, value: string): Rows };
  };
};

/**
 * The shop's charge rules now, as a new order takes them
 * (platform_private.shop_charge_rules(), which the order's insert trigger
 * copies): day counting and hourly late charging from pricing_settings (its
 * column defaults when the shop has no row), the grace from tenants. Two
 * plain reads, no lock: the database checks the rules again when the order
 * is stored, so a change in between answers `charge_rules_changed`.
 * Readable by owners, managers and staff (and the server), who are the ones
 * who book.
 */
export async function readShopChargeRules(
  db: RulesDb,
  tenantId: string,
): Promise<FullChargeRules> {
  const [settings, tenant] = await Promise.all([
    db.from("pricing_settings").select("day_counting, late_hourly").eq("tenant_id", tenantId),
    db.from("tenants").select("late_return_grace_minutes").eq("id", tenantId),
  ]);
  if (settings.error) throw new Error(settings.error.message);
  if (tenant.error) throw new Error(tenant.error.message);
  const row = settings.data?.[0];
  const grace = tenant.data?.[0]?.late_return_grace_minutes;
  return chargeRulesOf({
    dayCounting: (row?.day_counting as DayCounting | undefined) ?? "periods_24h",
    lateHourly: (row?.late_hourly as boolean | undefined) ?? false,
    graceMinutes: typeof grace === "number" ? grace : 0,
  });
}
