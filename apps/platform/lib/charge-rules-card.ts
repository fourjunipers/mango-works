/**
 * Settings › Pricing and tax, the Charge rules card (charge-rules-plan §3.3,
 * stage CR4). Pure: stubs until the build.
 */
import type { DayCounting, FullChargeRules } from "@mango/core/rental-days";
import type { AuditRow } from "./history";

export type ChargeRulesExample = {
  day: bigint;
  hour: bigint;
  booked: bigint;
  late: bigint;
  total: bigint;
};

export function chargeRulesExample(
  _rules: FullChargeRules,
  _currency: string,
): ChargeRulesExample {
  throw new Error("not built");
}

export type PricingRowForCount = {
  pricing_method: string | null;
  price_period: string | null;
  hourly: string | number | null;
};

export function countWithoutHourly(_rows: readonly PricingRowForCount[]): number {
  throw new Error("not built");
}

export type ChargeRulesSent = {
  day_counting: DayCounting;
  late_return_grace_minutes: number;
  late_hourly: boolean;
};

export function readChargeRulesForm(
  _get: (name: string) => string,
):
  | { ok: true; payload: ChargeRulesSent }
  | { ok: false; errors: Record<string, string> } {
  throw new Error("not built");
}

export type ChargeRuleChange =
  | { at: string; actor: string | null; kind: "dayCounting"; value: DayCounting }
  | { at: string; actor: string | null; kind: "grace"; minutes: number }
  | { at: string; actor: string | null; kind: "lateHourly"; on: boolean };

export function chargeRulesHistory(
  _rows: readonly AuditRow[],
  _limit?: number,
): ChargeRuleChange[] {
  throw new Error("not built");
}
