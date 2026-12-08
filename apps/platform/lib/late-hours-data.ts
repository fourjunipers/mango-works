import "server-only";
import { createClient } from "@mango/db/platform-server";
import { lateHoursOfSnapshot } from "./late-hours";
import type { OrderViewRead } from "./order-view-read";

/**
 * The order page's late-hours words (charge rules CR4): order_view() gives
 * a line's periods but not its priced pieces, so the lines of the order's
 * late charges are read with their snapshots (order_lines, under the same
 * row-level security as the charges: owners, managers and staff; anyone
 * else reads no row, and the page shows the lines without the words), and
 * each line that charged a part-day by the hour gets `late_hours`.
 */
export async function withLateHours(
  tenantId: string,
  read: OrderViewRead,
): Promise<OrderViewRead> {
  const lateCharges = read.charges.filter((c) => c.kind === "late_return").map((c) => c.id);
  if (lateCharges.length === 0) return read;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("order_lines")
    .select("id, snapshot")
    .eq("tenant_id", tenantId)
    .eq("order_id", read.order.id)
    .in("charge_id", lateCharges);
  if (error) throw error;
  const byLine = new Map<string, NonNullable<ReturnType<typeof lateHoursOfSnapshot>>>();
  for (const row of data as { id: string; snapshot: unknown }[]) {
    const hours = lateHoursOfSnapshot(row.snapshot);
    if (hours) byLine.set(row.id, hours);
  }
  if (byLine.size === 0) return read;
  return {
    ...read,
    lines: read.lines.map((l) => (byLine.has(l.id) ? { ...l, late_hours: byLine.get(l.id) } : l)),
  };
}
