import "server-only";
import { createClient } from "@mango/db/platform-server";
import type { OverdueAlert } from "./overdue-alerts";

/**
 * The shop's late rentals, as the signed-in member sees them
 * (platform.overdue_alerts, migration 20261205000100).
 */
export async function getOverdueAlerts(
  tenantId: string,
): Promise<OverdueAlert[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("overdue_alerts", {
    p_tenant_id: tenantId,
  });
  if (error) throw error;
  return (data ?? []) as unknown as OverdueAlert[];
}
