"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@mango/db/platform-server";
import { checkAndSave, type CheckAnswer } from "@/lib/agreement/check";
import { readCheckRecord } from "@/lib/agreement/check-data";
import type { DetailField } from "@/lib/agreement/details";
import { readAgreement } from "@/lib/agreement/order-data";
import { canSeeCustomers } from "@/lib/customers";
import { customerCall } from "@/lib/customers-data";
import { requireMembership } from "@/lib/session";
import { isOrderTryAgain } from "@/lib/try-again";

/**
 * Check and save's Done. The browser says which fields and which copy of the
 * record it showed; the values are read from the signed agreement here.
 */
export async function saveChecked(
  slug: string,
  agreementId: string,
  input: { save: DetailField[]; seen: string },
): Promise<CheckAnswer> {
  const { membership } = await requireMembership(slug);
  if (!canSeeCustomers(membership.role)) return { ok: false, reason: "not_allowed" };
  if (!Array.isArray(input?.save) || typeof input.seen !== "string") return { ok: false, reason: "other" };
  const tenantId = membership.tenant.id;
  const read = await readAgreement(tenantId, String(agreementId));
  if (!read.ok) return { ok: false, reason: read.reason === "not_allowed" ? "not_allowed" : "other" };
  const { agreement } = read;
  const db = await createClient();
  const answer = await checkAndSave(
    {
      customer: () => readCheckRecord(tenantId, agreement.customer_id),
      save: (changes) => customerCall(db, "save_customer", { p_tenant_id: tenantId, p_customer: changes }),
      mark: async () => {
        const { data, error } = await db.rpc(
          "mark_agreement_checked" as never,
          { p_tenant_id: tenantId, p_agreement_id: agreement.id } as never,
        );
        if (error) return { ok: false, reason: isOrderTryAgain(error) ? "try_again" : "failed" };
        return data as unknown as { ok: true } | { ok: false; reason: string };
      },
    },
    agreement,
    input,
  );
  revalidatePath(`/${slug}/orders`, "layout");
  revalidatePath(`/${slug}/customers`, "layout");
  return answer;
}
