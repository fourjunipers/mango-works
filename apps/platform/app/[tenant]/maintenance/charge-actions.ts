"use server";

import { createClient } from "@mango/db/platform-server";
import { orderCall, refused, type ActionResult } from "@/lib/order-calls";
import { requireMembership } from "@/lib/session";
import { chargeRequest, type TypedCharge, type UnitChargeTarget } from "@/lib/staff-charges";

/**
 * The mechanic's way to add an extra charge (20270101002950), from a
 * vehicle's card: by the vehicle alone. The answers name no order and no
 * customer, and what the browser gets back is only "saved" or why not. The
 * database checks the role.
 */

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Is the vehicle out or back, since when, and which hand-over that is. */
export async function readUnitChargeTarget(
  slug: string,
  unitId: string,
): Promise<UnitChargeTarget> {
  if (!UUID.test(unitId)) return { ok: false, reason: "not_found" };
  const { membership } = await requireMembership(slug);
  const answer = await orderCall(await createClient(), "unit_charge_target", {
    p_tenant_id: membership.tenant.id,
    p_unit_id: unitId,
  });
  if (!answer.ok) return answer;
  const { state, since, handover_id } = answer;
  return {
    ok: true,
    state: state as "out" | "returned",
    since: String(since),
    handover_id: String(handover_id),
  };
}

/** Adds the charge to the hand-over the sheet showed; another one now is handover_changed. */
export async function addUnitCharge(
  slug: string,
  typed: TypedCharge,
  handoverId: string,
): Promise<ActionResult> {
  const request = chargeRequest(typed);
  if (!request || !UUID.test(handoverId))
    return refused({ ok: false, reason: "invalid_request" });
  const { membership } = await requireMembership(slug);
  const answer = await orderCall(await createClient(), "add_unit_charge", {
    p_tenant_id: membership.tenant.id,
    p_request: { ...request, handover_id: handoverId },
  });
  return answer.ok ? { ok: true } : refused(answer);
}
