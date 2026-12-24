import "server-only";
import type { createClient } from "@mango/db/platform-server";
import { allPages } from "@mango/db/paged";
import {
  askKey,
  asksFor,
  countLines,
  linesWithNext,
  namedTwice,
  reasonsFor,
  type CountLine,
  type Dates,
  type FreeRow,
  type Keeper,
  type LineFree,
  type Reason,
} from "./free-count";

/**
 * The free count's reads (lib/free-count.ts), as the signed-in member:
 * availability() once for all lines, and only when a line is short or names
 * its bike, what keeps the bikes. Reads only, no lock. An order's number is
 * read from platform.orders, whose policy decides who sees it: someone who
 * may not read orders gets the reason without the number.
 */

type Db = Awaited<ReturnType<typeof createClient>>;

/** availability() takes 200 items a call. */
const ITEMS = 200;

export type CountAnswer = {
  /** The shop saves an order short (allow_overbooking). */
  overbooking: boolean;
  /** One per line; null: not counted (its return is before its pickup). */
  lines: (LineFree | null)[];
  /** What one more line of a model on the order would find free. */
  next: Record<string, number | null>;
};

export async function readFreeCounts(
  db: Db,
  tenantId: string,
  locationId: string,
  lines: readonly CountLine[],
  options: {
    /** The dates the next line from the search would have. */
    nextDates?: { pickupAt: string; returnAt: string };
    /** A saved order: never in its own way. */
    exceptOrderId?: string;
    /**
     * The lines are what a saved order still waits for: availability() has
     * them in its answer already, so they are put back first.
     */
    ownWaiting?: boolean;
  } = {},
): Promise<CountAnswer> {
  const all = options.nextDates
    ? linesWithNext(lines, options.nextDates)
    : { lines: [...lines], next: [] };
  const [rows, shop] = await Promise.all([
    readRows(db, tenantId, locationId, all.lines, options.ownWaiting ? lines : []),
    db.from("tenants").select("allow_overbooking").eq("id", tenantId),
  ]);
  if (shop.error) throw shop.error;
  const counts = countLines(all.lines, rows);
  const asked = lines.filter((l, i) => counts[i] && (l.unitId || counts[i].short > 0));
  const keepers = asked.length
    ? await readKeepers(db, tenantId, locationId, asked, options.exceptOrderId)
    : new Map<string, Keeper[]>();
  const found = lines.map((line, i): LineFree | null => {
    const count = counts[i];
    if (!count) return null;
    const twice = namedTwice(lines, i);
    const mine = keepers.get(line.productId) ?? [];
    const kept = line.unitId ? reasonsFor(line, mine) : [];
    // A named bike is refused when it is not free, and also when the free
    // ones are owed to an order that waits for one.
    const taken = line.unitId !== null && (twice || kept.length > 0 || count.short > 0);
    const reasons =
      kept.length > 0
        ? kept
        : count.short > 0 && !count.own
          ? reasonsFor({ ...line, unitId: null }, mine)
          : [];
    return {
      ...count,
      own: count.own || twice,
      short: taken ? line.quantity : count.short,
      taken,
      reasons,
    };
  });
  await nameOrders(db, tenantId, found);
  return {
    overbooking: shop.data[0]?.allow_overbooking ?? false,
    lines: found,
    next: Object.fromEntries(
      all.next.map((id, n) => [id, counts[lines.length + n]?.free ?? null]),
    ),
  };
}

async function readRows(
  db: Db,
  tenantId: string,
  locationId: string,
  lines: readonly CountLine[],
  waiting: readonly CountLine[],
): Promise<Map<string, FreeRow>> {
  const asks = asksFor(lines);
  const slices = Array.from({ length: Math.ceil(asks.length / ITEMS) }, (_, n) =>
    asks.slice(n * ITEMS, (n + 1) * ITEMS),
  );
  const answers = await Promise.all(
    slices.map((slice) =>
      db.rpc("availability", {
        p_tenant_id: tenantId,
        p_items: slice.map((a) => ({
          product_id: a.productId,
          location_id: locationId,
          starts_at: a.pickupAt,
          ends_at: a.returnAt,
        })),
      }),
    ),
  );
  const rows = answers.flatMap(({ data, error }) => {
    if (error) throw error;
    return data as unknown as AvailabilityRow[];
  });
  return new Map(
    asks.map((a, n) => [
      askKey(a),
      { ...rows[n], available: putBack(a, rows[n], waiting) },
    ]),
  );
}

type AvailabilityRow = FreeRow & { free: number | null; shortage_demand: number };

/** What is available once these lines, which wait for vehicles themselves, are left out. */
export function putBack(
  ask: Dates,
  row: Pick<AvailabilityRow, "available" | "free" | "shortage_demand">,
  waiting: readonly CountLine[],
): number | null {
  if (row.available === null || row.free === null) return row.available;
  const own = waiting
    .filter(
      (l) =>
        l.productId === ask.productId &&
        Date.parse(l.pickupAt) < Date.parse(ask.returnAt) &&
        Date.parse(ask.pickupAt) < Date.parse(l.returnAt),
    )
    .reduce((sum, l) => sum + l.quantity, 0);
  return Math.max(row.free - Math.max(row.shortage_demand - own, 0), 0);
}

type ReservationRow = {
  id: string;
  booking_id: string;
  product_id: string;
  state: string;
  hold_expires_at: string | null;
  starts_at: string;
  ends_at: string;
  shortage: number;
  unit_blocks: { unit_id: string }[];
};

