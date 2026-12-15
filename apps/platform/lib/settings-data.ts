import "server-only";
import { createClient } from "@mango/db/platform-server";
import type { SeasonRow } from "./seasons";
import { allPages, keysetPages } from "@mango/db/paged";
import { atMostOne } from "@mango/db/rows";
import { byNameThenId } from "./row-order";

/**
 * Reads for Settings › Pricing and tax and Settings › Seasons (stage D6).
 * They run as the signed-in person, so row-level security decides; the
 * pages themselves are for owners and managers. The shop's settings are
 * read through pricing_inputs() (lib/pricing-data.ts), amounts as strings of
 * digits; what is read here holds no money (names, rates in basis points,
 * dates, which products). Nothing here writes.
 */

export type ProductRef = { id: string; name: string; retired: boolean };

export type TaxProfileUse = {
  id: string;
  name: string;
  rate_bp: number;
  archived: boolean;
  /** Products whose pricing names this profile, retired ones included. */
  products: ProductRef[];
};

/** Names of these products, A to Z, retired ones marked. */
async function productRefs(
  tenantId: string,
  ids: readonly string[],
): Promise<Map<string, ProductRef>> {
  const refs = new Map<string, ProductRef>();
  if (ids.length === 0) return refs;
  const supabase = await createClient();
  // In slices, so a long list never makes an address too long.
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase
      .from("products")
      .select("id, name, retired_at")
      .eq("tenant_id", tenantId)
      .in("id", ids.slice(i, i + 200));
    if (error) throw error;
    for (const p of data)
      refs.set(p.id, { id: p.id, name: p.name, retired: p.retired_at !== null });
  }
  return refs;
}

const byName = (a: ProductRef, b: ProductRef) => a.name.localeCompare(b.name);

/**
 * Products whose pricing names a tax profile, retired ones included: what
 * stops it being archived (tax_profile_in_use).
 */
export async function productsUsingProfile(
  tenantId: string,
  profileId: string,
): Promise<ProductRef[]> {
  const supabase = await createClient();
  // By key, to the end (issue 229): whether the profile may be archived is
  // judged from this list. One pricing row per product: its id is the key.
  const data = await keysetPages((after, size) => {
    const page = supabase
      .from("product_pricing")
      .select("id:product_id", { count: "exact" })
      .eq("tenant_id", tenantId)
      .eq("tax_profile_id", profileId)
      .order("product_id")
      .limit(size);
    return after === null ? page : page.gt("product_id", after);
  });
  const refs = await productRefs(
    tenantId,
    data.map((r) => r.id),
  );
  return [...refs.values()].sort(byName);
}

/** Every tax profile of the shop, archived ones too, with the products on each. */
export async function getTaxProfileUses(
  tenantId: string,
): Promise<TaxProfileUse[]> {
  const supabase = await createClient();
  // Page by page (issue 229): a list to read, not to save from.
  const [profiles, uses] = await Promise.all([
    allPages(
      (from, to) =>
        supabase
          .from("tax_profiles")
          .select("id, name, rate_bp, archived_at", { count: "exact" })
          .eq("tenant_id", tenantId)
          .order("name")
          .order("id")
          .range(from, to),
      { key: (p) => p.id },
    ),
    allPages(
      (from, to) =>
        supabase
          .from("product_pricing")
          .select("product_id, tax_profile_id", { count: "exact" })
          .eq("tenant_id", tenantId)
          .not("tax_profile_id", "is", null)
          .order("product_id")
          .range(from, to),
      { key: (u) => u.product_id },
    ),
  ]);
  const refs = await productRefs(
    tenantId,
    uses.map((u) => u.product_id),
  );
  return profiles.map((p) => ({
    id: p.id,
    name: p.name,
    rate_bp: p.rate_bp,
    archived: p.archived_at !== null,
    products: uses
      .filter((u) => u.tax_profile_id === p.id)
      .flatMap((u) => refs.get(u.product_id) ?? [])
      .sort(byName),
  }));
}

// A season's products are read on their own, never embedded: the API cuts
// an embedded list at 1,000 too, with no error (issue 229).
const seasonColumns =
  "id, name, starts_on, ends_on, repeats_yearly, adjust_bp, all_products, active";

/**
 * The shop's seasons, by first day, with the products each names. Page by
 * page, seasons and their products both (issue 229): a list to read, not to
 * save from (each season's form reads it again, getSeason()).
 */
export async function getSeasons(tenantId: string): Promise<SeasonRow[]> {
  const supabase = await createClient();
  const [seasons, links] = await Promise.all([
    allPages(
      (from, to) =>
        supabase
          .from("price_rules")
          .select(seasonColumns, { count: "exact" })
          .eq("tenant_id", tenantId)
          .order("starts_on")
          .order("name")
          .order("id")
          .range(from, to),
      { key: (s) => s.id },
    ),
    allPages(
      (from, to) =>
        supabase
          .from("price_rule_products")
          .select("rule_id, product_id", { count: "exact" })
          .eq("tenant_id", tenantId)
          .order("rule_id")
          .order("product_id")
          .range(from, to),
      { key: (l) => `${l.rule_id}:${l.product_id}` },
    ),
  ]);
  const productsOf = new Map<string, string[]>();
  for (const link of links)
    productsOf.set(link.rule_id, [...(productsOf.get(link.rule_id) ?? []), link.product_id]);
  return seasons.map((row) => ({ ...row, product_ids: productsOf.get(row.id) ?? [] }));
}

/**
 * One season, or null, with its products for its form: looked up by its id
 * (issue 229: it used to be found in getSeasons()' list, cut at 1,000). The
 * products are read by key, to the end: the form saves them back, so a read
 * that stopped early throws rather than saving fewer.
 */
export async function getSeason(
  tenantId: string,
  id: string,
): Promise<SeasonRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const supabase = await createClient();
  const [{ data, error }, links] = await Promise.all([
    atMostOne(
      supabase
        .from("price_rules")
        .select(seasonColumns)
        .eq("tenant_id", tenantId)
        .eq("id", id),
    ),
    keysetPages((after, size) => {
      const page = supabase
        .from("price_rule_products")
        .select("id:product_id", { count: "exact" })
        .eq("tenant_id", tenantId)
        .eq("rule_id", id)
        .order("product_id")
        .limit(size);
      return after === null ? page : page.gt("product_id", after);
    }),
  ]);
  if (error) throw error;
  return data ? { ...data, product_ids: links.map((l) => l.id) } : null;
}

/**
 * Products a season can name: every product of the shop, A to Z. By key,
 * to the end (issue 229): the form is drawn from it.
 */
export async function getSeasonProducts(
  tenantId: string,
): Promise<(ProductRef & { type: string })[]> {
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
