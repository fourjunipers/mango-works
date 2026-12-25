import type { Json } from "@mango/db/database.types";

/**
 * The line for staff "Next pickup of this bike: Tuesday 09:00." (New order,
 * Extend, Change dates; migration 20270101003640). The database decides:
 * platform.next_pickups() answers when the bike's next booking begins, when
 * that is sooner after the return than the shop's or the model's time
 * between online bookings. Staff are told; nothing is asked or refused.
 */

/** One item of next_pickups(): a rental on an order, or a line of New order. */
export type PickupAsk =
  | { rental_id: string; starts_at: string; ends_at: string }
  | {
      product_id: string;
      location_id: string;
      starts_at: string;
      ends_at: string;
      unit_id: string;
    }
  | {
      product_id: string;
      location_id: string;
      starts_at: string;
      ends_at: string;
      /** No bike named: the first, second … the order would get of this model. */
      nth: number;
      /** Bikes other lines name: never the one this line gets. */
      not_unit_ids: string[];
    };

type Line = {
  productId: string;
  unitId: string | null;
  pickupAt: string;
  returnAt: string;
};

/** What New order asks for each of its lines; null for a line with nothing to ask. */
export function newOrderAsks(
  lines: readonly Line[],
  vehicles: ReadonlySet<string>,
  locationId: string,
): (PickupAsk | null)[] {
  return lines.map((line, i) => {
    if (
      !vehicles.has(line.productId) ||
      !(Date.parse(line.returnAt) > Date.parse(line.pickupAt))
    )
      return null;
    const base = {
      product_id: line.productId,
      location_id: locationId,
      starts_at: line.pickupAt,
      ends_at: line.returnAt,
    };
    if (line.unitId) return { ...base, unit_id: line.unitId };
    const same = (other: Line) => other.productId === line.productId;
    return {
      ...base,
      nth: lines.slice(0, i + 1).filter((l) => same(l) && !l.unitId).length,
      not_unit_ids: lines.flatMap((l) => (same(l) && l.unitId ? [l.unitId] : [])),
    };
  });
}

type Db = {
  rpc: (
    fn: "next_pickups",
    args: { p_tenant_id: string; p_items: Json },
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

/**
 * The answers, in the asks' order: a time, or null for no line. A read that
 * fails leaves the line out: it is a word of help, and never keeps staff
 * from pricing, extending or booking.
 */
export async function readNextPickups(
  db: Db,
  tenantId: string,
  asks: readonly (PickupAsk | null)[],
): Promise<(string | null)[]> {
  const sent = asks.filter((a): a is PickupAsk => a !== null);
  if (sent.length === 0) return asks.map(() => null);
  try {
    const { data, error } = await db.rpc("next_pickups", {
      p_tenant_id: tenantId,
      p_items: sent as unknown as Json,
    });
    if (error || !Array.isArray(data) || data.length !== sent.length) return asks.map(() => null);
    const answers = (data as { next_pickup: string | null }[]).values();
    return asks.map((a) => (a === null ? null : (answers.next().value?.next_pickup ?? null)));
  } catch {
    return asks.map(() => null);
  }
}

/** "Tuesday 09:00", on the shop's clock, in the viewer's language. */
export function nextPickupTime(iso: string, locale: string, timeZone: string): string {
  const at = new Date(iso);
  const day = new Intl.DateTimeFormat(locale, { timeZone, weekday: "long" }).format(at);
  const time = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
  return `${day} ${time}`;
}
