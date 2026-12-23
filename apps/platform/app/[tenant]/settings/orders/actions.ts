"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/action-form";
import { canBooking } from "@/lib/booking-permissions";
import { mustSignInAgain } from "@/lib/fresh-session";
import {
  saveOrderSettings,
  saveStaffPermissions,
  type OrderSettingsDb,
} from "@/lib/order-settings-save";
import { requireMembership } from "@/lib/session";
import { createClient } from "@mango/db/platform-server";

/**
 * Settings › Orders (Phase 3 stage 10): one action per panel. The role
 * check here only spares a round trip; save_order_settings() and
 * save_staff_permissions() refuse anyone but an owner or a manager
 * themselves (42501). The shop is the signed-in member's own, never one
 * the browser names.
 */
async function member(formData: FormData) {
  const slug = String(formData.get("slug") ?? "");
  const { membership } = await requireMembership(slug);
  return { slug, membership };
}

const getter = (formData: FormData) => (name: string) =>
  String(formData.get(name) ?? "");

/** Every screen that reads an order setting shows the saved value next. */
function revalidateOrderScreens(slug: string) {
  revalidatePath(`/${slug}`, "layout");
}

export async function saveOrderSettingsAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const { slug, membership } = await member(formData);
  if (!canBooking(membership.role, "order_settings"))
    return { errors: { form: "errors.ownerOrManager" } };
  const answer = await saveOrderSettings(
    (await createClient()) as unknown as OrderSettingsDb,
    membership.tenant.id,
    getter(formData),
  );
  if (!answer.ok) return { errors: answer.errors };
  revalidateOrderScreens(slug);
  return { ok: true };
}

/** Changes what staff may do, so it asks for a fresh session before any database call. */
export async function saveStaffPermissionsAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const signIn = await mustSignInAgain();
  if (signIn)
    return {
      errors: {
        form:
          signIn === "unavailable" ? "errors.saveFailed" : "errors.signInAgain",
      },
    };
  const { slug, membership } = await member(formData);
  if (!canBooking(membership.role, "order_settings"))
    return { errors: { form: "errors.ownerOrManager" } };
  const answer = await saveStaffPermissions(
    (await createClient()) as unknown as OrderSettingsDb,
    membership.tenant.id,
    getter(formData),
  );
  if (!answer.ok) return { errors: answer.errors };
  revalidateOrderScreens(slug);
  return { ok: true };
}
