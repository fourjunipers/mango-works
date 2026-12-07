import {
  errorOfSetting,
  fieldOfSetting,
  readOrderSettingsForm,
  readStaffPermissionsForm,
  type OrderSettingsSent,
  type StaffPermissions,
} from "./order-settings";
import { isTryAgain } from "./try-again";

/**
 * Saving Settings › Orders (Phase 3 stage 10), the one caller of
 * platform.save_order_settings() (stage 8) and, beside the browser tests,
 * of platform.save_staff_permissions() (stage 2a). Each is one call that
 * saves all it is sent or nothing; the screen has a Save for each, so a
 * refusal never leaves half of one panel saved.
 *
 * The database is the judge of who may: both raise 42501 for anyone but
 * the shop's owners and managers, answered here in words. Branching is on
 * the error's code, never its message (root CLAUDE.md, the Neon move).
 * save_order_settings() has the 6-second lock timeout (it takes the shop's
 * row and its pricing settings row); 55P03 and 57014 are "try again", with
 * nothing written.
 */

type RpcError = { code?: string; message: string } | null;

export type OrderSettingsDb = {
  rpc(
    fn: "save_order_settings" | "save_staff_permissions",
    args:
      | { p_tenant_id: string; p_settings: OrderSettingsSent }
      | { p_tenant_id: string; p_permissions: StaffPermissions },
  ): PromiseLike<{ data: unknown; error: RpcError }>;
};

export type SaveAnswer =
  { ok: true } | { ok: false; errors: Record<string, string> };

/** The "Settings.orders" key for an error the database raised. */
export function orderSettingsErrorKey(error: { code?: string }): string {
  if (isTryAgain(error)) return "errors.tryAgain";
  if (error.code === "42501") return "errors.ownerOrManager";
  return "errors.saveFailed";
}

export async function saveOrderSettings(
  db: OrderSettingsDb,
  tenantId: string,
  get: (name: string) => string,
): Promise<SaveAnswer> {
  const form = readOrderSettingsForm(get);
  if (!form.ok) return form;
  const { data, error } = await db.rpc("save_order_settings", {
    p_tenant_id: tenantId,
    p_settings: form.payload,
  });
  if (error)
    return { ok: false, errors: { form: orderSettingsErrorKey(error) } };
  const answer = data as { ok: boolean; reason?: string; setting?: string };
  if (!answer?.ok) {
    // invalid_setting names the value: shown under its own box.
    const field = fieldOfSetting(answer?.setting);
    return { ok: false, errors: { [field]: errorOfSetting(field) } };
  }
  return { ok: true };
}

export async function saveStaffPermissions(
  db: OrderSettingsDb,
  tenantId: string,
  get: (name: string) => string,
): Promise<SaveAnswer> {
  const { data, error } = await db.rpc("save_staff_permissions", {
    p_tenant_id: tenantId,
    p_permissions: readStaffPermissionsForm(get),
  });
  if (error)
    return { ok: false, errors: { form: orderSettingsErrorKey(error) } };
  if (!(data as { ok?: boolean } | null)?.ok)
    return { ok: false, errors: { form: "errors.saveFailed" } };
  return { ok: true };
}
