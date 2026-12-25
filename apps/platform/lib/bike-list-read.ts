import "server-only";
import type { Json } from "@mango/db/database.types";
import type { Bike, Kept, OrderBikes } from "./bike-list";
import { refusalOfError, type Db } from "./order-calls";
import type { RefusalAnswer } from "./order-refusals";
import type { OrderViewRead } from "./order-view-read";

/**
 * platform.unit_choices() (migration 20270101003710), as the signed-in
 * member: every bike of a model at a place, free or with what keeps it. A
 * read: no lock, nothing written. What it calls free is what
 * assign_order_units() and Reserve then take
 * (tests/db/bike-list-screens.test.ts).
 */

/** A rental on an order, or a line that is not saved yet. */
export type BikeAsk =
  | { rental_id: string }
  | { product_id: string; location_id: string; starts_at: string; ends_at: string };

type Row = {
  unit_id: string;
  plate: string | null;
  label: string | null;
  current: boolean;
  free: boolean;
  kept_by?: {
    what: string;
    order_id?: string;
    number?: number;
    until?: string;
    due?: string;
  };
};

/** A reason of the database's; one not known here still says that the bike can't be had. */
function keptFrom(k: Row["kept_by"]): Kept {
  if (k?.what === "this_order") return { what: "this_order" };
  if (k?.what === "workshop") return { what: "workshop", until: k.until ?? null };
  if (k?.order_id && k.number !== undefined) {
    const order = { orderId: k.order_id, number: k.number };
    if (k.what === "late" && k.due) return { what: "late", ...order, due: k.due };
    if (k.what === "order") return { what: "order", ...order, until: k.until ?? null };
  }
  return { what: "transfer" };
}

export async function readBikes(
  db: Db,
  tenantId: string,
  ask: BikeAsk,
): Promise<{ ok: true; bikes: Bike[] } | RefusalAnswer> {
  const { data, error } = await db.rpc("unit_choices", {
    p_tenant_id: tenantId,
    p_request: ask as Json,
  });
  // Without a code it is not the database's: the connection dropped.
  if (error) return error.code ? refusalOfError(error, "unit_choices") : { ok: false, reason: "no_answer" };
  const answer = data as unknown as { ok: true; units: Row[] } | RefusalAnswer;
  if (!answer.ok) return answer;
  return {
    ok: true,
    bikes: answer.units.map((u) => ({
      unitId: u.unit_id,
      name: u.plate ?? u.label,
      current: u.current,
      free: u.free,
      kept: u.free ? null : keptFrom(u.kept_by),
    })),
  };
}

/**
 * The list for a rental on an order. The list itself has no word about the
 * rental's own bike once that is lost or sold (it is left out) or in the
 * workshop (it stays free for this rental): both are the bike's status, which
 * the order's own read has.
 */
export async function readOrderBikes(
  db: Db,
  tenantId: string,
  rental: Pick<OrderViewRead["rentals"][number], "id" | "units"> | { id: string; units?: undefined },
): Promise<({ ok: true } & OrderBikes) | RefusalAnswer> {
  const read = await readBikes(db, tenantId, { rental_id: rental.id });
  if (!read.ok) return read;
  const own = rental.units?.[0];
  const inFleet = !own || own.status === "active" || own.status === "maintenance";
  return {
    ...read,
    gone: inFleet ? null : (own.plate ?? own.label ?? ""),
    inWorkshop: own?.status === "maintenance",
    noBike: !own,
  };
}
