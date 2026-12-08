import { readChargeRulesForm, type ChargeRulesSent } from "./charge-rules-card";
import { orderSettingsErrorKey } from "./order-settings-save";

/**
 * Saving the Charge rules card (charge rules CR4, plan §3.3): one call to
 * platform.save_order_settings() with the card's three keys only, so the
 * other order settings stay as they are. The database is the judge: it
 * refuses anyone but an owner or a manager (42501) and every value outside
 * its range (`invalid_setting`, naming it), and it audits each change.
 * Branching is on the error's code, never its message. The change applies
 * to new orders only: each order keeps the rules it was made with
 * (orders.charge_rules, plan §7.1).
 */

type RpcError = { code?: string; message: string } | null;

export type ChargeRulesDb = {
  rpc(
    fn: "save_order_settings",
    args: { p_tenant_id: string; p_settings: ChargeRulesSent },
  ): PromiseLike<{ data: unknown; error: RpcError }>;
};

export type SaveAnswer =
  { ok: true } | { ok: false; errors: Record<string, string> };

const fieldErrors: Record<string, string> = {
  day_counting: "chargeRules.errors.dayCounting",
  late_return_grace_minutes: "chargeRules.errors.grace",
};

export async function saveChargeRules(
  db: ChargeRulesDb,
  tenantId: string,
  get: (name: string) => string,
): Promise<SaveAnswer> {
  const form = readChargeRulesForm(get);
  if (!form.ok) return form;
  const { data, error } = await db.rpc("save_order_settings", {
    p_tenant_id: tenantId,
    p_settings: form.payload,
  });
  if (error)
    return {
      ok: false,
      errors: { form: `chargeRules.${orderSettingsErrorKey(error)}` },
    };
  const answer = data as { ok?: boolean; setting?: string } | null;
  if (!answer?.ok) {
    const setting = answer?.setting ?? "";
    return fieldErrors[setting]
      ? { ok: false, errors: { [setting]: fieldErrors[setting] } }
      : { ok: false, errors: { form: "chargeRules.errors.saveFailed" } };
  }
  return { ok: true };
}
