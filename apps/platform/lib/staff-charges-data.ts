import "server-only";
import { createClient } from "@mango/db/platform-server";
import { keysetPages } from "@mango/db/paged";
import { exactlyOne } from "@mango/db/rows";
import { vehicleReservations } from "./handover-checks-data";
import type { OrderView } from "./order-view";
import {
  chargeBikes,
  type ChargeBike,
  type StaffChargeRow,
} from "./staff-charges";

/**
 * What the order page needs for extra charges: what was typed beside each
 * one, and the vehicles a new one can be about. Plain selects as the
 * signed-in member, so row-level security decides (owners, managers and
 * staff read platform.staff_charges). Nothing is read for an order that has
 * no such charge and no vehicle that can have gone out. One that is reserved
 * can: its pickup was undone after a swap, and the vehicle swapped away came
 * back all the same.
 */
export async function readStaffCharges(
  tenantId: string,
  order: OrderView,
): Promise<{ rows: StaffChargeRow[]; bikes: ChargeBike[] }> {
  const canHaveGoneOut = order.rentals.some((r) =>
    ["reserved", "out", "returned"].includes(r.stage),
  );
  const [rows, reservations] = await Promise.all([
    order.charges.some((c) => c.kind === "staff_charge")
      ? typedBeside(tenantId, order.id)
      : [],
    canHaveGoneOut
      ? vehicleReservations(tenantId, order.id, ["out", "returned"], null)
      : [],
  ]);
  return { rows, bikes: chargeBikes(reservations, order.rentals) };
}

async function typedBeside(
  tenantId: string,
  orderId: string,
): Promise<StaffChargeRow[]> {
  const supabase = await createClient();
  const [found, money] = await Promise.all([
    keysetPages((after, size) => {
      const page = supabase
        .from("staff_charges")
        .select(
          "id:charge_id, unit_id, reason, note, created_at, voided_at, void_reason",
          {
            count: "exact",
          },
        )
        .eq("tenant_id", tenantId)
        .eq("order_id", orderId)
        .order("charge_id")
        .limit(size);
      return after === null ? page : page.gt("charge_id", after);
    }),
    withMoney(tenantId, orderId),
  ]);
  if (found.length === 0) return [];
  const units = await keysetPages((after, size) => {
    const page = supabase
      .from("units")
      .select("id, plate, label", { count: "exact" })
      .eq("tenant_id", tenantId)
      .in("id", [...new Set(found.map((r) => r.unit_id))])
      .order("id")
      .limit(size);
    return after === null ? page : page.gt("id", after);
  });
  const plates = new Map(units.map((u) => [u.id, u.plate ?? u.label]));
  return found.map(({ id, unit_id, ...row }) => ({
    ...row,
    charge_id: id,
    plate: plates.get(unit_id) ?? null,
    has_money: money.has(id),
  }));
}

/**
 * The charges that can't be removed before money is given back: the
 * database's own answer, by the condition of the removal itself.
 */
async function withMoney(
  tenantId: string,
  orderId: string,
): Promise<Set<string>> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("staff_charges_with_money", {
    p_tenant_id: tenantId,
    p_order_id: orderId,
  });
  if (error) throw error;
  const answer = data as {
    ok: boolean;
    reason?: string;
    charge_ids?: string[];
  };
  if (!answer.ok) throw new Error(`staff_charges_with_money: ${answer.reason}`);
  return new Set(answer.charge_ids);
}

/** After how many days a settled order is archived by itself, for the Unarchive dialog. */
export async function readArchiveAfterDays(tenantId: string): Promise<number> {
  const supabase = await createClient();
  const { data, error } = await exactlyOne(
    supabase.from("tenants").select("archive_after_days").eq("id", tenantId),
  );
  if (error) throw error;
  return data.archive_after_days;
}
