"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/action-form";
import { canBooking } from "@/lib/booking-permissions";
import { saveChargeRules, type ChargeRulesDb } from "@/lib/charge-rules-save";
import { requireMembership } from "@/lib/session";
import { createClient } from "@mango/db/platform-server";

/**
 * The Charge rules card's Save (charge rules CR4). The role check here only
 * spares a round trip: save_order_settings() refuses anyone but an owner or
 * a manager itself (42501). The shop is the signed-in member's own.
 */
export async function saveChargeRulesAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const slug = String(formData.get("slug") ?? "");
  const { membership } = await requireMembership(slug);
  if (!canBooking(membership.role, "order_settings"))
    return { errors: { form: "chargeRules.errors.ownerOrManager" } };
  const answer = await saveChargeRules(
    (await createClient()) as unknown as ChargeRulesDb,
    membership.tenant.id,
    (name) => String(formData.get(name) ?? ""),
  );
  if (!answer.ok) return { errors: answer.errors };
  // New bookings, quotes and Check a price read the rules: show them next.
  revalidatePath(`/${slug}`, "layout");
  return { ok: true };
}
