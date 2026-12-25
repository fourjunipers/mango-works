import "server-only";
import type { createClient } from "@mango/db/platform-server";
import { allPages } from "@mango/db/paged";
import {
  askKey,
  asksFor,
  countLines,
  linesWithNext,
  namedTwice,
  NO_GAP,
  reasonsFor,
  type CountLine,
  type Dates,
  type FreeRow,
  type Gap,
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
  const [rows, shop, models] = await Promise.all([
    readRows(db, tenantId, locationId, all.lines, options.ownWaiting ? lines : []),
    db
      .from("tenants")
      .select("allow_overbooking, buffer_before_minutes, buffer_after_minutes")
      .eq("id", tenantId),
    db
      .from("products")
      .select("id, type, buffer_before_minutes, buffer_after_minutes")
      .eq("tenant_id", tenantId)
      .in("id", [...new Set(lines.map((l) => l.productId))]),
  ]);
  if (shop.error) throw shop.error;
  if (models.error) throw models.error;
  const counts = countLines(all.lines, rows);
  const asked = lines.filter((l, i) => counts[i] && (l.unitId || counts[i].short > 0));
  const set = new Map(models.data.map((m) => [m.id, gapOf(m, shop.data[0])]));
  const widest = {
    before: Math.max(0, ...[...set.values()].map((g) => g.before)),
    after: Math.max(0, ...[...set.values()].map((g) => g.after)),
  };
  const [keepers, binds] = asked.length
    ? await Promise.all([
        readKeepers(db, tenantId, locationId, asked, widest, options.exceptOrderId),
        widest.before + widest.after > 0 && gapBindsStaff(db, tenantId, locationId, asked[0]),
      ])
    : [new Map<string, Keeper[]>(), false];
  const found = lines.map((line, i): LineFree | null => {
    const count = counts[i];
    if (!count) return null;
    const gap = (binds && set.get(line.productId)) || NO_GAP;
    const twice = namedTwice(lines, i, gap);
    const mine = keepers.get(line.productId) ?? [];
    const kept = line.unitId ? reasonsFor(line, mine, gap) : [];
    // A named bike is refused when it is not free, and also when the free
    // ones are owed to an order that waits for one.
    const taken = line.unitId !== null && (twice || kept.length > 0 || count.short > 0);
    const reasons =
      kept.length > 0
        ? kept
        : count.short > 0 && !count.own
          ? reasonsFor({ ...line, unitId: null }, mine, gap)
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

type GapSet = { buffer_before_minutes: number | null; buffer_after_minutes: number | null };

/** The time between rentals set for a model: its own, else for a vehicle the shop's. */
export function gapOf(model: GapSet & { type: string }, shop: GapSet | undefined): Gap {
  const shops = model.type === "vehicle" ? shop : undefined;
  return {
    before: model.buffer_before_minutes ?? shops?.buffer_before_minutes ?? 0,
    after: model.buffer_after_minutes ?? shops?.buffer_after_minutes ?? 0,
  };
}

/** Once the database lets staff off the time between rentals, it stays so. */
let staffFree = false;

/**
 * Whether the time between rentals binds staff. It does until "MW Online
 * Booking Rules" (migration 20270101003640) makes it a rule for online
 * bookings alone; from then on availability() takes "online", which the one
 * before it refuses as invalid_request (22023). Asked of the database, so
 * that the count is right on both, whichever of the app and the migration
 * goes out first. To be removed once that migration is live.
 */
async function gapBindsStaff(
  db: Db,
  tenantId: string,
  locationId: string,
  line: Dates,
): Promise<boolean> {
  if (staffFree) return false;
  const { error } = await db.rpc("availability", {
    p_tenant_id: tenantId,
    p_items: [
      {
        product_id: line.productId,
        location_id: locationId,
        starts_at: line.pickupAt,
        ends_at: line.returnAt,
        online: false,
      },
    ],
  });
  if (error && error.code !== "22023") throw error;
  staffFree = !error;
  return !staffFree;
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

type Booked = {
  booking_id: string;
  state: string;
  hold_expires_at: string | null;
  starts_at: string;
  ends_at: string;
};
type BlockRow = {
  id: string;
  unit_id: string;
  period: unknown;
  unit: UnitOf;
  /** Null: downtime. */
  reservation: Booked | null;
};
type ReservationRow = Booked & {
  id: string;
  product_id: string;
  block_period: unknown;
  unit_blocks: { unit_id: string }[];
};

/**
 * What keeps the bikes of these lines' models over their dates, by model:
 * every block on them, as the database's free_units() reads them, whatever
 * its booking says now (a bike back early is blocked for the time after it).
 */
async function readKeepers(
  db: Db,
  tenantId: string,
  locationId: string,
  lines: readonly CountLine[],
  gap: Gap,
  exceptOrderId?: string,
): Promise<Map<string, Keeper[]>> {
  const products = [...new Set(lines.map((l) => l.productId))];
  const start = new Date(
    Math.min(...lines.map((l) => Date.parse(l.pickupAt))) - gap.before * 60_000,
  ).toISOString();
  const end = new Date(
    Math.max(...lines.map((l) => Date.parse(l.returnAt))) + gap.after * 60_000,
  ).toISOString();
  const span = `[${start},${end})`;
  const now = Date.now();
  const booked = "booking_id, state, hold_expires_at, starts_at, ends_at";
  const columns = `id, product_id, block_period, ${booked}, unit_blocks(unit_id)` as const;
  const byId = { key: (r: { id: string }) => r.id };
  const [blocks, short, late, repair] = await Promise.all([
    allPages<BlockRow>(
      (a, b) =>
        db
          .from("unit_blocks")
          .select(
            `id, unit_id, period, unit:units!inner(product_id, plate, label), reservation:reservations(${booked})`,
            { count: "exact" },
          )
          .eq("tenant_id", tenantId)
          .in("unit.product_id", products)
          .eq("unit.location_id", locationId)
          .eq("unit.status", "active")
          .overlaps("period", span)
          .order("id")
          .range(a, b),
      byId,
    ),
    // Saved short: they wait for a bike of their own.
    allPages<ReservationRow>(
      (a, b) =>
        db
          .from("reservations")
          .select(columns, { count: "exact" })
          .eq("tenant_id", tenantId)
          .eq("location_id", locationId)
          .in("product_id", products)
          .in("state", ["held", "reserved"])
          .gt("shortage", 0)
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
  const asOf = new Date(now).toISOString();
  // A hold that ran out holds nothing, swept or not.
  const over = (r: Booked) => r.state === "held" && !(Date.parse(r.hold_expires_at ?? "") > now);
  const keep = (
    productId: string,
    r: Booked,
    period: unknown,
    unitId: string | null,
    isLate = false,
  ) => {
    if (r.booking_id === exceptOrderId || over(r)) return;
    const [from, until] = rangeOf(period);
    out.get(productId)?.push({
      kind: "order",
      unitId,
      orderId: r.booking_id,
      from: r.starts_at,
      until: r.ends_at,
      blockedFrom: from ?? r.starts_at,
      blockedUntil: until ?? r.ends_at,
      late: isLate,
      waiting: unitId === null,
      hold: r.state === "held" && r.hold_expires_at ? { until: r.hold_expires_at, asOf } : null,
      returned: !["held", "reserved", "out"].includes(r.state),
    });
  };
  const lateUnits = new Set(late.flatMap((r) => r.unit_blocks.map((b) => `${r.booking_id}|${b.unit_id}`)));
  for (const r of late)
    for (const b of r.unit_blocks) keep(r.product_id, r, r.block_period, b.unit_id, true);
  for (const r of short) keep(r.product_id, r, r.block_period, null);
  for (const b of blocks) {
    if (b.reservation) {
      if (!lateUnits.has(`${b.reservation.booking_id}|${b.unit_id}`))
        keep(b.unit.product_id, b.reservation, b.period, b.unit_id);
      continue;
    }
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
