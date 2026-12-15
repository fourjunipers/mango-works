import "server-only";
import { createClient } from "@mango/db/platform-server";
import { allPages } from "@mango/db/paged";
import { exactAuditRows, type AuditRowText } from "./history";
import {
  chargeRulesHistory,
  countWithoutHourly,
  type ChargeRuleChange,
  type PricingRowForCount,
} from "./charge-rules-card";

/**
 * The Charge rules card's reads (charge rules CR4), as the signed-in person
 * under row-level security (the card is on a settings page: owners and
 * managers). Nothing here writes.
 */

/**
 * How many of the shop's products a late return charges the full day even
 * with hourly late charging on (countWithoutHourly()): every product's
 * pricing row with its list's hourly price, read page by page so the API's
 * row limit never drops one.
 */
export async function getProductsWithoutHourly(tenantId: string): Promise<number> {
  const supabase = await createClient();
  // With the count on every page (issue 229): a page cut short is refused,
  // not taken for the last one.
  const data = await allPages(
    (from, to) =>
      supabase
        .from("product_pricing")
        .select("product_id, pricing_method, price_period, price_templates(hourly::text)", {
          count: "exact",
        })
        .eq("tenant_id", tenantId)
        .order("product_id")
        .range(from, to),
    { key: (row) => row.product_id },
  );
  const rows: PricingRowForCount[] = (
    data as unknown as {
      pricing_method: string | null;
      price_period: string | null;
      price_templates: { hourly: string | null } | null;
    }[]
  ).map((row) => ({
    pricing_method: row.pricing_method,
    price_period: row.price_period,
    hourly: row.price_templates?.hourly ?? null,
  }));
  return countWithoutHourly(rows);
}

/**
 * The card's history: the shop's audit rows for its own row and its
 * pricing settings that changed one of the three settings, newest first.
 */
export async function getChargeRulesHistory(
  tenantId: string,
  limit = 10,
): Promise<ChargeRuleChange[]> {
  const supabase = await createClient();
  const columns = "id, entity, entity_id, action, actor, before::text, after::text, at";
  const read = (entity: "tenants" | "pricing_settings", key: string) =>
    supabase
      .from("audit_events")
      .select(columns)
      .eq("tenant_id", tenantId)
      .eq("entity", entity)
      .in("action", ["insert", "update"])
      .not(`after->${key}`, "is", null)
      .order("at", { ascending: false })
      .limit(limit);
  const answers = await Promise.all([
    read("tenants", "late_return_grace_minutes"),
    read("pricing_settings", "day_counting"),
    read("pricing_settings", "late_hourly"),
  ]);
  const seen = new Set<number>();
  const rows: AuditRowText[] = [];
  for (const { data, error } of answers) {
    if (error) throw error;
    for (const row of data as unknown as AuditRowText[])
      if (!seen.has(row.id)) {
        seen.add(row.id);
        rows.push(row);
      }
  }
  return chargeRulesHistory(exactAuditRows(rows), limit);
}
