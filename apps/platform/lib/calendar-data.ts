import "server-only";
import { createClient } from "@mango/db/platform-server";
import type { BarState, BlockKind, GanttRow, Timeline, UnassignedBar, UnitStatus } from "./gantt";

/**
 * The calendar's read (Phase 3 stage 11), as the signed-in member: stage
 * 7's platform.timeline() (every member of the shop; no customer for
 * mechanics and drivers), and the booked times of the reservations it
 * names. The read gives each block's own period, buffers included; a bar
 * shows the booking's own pickup and return, read from `reservations`
 * (every member reads them: booking_roles('read')). Nothing here writes.
 */

type TimelineAnswer =
  | {
      ok: true;
      units: {
        unit_id: string;
        product_id: string;
        product_name: string;
        product_type: string;
        plate: string | null;
        label: string | null;
        status: UnitStatus;
        location_id: string;
        blocks: {
          block_id: string;
          kind: BlockKind;
          starts_at: string;
          ends_at: string;
          note: string | null;
          reservation_id: string | null;
          order_id: string | null;
          number: number | null;
          rental_id: string | null;
          state: BarState | null;
          overdue: boolean | null;
          at_risk: string[] | null;
          customer_name?: string | null;
        }[];
      }[];
      unassigned: {
        reservation_id: string;
        order_id: string;
        number: number | null;
        rental_id: string;
        product_id: string;
        product_name: string;
        starts_at: string;
        ends_at: string;
        shortage: number;
        state: BarState;
        customer_name?: string | null;
      }[];
    }
  | { ok: false; reason: string };

export async function readTimeline(
  tenantId: string,
  from: Date,
  to: Date,
  locationId: string | null,
): Promise<Timeline | { ok: false; reason: string }> {
  const db = await createClient();
  const { data, error } = await db.rpc("timeline", {
    p_tenant_id: tenantId,
    p_from: from.toISOString(),
    p_to: to.toISOString(),
    ...(locationId ? { p_location_id: locationId } : {}),
  });
  if (error) throw error;
  const answer = data as unknown as TimelineAnswer;
  if (!answer.ok) return answer;

  const ids = [
    ...new Set(
      answer.units
        .filter((u) => u.product_type === "vehicle")
        .flatMap((u) =>
        u.blocks.flatMap((b) => (b.reservation_id ? [b.reservation_id] : [])),
      ),
    ),
  ];
  const times = new Map<string, { starts_at: string; ends_at: string }>();
  for (let i = 0; i < ids.length; i += 150) {
    const { data: rows, error: e } = await db
      .from("reservations")
      .select("id, starts_at, ends_at")
      .eq("tenant_id", tenantId)
      .in("id", ids.slice(i, i + 150));
    if (e) throw e;
    for (const r of rows ?? []) times.set(r.id, r);
  }

  // Vehicles only: a row per vehicle (plan §9). Gear goes out with its
  // vehicle and is changed on the order page.
  const vehicles = answer.units.filter((u) => u.product_type === "vehicle");
  const rows: GanttRow[] = vehicles.map((u) => ({
    unitId: u.unit_id,
    productId: u.product_id,
    productName: u.product_name,
    productType: u.product_type,
    plate: u.plate ?? u.label,
    status: u.status,
    locationId: u.location_id,
    blocks: u.blocks.map((b) => {
      const own = b.reservation_id ? times.get(b.reservation_id) : undefined;
      return {
        blockId: b.block_id,
        kind: b.kind,
        blockStart: b.starts_at,
        blockEnd: b.ends_at,
        startsAt: own?.starts_at ?? b.starts_at,
        endsAt: own?.ends_at ?? b.ends_at,
        reservationId: b.reservation_id,
        orderId: b.order_id,
        number: b.number,
        rentalId: b.rental_id,
        state: b.state,
        overdue: Boolean(b.overdue),
        atRisk: b.at_risk ?? [],
        customerName: b.customer_name ?? null,
        note: b.note,
      };
    }),
  }));
  const unassigned: UnassignedBar[] = answer.unassigned.map((u) => ({
    reservationId: u.reservation_id,
    orderId: u.order_id,
    number: u.number,
    rentalId: u.rental_id,
    productId: u.product_id,
    productName: u.product_name,
    startsAt: u.starts_at,
    endsAt: u.ends_at,
    shortage: u.shortage,
    state: u.state,
    customerName: u.customer_name ?? null,
  }));
  return { rows, unassigned };
}
