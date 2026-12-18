import "server-only";
import { createClient } from "@mango/db/platform-server";
import type { CouponRecord } from "./coupon-form";
import { readCouponsById, type CouponListDb } from "./coupons";
import { exactAuditRows, type AuditRow } from "./history";
import { allPages, keysetPages } from "@mango/db/paged";
import { byNameThenId } from "./row-order";
import { atMostOne } from "@mango/db/rows";

/**
 * Reads for Settings › Coupons (Phase 2 stage 9). Everything runs as the
 * signed-in member, so row-level security decides: owners, managers and
 * staff read coupons (the page itself is for owners and managers). Nothing
 * here writes: platform.save_coupon() is the only writer.
 *
 * Amounts are cast to text in the query, as coupon_inputs() sends them.
 */

// A coupon's products are read on their own, never embedded: the API cuts
// an embedded list at 1,000 too, with no error (issue 229).
const couponColumns =
  "id, code, name, currency, kind, percent_bp, amount::text, all_products, valid_from, valid_to, pickup_from, pickup_to, min_days, min_spend::text, max_uses, max_uses_per_customer, channels, with_returning_discount, with_season_discount, active, archived_at";

type Read = Omit<CouponRecord, "product_ids">;

const record = (row: Read, productIds: string[]): CouponRecord => ({
  ...row,
  product_ids: [...productIds].sort(),
});

/**
 * The shop's coupons: live ones by code, then the archived, newest first.
 * Page by page, coupons and their products both (issue 229): a list to read,
 * not to save from (each coupon's form reads it again, getCoupon()).
 */
export async function getCoupons(tenantId: string): Promise<CouponRecord[]> {
  const supabase = await createClient();
  const [coupons, links] = await Promise.all([
    allPages(
      (from, to) =>
        supabase
          .from("coupons")
          .select(couponColumns, { count: "exact" })
          .eq("tenant_id", tenantId)
          .order("code")
          .order("id")
          .range(from, to),
      { key: (c) => (c as unknown as Read).id },
    ),
    allPages(
      (from, to) =>
        supabase
          .from("coupon_products")
          .select("coupon_id, product_id", { count: "exact" })
          .eq("tenant_id", tenantId)
          .order("coupon_id")
          .order("product_id")
          .range(from, to),
      { key: (l) => `${l.coupon_id}:${l.product_id}` },
    ),
  ]);
  const productsOf = new Map<string, string[]>();
  for (const link of links)
    productsOf.set(link.coupon_id, [...(productsOf.get(link.coupon_id) ?? []), link.product_id]);
  const rows = (coupons as unknown as Read[]).map((c) => record(c, productsOf.get(c.id) ?? []));
  const live = rows.filter((r) => r.archived_at === null);
  const archived = rows
    .filter((r) => r.archived_at !== null)
    .sort((a, b) => b.archived_at!.localeCompare(a.archived_at!));
  return [...live, ...archived];
}

/**
 * One coupon with its products, for its form. The products are read by key,
 * to the end (issue 229): the form saves them back, so a read that stopped
 * early throws rather than saving fewer.
 */
export async function getCoupon(
  tenantId: string,
  id: string,
): Promise<CouponRecord | null> {
  const supabase = await createClient();
  const [{ data, error }, links] = await Promise.all([
    atMostOne(
      supabase
        .from("coupons")
        .select(couponColumns)
        .eq("tenant_id", tenantId)
        .eq("id", id),
    ),
    keysetPages((after, size) => {
      const page = supabase
        .from("coupon_products")
        .select("id:product_id", { count: "exact" })
        .eq("tenant_id", tenantId)
        .eq("coupon_id", id)
        .order("product_id")
        .limit(size);
      return after === null ? page : page.gt("product_id", after);
    }),
  ]);
  if (error) throw error;
  return data
    ? record(
        data as unknown as Read,
        links.map((l) => l.id),
      )
    : null;
}

/**
 * Each coupon's uses, from coupon_inputs_by_id().uses.total: the database's
 * own count, which leaves out a hold that has run out and not been swept.
 * Never a count of coupon_redemptions here, which would include those.
 *
 * One call for the whole list, by id: an archived coupon whose code a newer
 * coupon has taken is found by its own id, with its own uses.
 */
export async function getCouponUses(
  tenantId: string,
  couponIds: readonly string[],
): Promise<Map<string, number>> {
  const supabase = (await createClient()) as unknown as CouponListDb;
  const read = await readCouponsById(supabase, tenantId, couponIds);
  return new Map(
    [...read].map(([id, inputs]) => [id, inputs.uses?.total ?? 0] as const),
  );
}

/** The live coupon that has this code (stored form), for "code_taken". */
export async function getLiveCouponByCode(
  tenantId: string,
  code: string,
): Promise<{ id: string; code: string; name: string } | null> {
  const supabase = await createClient();
  const { data, error } = await atMostOne(
    supabase
      .from("coupons")
      .select("id, code, name")
      .eq("tenant_id", tenantId)
      .eq("code", code)
      .is("archived_at", null),
  );
  if (error) throw error;
  return data;
}

/**
 * Products a coupon can be for, with their type, for the form and History,
 * by name. By key, to the end (issue 229): the form is drawn from it.
 */
export async function getCouponProducts(
  tenantId: string,
): Promise<{ id: string; name: string; type: string; retired: boolean }[]> {
  const supabase = await createClient();
  const rows = await keysetPages((after, size) => {
    const page = supabase
      .from("products")
      .select("id, name, type, retired_at", { count: "exact" })
      .eq("tenant_id", tenantId)
      .order("id")
      .limit(size);
    return after === null ? page : page.gt("id", after);
  });
  return rows.sort(byNameThenId).map((p) => ({
    id: p.id,
    name: p.name,
    type: p.type,
    retired: p.retired_at !== null,
  }));
}

const auditColumns =
  "id, entity, entity_id, action, actor, before::text, after::text, at";

/**
 * The audit rows of the shop's coupons (owners and managers, by RLS), or of
 * one coupon: the row events and the `coupon_change` events of its product
 * links. Every row, page by page, newest first (issue 251: it stopped at the
 * newest 2,000); lib/coupon-history.ts sorts and replays them. A History
 * shows its newest lines (CouponHistory's `limit`), drawn from the whole
 * history. For display only, so by offset (allPages()), with a row read
 * twice dropped by its id.
 */
export async function getCouponAudit(
  tenantId: string,
  couponId?: string,
): Promise<AuditRow[]> {
  const supabase = await createClient();
  // Page by page: the API answers at most 1,000 rows (issue 221).
  const rows = await allPages(
    (from, to) => {
      let query = supabase
        .from("audit_events")
        .select(auditColumns, { count: "exact" })
        .eq("tenant_id", tenantId)
        .eq("entity", "coupons");
      if (couponId) query = query.eq("entity_id", couponId);
      return query
        .order("at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to);
    },
    { key: (row) => String(row.id) },
  );
  return exactAuditRows(rows);
}
