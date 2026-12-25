import "server-only";
import { createClient } from "@mango/db/platform-server";
import type { CheckRecord, RecordRead } from "./check";

type Row = CheckRecord & { merged_into_id: string | null; anonymised_at: string | null };

/**
 * The record of the customer who signed. Merged since, it is the one they
 * became, however many merges on; null when deleted. A record that can't be
 * read is said as that: it is neither merged nor deleted.
 */
export async function readCheckRecord(tenantId: string, customerId: string): Promise<RecordRead> {
  try {
    return await follow(tenantId, customerId);
  } catch {
    console.error("agreement check: customer not read", "no answer");
    return { read: false };
  }
}

async function follow(tenantId: string, customerId: string): Promise<RecordRead> {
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
      return { read: false };
    }
    const row: Row | undefined = read.data[0];
    if (!row || row.anonymised_at) return { read: true, record: null };
    if (!row.merged_into_id) return { read: true, record: row };
    id = row.merged_into_id;
  }
  return { read: true, record: null };
}
