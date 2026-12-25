"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@mango/db/platform-server";
import type { FormState } from "@/components/action-form";
import { bookingPageConfig } from "@/lib/booking-page-config";
import { canBooking } from "@/lib/booking-permissions";
import { getOnlineBooking } from "@/lib/online-booking-data";
import { saveOnlineBooking, type OnlineBookingDb } from "@/lib/online-booking-save";
import { requireMembership } from "@/lib/session";

/**
 * Settings › Online booking: one Save. The places are the shop's as the
 * database has them now, never a list the browser sent.
 */
export async function saveOnlineBookingAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const slug = String(formData.get("slug") ?? "");
  const { membership } = await requireMembership(slug);
  if (!canBooking(membership.role, "rules")) return { errors: { form: "bookingRulesOwnerOrManager" } };
  const { locations } = await getOnlineBooking(membership.tenant.id);
  const answer = await saveOnlineBooking(
    (await createClient()) as unknown as OnlineBookingDb,
    membership.tenant.id,
    (name) => String(formData.get(name) ?? ""),
    locations,
    bookingPageConfig() !== null,
  );
  if (!answer.ok) return { errors: answer.errors };
  revalidatePath(`/${slug}/settings/online-booking`);
  return { ok: true };
}