/** What keeps the bikes of these lines' models over their dates, by model. */
async function readKeepers(
  db: Db,
  tenantId: string,
  locationId: string,
  lines: readonly CountLine[],
  exceptOrderId?: string,
): Promise<Map<string, Keeper[]>> {
  const products = [...new Set(lines.map((l) => l.productId))];
  const start = new Date(Math.min(...lines.map((l) => Date.parse(l.pickupAt)))).toISOString();
  const end = new Date(Math.max(...lines.map((l) => Date.parse(l.returnAt)))).toISOString();
  const span = `[${start},${end})`;
  const now = Date.now();
  const columns =
    "id, booking_id, product_id, state, hold_expires_at, starts_at, ends_at, shortage, unit_blocks(unit_id)";
  const byId = { key: (r: { id: string }) => r.id };
  const [meeting, late, downtime, repair] = await Promise.all([
    allPages<ReservationRow>(
      (a, b) =>
        db
          .from("reservations")
          .select(columns, { count: "exact" })
          .eq("tenant_id", tenantId)
          .eq("location_id", locationId)
          .in("product_id", products)
          .in("state", ["held", "reserved", "out"])
          .overlaps("block_period", span)
          .order("id")
          .range(a, b),
      byId,
    ),
    // Out and past its return: not free for any dates (the database's rule).
    allPages<ReservationRow>(
      (a, b) =>
        db
          .from("reservations")
          .select(columns, { count: "exact" })
          .eq("tenant_id", tenantId)
          .eq("location_id", locationId)
          .in("product_id", products)
          .eq("state", "out")
          .lt("ends_at", new Date(now).toISOString())
          .order("id")
          .range(a, b),
      byId,
    ),
    allPages<{ id: string; unit_id: string; period: unknown; unit: UnitOf }>(
      (a, b) =>
        db
          .from("unit_blocks")
          .select("id, unit_id, period, unit:units!inner(product_id, plate, label)", {
            count: "exact",
          })
          .eq("tenant_id", tenantId)
          .eq("kind", "downtime")
          .in("unit.product_id", products)
          .eq("unit.location_id", locationId)
          .eq("unit.status", "active")
          .overlaps("period", span)
          .order("id")
          .range(a, b),
      byId,
    ),
    allPages<{ id: string } & UnitOf>(
      (a, b) =>
        db
          .from("units")
          .select("id, product_id, plate, label", { count: "exact" })
          .eq("tenant_id", tenantId)
          .eq("location_id", locationId)
          .in("product_id", products)
          .eq("status", "maintenance")
          .order("id")
          .range(a, b),
      byId,
    ),
  ]);
  const out = new Map<string, Keeper[]>(products.map((id) => [id, []]));
  const lateIds = new Set(late.map((r) => r.id));
  for (const r of [...late, ...meeting.filter((m) => !lateIds.has(m.id))]) {
    if (r.booking_id === exceptOrderId) continue;
    // A hold that ran out holds nothing, swept or not.
    if (r.state === "held" && !(Date.parse(r.hold_expires_at ?? "") > now)) continue;
    const keeper = (unitId: string | null): Keeper => ({
      kind: "order",
      unitId,
      orderId: r.booking_id,
      from: r.starts_at,
      until: r.ends_at,
      late: lateIds.has(r.id),
      waiting: unitId === null,
    });
    out.get(r.product_id)?.push(
      ...r.unit_blocks.map((b) => keeper(b.unit_id)),
      ...(r.shortage > 0 ? [keeper(null)] : []),
    );
  }
  for (const b of downtime) {
    const [from, until] = rangeOf(b.period);
    out.get(b.unit.product_id)?.push({
      kind: "repair",
      unitId: b.unit_id,
      plate: b.unit.plate ?? b.unit.label,
      from,
      until,
    });
  }
  for (const u of repair)
    out.get(u.product_id)?.push({
      kind: "repair",
      unitId: u.id,
      plate: u.plate ?? u.label,
      from: null,
      until: null,
    });
  return out;
}

type UnitOf = { product_id: string; plate: string | null; label: string | null };

/** A tstzrange as the API sends it, `["2026-12-20 03:00:00+00",)`: its ends, null when open. */
export function rangeOf(period: unknown): [string | null, string | null] {
  const m = /^[[(]"?([^",]*)"?,"?([^",)\]]*)"?[)\]]$/.exec(String(period));
  // "2026-12-20 03:00:00+00": every browser reads it once it is ISO.
  const iso = (text: string | undefined) => {
    if (!text || text === "infinity" || text === "-infinity") return null;
    const at = new Date(text.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"));
    return Number.isNaN(at.getTime()) ? null : at.toISOString();
  };
  return [iso(m?.[1]), iso(m?.[2])];
}

/** The numbers of the orders named, for those who may read orders. */
async function nameOrders(db: Db, tenantId: string, lines: readonly (LineFree | null)[]) {
  const named = lines.flatMap((l) =>
    (l?.reasons ?? []).filter((r): r is Extract<Reason, { kind: "order" }> => r.kind === "order"),
  );
  const ids = [...new Set(named.map((r) => r.orderId))];
  if (ids.length === 0) return;
  const { data, error } = await db
    .from("orders")
    .select("id, number")
    .eq("tenant_id", tenantId)
    .in("id", ids);
  if (error) throw error;
  const numbers = new Map(data.map((o) => [o.id, o.number]));
  for (const r of named) r.number = numbers.get(r.orderId) ?? null;
}
