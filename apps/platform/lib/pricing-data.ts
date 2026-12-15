import "server-only";
import { createClient } from "@mango/db/platform-server";
import { exactAuditRows, type AuditRow } from "./history";
import type { ListKind, ProductType, SavedList } from "./pricing-form";
import type { PricingInputs } from "./pricing-inputs";
import type { SharedList, TaxProfile } from "./pricing-preview";
import type { DaySource } from "@mango/core/price-list";
import { atMostOne } from "@mango/db/rows";
import { allPages } from "@mango/db/paged";
import { readShopChargeRules, type RulesDb } from "@mango/booking/charge-rules";
import type { FullChargeRules } from "@mango/core/rental-days";

/**
 * Reads for the Pricing tab, the price lists screen and the Products list's
 * price column (docs/products-redesign.md §9.12). Everything runs as the
 * signed-in person, so row-level security decides: owners, managers and
 * staff read prices; a mechanic or a driver gets no row at all.
 *
 * Prices come from platform.pricing_inputs(), the one read that feeds
 * quote(). The editor also needs a few things that read doesn't carry (how
 * each day of a list got its value, which tax choice a product has, the
 * shop's lists and tax profiles): those are read from the tables directly,
 * which the same row-level security guards. Nothing here writes.
 *
 * Amounts read from a table are cast to text in the query (`value::text`),
 * as pricing_inputs() sends them: a string of digits, never a JSON number,
 * so nothing is lost at any size. A list's days are read with their list
 * (an embedded read), so the API's row limit can never drop a day.
 */

/** The rows quote() is fed for these products. */
export async function getPricingInputs(
  tenantId: string,
  productIds: string[],
): Promise<PricingInputs> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("pricing_inputs", {
    p_tenant_id: tenantId,
    p_product_ids: productIds,
  });
  if (error) throw error;
  return data as unknown as PricingInputs;
}

/**
 * True once the shop's currency is fixed (platform.currency_locked): it has
 * a price, a price list, pricing settings or a vehicle's costs. Until then
 * the first pricing save of any kind fixes it, and each screen asks first.
 */
export async function getCurrencyLocked(tenantId: string): Promise<boolean> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("currency_locked", {
    p_tenant_id: tenantId,
  });
  if (error) throw error;
  return data === true;
}

export type ListSummary = SharedList & {
  /** How many products are priced from it. */
  products: { id: string; name: string }[];
  updated_at: string;
};

/**
 * The shop's shared price lists, with their days and the products on each.
 * Both are read with their list (embedded reads), so the API's row limit
 * can cut neither a list's days nor the names under it, however many
 * products the shop prices.
 */
