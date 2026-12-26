/**
 * The 17 price-writing functions (neon-move-plan.md §8a point 7, D5): the
 * public functions in `platform` that take a charge, a price or an amount
 * from the caller and write it. On the new stack only `platform_server`
 * (with the staff member's id as the token's `sub`) and `service_role` may
 * call them; the Neon-only step
 * supabase/neon-only/20261220000100_platform_server_grants.sql revokes them
 * from `authenticated`: the first 14, "the 14" in older comments. The two that
 * type an extra charge (20270101002950) are revoked by
 * supabase/neon-only/20270101002960_platform_staff_charge_grants.sql, and were
 * never the service role's: a charge typed by a person has their name. The
 * same goes for the pencil on a saved line (20270101004020, revoked by
 * supabase/neon-only/20270101004025_platform_saved_price_grants.sql).
 *
 * The one list (row 5.3): the app's factory (@mango/db/price-writer), its
 * callers, the database tests (through @mango/db/testing) and a check that
 * it equals the grant files' lists (price-writers.test.ts). Plain data, no
 * server-only: anything may read it.
 */
export const PRICE_WRITERS = Object.freeze([
  "create_order",
  "hold_order",
  "reserve_order",
  "save_order",
  "add_to_order",
  "change_rental_dates",
  "cancel_rental",
  "return_rental",
  "extend_rental",
  "swap_rental_unit",
  "return_early",
  "edit_return_time",
  "change_late_charge",
  "swap_order_coupon",
  "add_staff_charge",
  "add_unit_charge",
  "change_line_price",
] as const);

export type PriceWriter = (typeof PRICE_WRITERS)[number];

const NAMES: ReadonlySet<string> = new Set(PRICE_WRITERS);

export const isPriceWriter = (name: string): name is PriceWriter =>
  NAMES.has(name);
