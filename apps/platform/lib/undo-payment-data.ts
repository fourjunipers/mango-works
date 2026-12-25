import "server-only";
import { createClient } from "@mango/db/platform-server";
import { undoableFrom, type Undoable } from "./undo-payment";

/**
 * What "Undo" is offered on, as the database judges it now; it judges again
 * at the press. The page stands without it: an error offers nothing.
 */
export async function readUndoable(tenantId: string, orderId: string): Promise<Undoable[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("undoable_payments", {
    p_tenant_id: tenantId,
    p_order_id: orderId,
  });
  if (error) {
    console.error("undoable payments not read", error.code ?? "");
    return [];
  }
  return undoableFrom(data);
}