export async function getSharedLists(tenantId: string): Promise<ListSummary[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("price_templates")
    .select(
      "id, name, kind, hourly::text, updated_at, price_template_days(day, value::text), product_pricing(products!inner(id, name))",
    )
    .eq("tenant_id", tenantId)
    .is("product_id", null)
    .order("name");
  if (error) throw error;
  return data.map((list) => ({
    id: list.id,
    name: list.name,
    kind: list.kind as ListKind,
    hourly: list.hourly,
    updated_at: list.updated_at,
    days: [...list.price_template_days]
      .sort((a, b) => a.day - b.day)
      .map((d) => d.value),
    products: list.product_pricing
      .map((u) => {
        const product = u.products as unknown as { id: string; name: string };
        return { id: product.id, name: product.name };
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
  }));
}

/** One shared list with how each day got its value, for its editor. */
export async function getSharedList(tenantId: string, id: string) {
  const supabase = await createClient();
  const { data, error } = await atMostOne(
    supabase
      .from("price_templates")
      .select(
        "id, name, kind, hourly::text, price_template_days(day, value::text, source)",
      )
      .eq("tenant_id", tenantId)
      .eq("id", id)
      .is("product_id", null),
  );
  if (error) throw error;
  if (!data) return null;
  return {
    id: data.id,
    name: data.name,
    kind: data.kind as ListKind,
    hourly: data.hourly,
    days: [...data.price_template_days]
      .sort((a, b) => a.day - b.day)
      .map((d) => ({
        day: d.day,
        value: d.value,
        source: d.source as DaySource,
      })),
  };
}

/** The shop's tax profiles in use (not archived). */
export async function getTaxProfiles(tenantId: string): Promise<TaxProfile[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("tax_profiles")
    .select("id, name, rate_bp")
    .eq("tenant_id", tenantId)
    .is("archived_at", null)
    .order("name");
  if (error) throw error;
  return data;
}

/** What the editor needs of one product beyond pricing_inputs(). */
export async function getProductPricingExtras(
  tenantId: string,
  productId: string,
): Promise<{
  type: ProductType;
  tax_profile_id: string | null;
  taxable: boolean;
  /** Its own list's days, with how each got its value. */
  ownDays: { day: number; value: string; source: DaySource }[];
  /** Its own list as it is saved. Null: it has none. */
  ownList: SavedList | null;
}> {
  const supabase = await createClient();
  const [pricing, own] = await Promise.all([
    atMostOne(
      supabase
        .from("product_pricing")
        .select("product_type, taxable, tax_profile_id")
        .eq("tenant_id", tenantId)
        .eq("product_id", productId),
    ),
    atMostOne(
      supabase
        .from("price_templates")
        .select(
          "id, hourly::text, price_template_days(day, value::text, source)",
        )
        .eq("tenant_id", tenantId)
        .eq("product_id", productId),
    ),
  ]);
  if (pricing.error) throw pricing.error;
  if (own.error) throw own.error;
  const ownDays = [...(own.data?.price_template_days ?? [])]
    .sort((a, b) => a.day - b.day)
    .map((d) => ({
      day: d.day,
      value: d.value,
      source: d.source as DaySource,
    }));
  return {
    type: (pricing.data?.product_type ?? "vehicle") as ProductType,
    taxable: pricing.data?.taxable ?? true,
    tax_profile_id: pricing.data?.tax_profile_id ?? null,
    ownDays,
    ownList: own.data ? { hourly: own.data.hourly, days: ownDays } : null,
  };
}

// before and after as text, parsed by exactAuditRows: an amount of any size
// reaches the History as its digits, never as a rounded JSON number.
const auditColumns =
  "id, entity, entity_id, action, actor, before::text, after::text, at";

/**
 * The audit rows behind a product's price lines (owners and managers, by
 * the audit log's RLS): its own lists' rows, ever, and every change to a
 * shared list that named it. Its pricing row and pricing_change come with
 * the product's own rows (getProductHistory).
 */
export async function getPricingAudit(
  tenantId: string,
  productId: string,
  limit: number,
): Promise<AuditRow[]> {
  const supabase = await createClient();
  const [own, shared] = await Promise.all([
    supabase
      .from("audit_events")
      .select(auditColumns)
      .eq("tenant_id", tenantId)
      .eq("entity", "price_templates")
      .eq("action", "insert")
      .eq("after->>product_id", productId),
    supabase
      .from("audit_events")
      .select(auditColumns)
      .eq("tenant_id", tenantId)
      .eq("entity", "price_templates")
      .eq("action", "template_change")
      .filter("after->products", "cs", JSON.stringify([productId]))
      .order("at", { ascending: false })
      .limit(limit),
  ]);
  if (own.error) throw own.error;
  if (shared.error) throw shared.error;
  const ownIds = own.data.map((row) => row.entity_id);
  const ownRows =
    ownIds.length === 0
      ? { data: [], error: null }
      : await supabase
          .from("audit_events")
          .select(auditColumns)
          .eq("tenant_id", tenantId)
          .eq("entity", "price_templates")
          .in("entity_id", ownIds)
          .neq("action", "insert")
          .order("at", { ascending: false })
          .limit(limit);
  if (ownRows.error) throw ownRows.error;
  const seen = new Set<number>();
  return exactAuditRows(
    [...own.data, ...ownRows.data, ...shared.data].filter((row) => {
      if (seen.has(row.id)) return false;
      seen.add(row.id);
      return true;
    }),
  );
}

/**
 * The shop's season audit rows (row by row, and price_rule_change), oldest
 * first: lib/season-history.ts replays each season's saves and words what
 * each did to one product. Owners and managers, by the audit log's RLS.
 *
 * Every row, page by page (issue 229; Mark, 15 Dec 2026: no cap): the
 * replay starts from each season's first save, so the newest are never
 * left out. It is the whole shop's season history, whatever product asks.
 */
export async function getSeasonAudit(tenantId: string): Promise<AuditRow[]> {
  const supabase = await createClient();
  const data = await allPages(
    (from, to) =>
      supabase
        .from("audit_events")
        .select(auditColumns, { count: "exact" })
        .eq("tenant_id", tenantId)
        .eq("entity", "price_rules")
        .order("at")
        .order("id")
        .range(from, to),
    { key: (row) => String(row.id) },
  );
  return exactAuditRows(data);
}

/** Names and kinds of the shop's lists, shared and own, for History lines. */
export async function getTemplateNames(tenantId: string) {
  const supabase = await createClient();
  // Page by page (issue 229): a shop's lists can pass 1,000.
  const data = await allPages(
    (from, to) =>
      supabase
        .from("price_templates")
        .select("id, name, kind", { count: "exact" })
        .eq("tenant_id", tenantId)
        .order("id")
        .range(from, to),
    { key: (t) => t.id },
  );
  return new Map(
    data.map((t) => [t.id, { name: t.name, kind: t.kind as ListKind }]),
  );
}

/** Every tax profile's name, archived ones too, for History lines. */
export async function getTaxProfileNames(tenantId: string) {
  const supabase = await createClient();
  // Page by page (issue 229).
  const data = await allPages(
    (from, to) =>
      supabase
        .from("tax_profiles")
        .select("id, name", { count: "exact" })
        .eq("tenant_id", tenantId)
        .order("name")
        .order("id")
        .range(from, to),
    { key: (p) => p.id },
  );
  return new Map(data.map((p) => [p.id, p.name]));
}

/**
 * The shop's charge rules now (day counting, hourly late charging, the
 * grace), as a new booking would take them: what Check a price prices a
 * sample with (charge-rules-plan §2.2).
 */
export async function getShopChargeRules(tenantId: string): Promise<FullChargeRules> {
  const supabase = await createClient();
  return readShopChargeRules(supabase as unknown as RulesDb, tenantId);
}
