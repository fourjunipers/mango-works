import "server-only";
import { createClient } from "@mango/db/platform-server";
import type { TodayBoard } from "./today-board";

/**
 * The Today board as the signed-in member sees it (platform.today_board,
 * migration 20261204000100): every member of the shop; no customer and no
 * money for mechanics and drivers. A shop with no default place (none yet)
 * has no board: answered null, and the Dashboard shows its other items.
 */
export async function getTodayBoard(
  tenantId: string,
): Promise<TodayBoard | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("today_board", {
    p_tenant_id: tenantId,
  });
  if (error) throw error;
  const answer = data as unknown as TodayBoard | { ok: false; reason: string };
  if (!answer.ok) {
    if (answer.reason === "not_found") return null;
    throw new Error(`today_board: ${answer.reason}`);
  }
  return answer;
}
