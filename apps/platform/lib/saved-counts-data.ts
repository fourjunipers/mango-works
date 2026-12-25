import "server-only";
import { createClient } from "@mango/db/platform-server";
import { reasonOfError } from "./customers";
import type { LineFree } from "./free-count";
import { readFreeCounts } from "./free-count-data";
import type { OrderViewRead } from "./order-view-read";

/**
 * The free count on a saved order (one-order-page.md, part C): of every line
 * of a draft, which holds nothing, and of the rentals an order was saved
 * short with, until each has its vehicle. Read again with every load of the
 * page. Reads only; a failed count never keeps the page from opening.
 */

export type SavedCount = {
  rentalId: string;
  /** The rental it is shown under: itself, or the vehicle an extra goes with. */
  under: string;
  /** An extra's name; null: the rental's own line, named already. */
  name: string | null;
  vehicle: boolean;
  /** How many the order still waits for; 0: a draft, which waits for none. */
  waiting: number;
  /** Null: not counted. */
  line: LineFree | null;
};

type Row = {
  rental: string;
  product_id: string;
  location_id: string;
  starts_at: string;
  ends_at: string;
  quantity: number;
};

type Db = Awaited<ReturnType<typeof createClient>>;

export async function readSavedCounts(
  tenantId: string,
  read: OrderViewRead,
  client?: Db,
): Promise<SavedCount[]> {
  const draft = read.order.status === "draft";
  if (!draft && !read.rentals.some((r) => r.shortage)) return [];
  const db = client ?? (await createClient());
  const lines = draft
    ? await draftRows(db, tenantId, read.order.id)
    : await shortRows(db, tenantId, read.order.id);
  const counts = await countsOf(db, tenantId, read.order.id, lines, !draft);
  const rentals = new Map(read.rentals.map((r) => [r.id, r]));
  return lines.flatMap((l, i): SavedCount[] => {
    const rental = rentals.get(l.rental);
    if (!rental) return [];
    return [
      {
        rentalId: l.rental,
        under: rental.parent_rental_id ?? l.rental,
        name: rental.parent_rental_id
          ? (rental.current_product_name ?? rental.product_name)
          : null,
        vehicle: rental.product_type === "vehicle",
        waiting: draft ? 0 : l.quantity,
        line: counts[i],
      },
    ];
  });
}

/** A draft's rentals, in the order Reserve would serve them. */
async function draftRows(db: Db, tenantId: string, orderId: string): Promise<Row[]> {
  const { data, error } = await db
    .from("rentals")
    .select("id, product_id, location_id, starts_at, ends_at, quantity")
    .eq("tenant_id", tenantId)
    .eq("order_id", orderId)
    .eq("status", "draft")
    .order("position");
  if (error) return failed(error);
  return data.map(({ id, ...r }) => ({ ...r, rental: id }));
}

/** What the order still waits for: its rentals' missing vehicles or pieces. */
async function shortRows(db: Db, tenantId: string, orderId: string): Promise<Row[]> {
  const { data, error } = await db
    .from("reservations")
    .select("rental_id, product_id, location_id, starts_at, ends_at, shortage")
    .eq("tenant_id", tenantId)
    .eq("booking_id", orderId)
    .in("state", ["held", "reserved"])
    .gt("shortage", 0)
    .order("starts_at")
    .order("id");
  if (error) return failed(error);
  return data.flatMap(({ rental_id, shortage, ...r }) =>
    rental_id ? [{ ...r, rental: rental_id, quantity: shortage }] : [],
  );
}

function failed(error: { code?: string; message: string }): [] {
  reasonOfError(error, "free count of an order");
  return [];
}

/** The rows' counts, one call for each place (an order has one, unless a bike was moved). */
async function countsOf(
  db: Db,
  tenantId: string,
  orderId: string,
  rows: readonly Row[],
  ownWaiting: boolean,
): Promise<(LineFree | null)[]> {
  const out: (LineFree | null)[] = rows.map(() => null);
  const places = [...new Set(rows.map((r) => r.location_id))];
  await Promise.all(
    places.map(async (place) => {
      const here = rows.map((_, i) => i).filter((i) => rows[i].location_id === place);
      try {
        const answer = await readFreeCounts(
          db,
          tenantId,
          place,
          here.map((i) => ({
            productId: rows[i].product_id,
            pickupAt: rows[i].starts_at,
            returnAt: rows[i].ends_at,
            quantity: rows[i].quantity,
            unitId: null,
          })),
          { exceptOrderId: orderId, ownWaiting },
        );
        here.forEach((i, n) => {
          out[i] = answer.lines[n];
        });
      } catch (error) {
        failed(error as { code?: string; message: string });
      }
    }),
  );
  return out;
}
