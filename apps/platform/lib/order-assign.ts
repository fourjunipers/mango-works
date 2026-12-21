/**
 * Assign or change the bike of a rental before pickup (§9 "Change
 * vehicle"; plan §3.3: assign_order_units(), the named wrapper of the
 * assign_units core; the order follow-ups after stage 9, Mark, 3 Dec 2026).
 *
 * Same product only, at the rental's place: assign_order_units() takes a
 * unit of the reservation's own product and place (any other is
 * unit_not_found), a free one only (unit_taken, said with the booking in
 * the way), never one already on this order at an overlapping or touching
 * time (unit_twice), and only while the rental is held or reserved
 * (not_assignable). It moves no money: a unit of the same product costs
 * the same, so nothing is re-priced. A change of product before pickup is
 * not offered here (Change dates and Cancel rental, or a swap once out).
 *
 * This reads what the dialog offers: the bikes of the rental's product at
 * its place that are active and free over the reservation's whole block
 * (its buffers too), and the one it has now. The database checks again
 * under its locks.
 */
import type { ChangeContext } from "./order-changes";
import { allPages } from "@mango/db/paged";

export type AssignUnit = { unitId: string; plate: string | null };

export type AssignOptions = {
  /** The bike the rental holds now; null when it is short of one. */
  current: AssignUnit | null;
  /** Free bikes of the same product at the same place, by plate. */
  units: AssignUnit[];
};

async function rows<T>(
  query: PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data ?? [];
}

/** A vehicle rental that is held or reserved: the stages it can be (re)assigned in. */
export function assignable(ctx: ChangeContext, rentalId: string) {
  const rental = ctx.rentals.find((r) => r.id === rentalId);
  if (!rental || rental.product_type !== "vehicle" || rental.parent_rental_id !== null)
    return null;
  const live = ctx.reservations.filter(
    (r) => r.rental_id === rentalId && ["held", "reserved", "out"].includes(r.state),
  );
  // One live reservation, not yet out (the core's own rule).
  if (live.length !== 1 || live[0].state === "out") return null;
  return { rental, reservation: live[0] };
}

/**
 * The product to ask for "the booking in the way" of a rental: the one its
 * live (held or reserved) reservation names now, which move_unit() changes
 * before pickup, else the rental's as booked.
 */
export function liveProductId(
  ctx: ChangeContext,
  rental: { id: string; product_id: string },
): string {
  const live = ctx.reservations.find(
    (r) => r.rental_id === rental.id && ["held", "reserved"].includes(r.state),
  );
  return live?.product_id ?? rental.product_id;
}

export async function assignOptionsFor(
  ctx: ChangeContext,
  rentalId: string,
): Promise<({ ok: true } & AssignOptions) | { ok: false; reason: string }> {
  const found = assignable(ctx, rentalId);
  if (!found) return { ok: false, reason: "not_assignable" };
  const { reservation } = found;
  const [blocked, own] = await Promise.all([
    rows<{ block_period: unknown }>(
      ctx.db
        .from("reservations")
        .select("block_period")
        .eq("tenant_id", ctx.tenantId)
        .eq("id", reservation.id),
    ),
    rows<{ unit_id: string }>(
      ctx.db
        .from("unit_blocks")
        .select("unit_id")
        .eq("tenant_id", ctx.tenantId)
        .eq("reservation_id", reservation.id),
    ),
  ]);
  // A tstzrange, which the API sends as its text ("[from,to)").
  const period = blocked[0]?.block_period;
  if (typeof period !== "string") return { ok: false, reason: "not_assignable" };
  // Page by page, and the blocks filtered on the server by their unit's
  // product, place and status: a product can have more than the API's 1,000
  // rows at one place, and its unit ids would not fit in one address
  // (issue 134).
  const units = await allPages<{ id: string; plate: string | null; label: string | null }>(
    (from, to) =>
      ctx.db
        .from("units")
        .select("id, plate, label", { count: "exact" })
        .eq("tenant_id", ctx.tenantId)
        .eq("product_id", reservation.product_id)
        .eq("location_id", reservation.location_id)
        .eq("status", "active")
        .order("id")
        .range(from, to),
    // A bike listed twice would be offered twice.
    { key: (u) => u.id },
  );
  const holding = new Set(own.map((b) => b.unit_id));
  const candidates = units.filter((u) => !holding.has(u.id));
  // Any block over the reservation's block (another booking, downtime, or
  // this order's other rentals) makes a bike busy; its own blocks do not.
  const busy =
    candidates.length === 0
      ? []
      : await allPages<{ unit_id: string }>((from, to) =>
          ctx.db
            .from("unit_blocks")
            .select("unit_id, unit:units!inner(product_id, location_id, status)", {
              count: "exact",
            })
            .eq("tenant_id", ctx.tenantId)
            .eq("unit.product_id", reservation.product_id)
            .eq("unit.location_id", reservation.location_id)
            .eq("unit.status", "active")
            .overlaps("period", period)
            .order("id")
            .range(from, to),
        );
  const taken = new Set(busy.map((b) => b.unit_id));
  const plate = (u: { plate: string | null; label: string | null }) => u.plate ?? u.label;
  const now = units.find((u) => holding.has(u.id));
  return {
    ok: true,
    current: now ? { unitId: now.id, plate: plate(now) } : null,
    units: candidates
      .filter((u) => !taken.has(u.id))
      .map((u) => ({ unitId: u.id, plate: plate(u) }))
      .sort((a, b) => (a.plate ?? "").localeCompare(b.plate ?? "")),
  };
}
