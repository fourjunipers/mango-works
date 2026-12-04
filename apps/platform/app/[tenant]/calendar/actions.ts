"use server";

import { readOrderView } from "@/lib/order-data";
import { orderViewFrom, type OrderViewRead } from "@/lib/order-view-read";
import type { OrderView } from "@/lib/order-view";
import { requireMembership } from "@/lib/session";

/**
 * The order a calendar drag acts on (Phase 3 stage 11), read as the order
 * page reads it (order_view() through orderViewFrom()), so the dialog the
 * drag opens is the order page's own, with the same rules, figures and
 * permissions. Owners, managers and staff; the database answers anyone
 * else not_allowed.
 */
export async function orderForChange(
  slug: string,
  orderId: string,
): Promise<
  | { ok: true; read: OrderViewRead; order: OrderView; nowIso: string }
  | { ok: false; reason: string }
> {
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) return { ok: false, reason: "not_found" };
  const { membership } = await requireMembership(slug);
  const read = await readOrderView(membership.tenant.id, orderId);
  if (!read.ok) return { ok: false, reason: read.reason };
  const now = new Date();
  return { ok: true, read, order: orderViewFrom(read, now), nowIso: now.toISOString() };
}
