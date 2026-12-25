import "server-only";
import { createClient } from "@mango/db/platform-server";
import type { CheckRecord } from "./check";

type Row = CheckRecord & { merged_into_id: string | null; anonymised_at: string | null };

/**
 * The record of the customer who signed. Merged since, it is the one they
 * became, however many merges on; null when deleted, or when it can't be
 * read.
 */
export async function readCheckRecord(tenantId: string, customerId: string): Promise<CheckRecord | null> {
  const db = await createClient();
  let id: string | null = customerId;
  for (let merges = 0; id && merges < 20; merges++) {
    const read: { data: Row[] | null; error: { code?: string } | null } = await db
      .from("customers")
      .select("id, updated_at, full_name, nationality, phone, email, local_address, merged_into_id, anonymised_at")
      .eq("tenant_id", tenantId)
      .eq("id", id);
    if (read.error || !read.data) {
      console.error("agreement check: customer not read", read.error?.code);
      return null;
    }
    const row: Row | undefined = read.data[0];
    if (!row || row.anonymised_at) return null;
    if (!row.merged_into_id) return row;
    id = row.merged_into_id;
  }
  return null;
}
