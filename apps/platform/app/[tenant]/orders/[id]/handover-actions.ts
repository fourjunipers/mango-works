"use server";

import type { HandoverSetup } from "@/lib/handover-checks";
import {
  readHandoverSetup,
  readRecordSetup,
  readUnitSetup,
} from "@/lib/handover-checks-data";
import { mayCorrectReading } from "@/lib/roles";
import { requireMembership } from "@/lib/session";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * What the pickup ("reserved") and Return ("out") dialogs' readings start
 * from (check-out PR 2). The shop's distance unit is read from the shop at
 * every call: after a try_again it may be another one. Null: a malformed
 * id; an order that isn't there, and any order for a driver, has no vehicle.
 */
export async function handoverSetup(
  { slug, orderId }: { slug: string; orderId: string },
  state: "reserved" | "out",
  rentalIds: string[] | null,
): Promise<HandoverSetup | null> {
  if (
    !UUID.test(orderId) ||
    (state !== "reserved" && state !== "out") ||
    (rentalIds !== null &&
      !(Array.isArray(rentalIds) && rentalIds.every((id) => UUID.test(id))))
  )
    return null;
  const { membership } = await requireMembership(slug);
  const { id, distanceUnit } = membership.tenant;
  // Drivers hand nothing over: the answer of an order that isn't there.
  if (membership.role === "driver") return { unit: distanceUnit, vehicles: [] };
  return readHandoverSetup(id, distanceUnit, orderId, state, rentalIds);
}

/** Swap, "Going out": the vehicle chosen, and the shop's unit now. */
export async function swapOutSetup(
  slug: string,
  rentalId: string,
  unitId: string,
): Promise<HandoverSetup | null> {
  if (!UUID.test(rentalId) || !UUID.test(unitId)) return null;
  const { membership } = await requireMembership(slug);
  const { id, distanceUnit } = membership.tenant;
  if (membership.role === "driver") return { unit: distanceUnit, vehicles: [] };
  return readUnitSetup(id, distanceUnit, rentalId, unitId);
}

/** Correct reading: the record as it is, for an owner or a manager. */
export async function correctSetup(
  { slug, orderId }: { slug: string; orderId: string },
  inspectionId: string,
): Promise<HandoverSetup | null> {
  if (!UUID.test(orderId) || !UUID.test(inspectionId)) return null;
  const { membership } = await requireMembership(slug);
  const { id, distanceUnit } = membership.tenant;
  if (!mayCorrectReading(membership.role)) return { unit: distanceUnit, vehicles: [] };
  return readRecordSetup(id, distanceUnit, orderId, inspectionId);
}
