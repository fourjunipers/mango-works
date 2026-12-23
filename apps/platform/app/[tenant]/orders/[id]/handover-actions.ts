"use server";

import type { HandoverSetup } from "@/lib/handover-checks";
import { readHandoverSetup } from "@/lib/handover-checks-data";
import { requireMembership } from "@/lib/session";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * What the pickup ("reserved") and Return ("out") dialogs' readings start
 * from (check-out PR 2). The shop's distance unit is read from the shop at
 * every call: after a try_again it may be another one. Null: not an order.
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
  return readHandoverSetup(id, distanceUnit, orderId, state, rentalIds);
}
