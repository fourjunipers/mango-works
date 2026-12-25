import "server-only";
import { createClient } from "@mango/db/platform-server";
import type { OrderListAnswer } from "./order-list";

/**
 * The Orders list as the signed-in member sees it (platform.order_list,
 * migration 20261204000100): owners, managers and staff. Anyone else (a
 * driver opening the Orders tab) is answered not_allowed, returned rather
 * than thrown so the page can say so. No phone, email or LINE comes back:
 * a phone is only matched.
 */
export async function getOrderList(
  tenantId: string,
  filters: Record<string, unknown>,
): Promise<OrderListAnswer | { ok: false; reason: string }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("order_list", {
    p_tenant_id: tenantId,
    p_filters: filters as never,
  });
  if (error) {
    // invalid_request: the page builds only what the read takes; a filter it
    // refuses anyway is answered as nothing found, not a crash.
    if (error.code === "22023") return { ok: false, reason: "invalid_request" };
    throw error;
  }
  return data as unknown as OrderListAnswer | { ok: false; reason: string };
}

/**
 * How many unpaid bookings the booking page holds while it takes no more
 * because of them; null as long as it does (platform.booking_page_full()).
 */
export async function getBookingPageFull(tenantId: string): Promise<number | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("booking_page_full", { p_tenant_id: tenantId });
  if (error) throw error;
  return data;
}

/** The shop's places, for the place filter (the default first). */
export async function getPlaces(
  tenantId: string,
): Promise<{ id: string; name: string }[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("locations")
    .select("id, name, is_default")
    .eq("tenant_id", tenantId)
    .order("is_default", { ascending: false })
    .order("name");
  if (error) throw error;
  return data.map(({ id, name }) => ({ id, name }));
}
