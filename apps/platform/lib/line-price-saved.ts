import "server-only";
import { createClient } from "@mango/db/platform-server";
import { eachOf, listEach } from "@mango/core/line-price";
import { type StoredChargeRules } from "@mango/booking/charge-rules";
import { changeLinePrice, penciledLines, type PriceCharge, type PriceLine, type PriceScope } from "./line-price-change";
import type { SavedPencil, ShownPrice } from "./line-price-words";
import { rentalIndexOf, type ChangeContext } from "./order-changes";
import type { Confirmed, ConfirmSend } from "./order-edit-confirm";
import { readStoredCharges } from "./order-data";
import type { OrderViewRead } from "./order-view-read";

/**
 * The pencil on a saved order (one-order-page.md, 14.4 to 14.6), on the
 * server: which lines have one, what a price typed comes to, and the store
 * through change_line_price(), which checks all of it again under its locks.
 */

type Rental = { id: string; type: string; open: boolean; pickedUp: boolean };

function pencilsOf(
  charges: readonly PriceCharge[],
  rentals: readonly Rental[],
  at: { now: Date; timeZone: string; chargeRules: StoredChargeRules },
): SavedPencil[] {
  const amount = new Map(charges.flatMap((c) => c.lines.map((l: PriceLine) => [l.id, Number(l.amount)] as const)));
  return rentals
    .filter((r) => r.open && (r.type === "vehicle" || r.type === "gear"))
    .flatMap((r) =>
      penciledLines({ charges, rentalId: r.id, ...at, pickedUp: r.pickedUp }).map((p) => ({
        rentalId: r.id,
        lineId: p.lineId,
        per: p.per,
        each: eachOf(amount.get(p.lineId)!, p.unit),
        list: listEach(p.unit),
        scopes: p.scopes,
        typed: p.typed,
      })),
    );
}

/** The order page's pencils: a reserved or running order, for a member who may change a price. */
export async function withLinePencils(tenantId: string, read: OrderViewRead, now: Date): Promise<OrderViewRead> {
  if (read.order.status !== "booked" || !read.may.change_price) return read;
  const byId = new Map(read.rentals.map((r) => [r.id, r]));
  const open = (r: OrderViewRead["rentals"][number]) => r.stage !== "canceled" && r.stage !== "returned";
  const pencils = pencilsOf(
    await readStoredCharges(tenantId, read.order.id, await createClient()),
    read.rentals.map((r) => ({
      id: r.id,
      type: r.product_type,
      open: open(r) && (r.parent_rental_id === null || open(byId.get(r.parent_rental_id)!)),
      pickedUp: r.stage === "out",
    })),
    {
      now,
      timeZone: read.order.time_zone ?? "UTC",
      chargeRules: read.order.charge_rules as StoredChargeRules,
    },
  );
  return { ...read, pencils };
}

export type LinePriceSent = { rentalId: string; lineId: string; scope: PriceScope; each: number };

/** The price typed, worked out from what the database holds now. */
export async function linePriceFor(ctx: ChangeContext, sent: LinePriceSent) {
  const no = (reason: string) => ({ ok: false as const, reason });
  if (!ctx.read.may.change_price) return no("price_change_not_allowed");
  if (ctx.read.order.status !== "booked") return no("not_editable");
  const charges = await readStoredCharges(ctx.tenantId, ctx.orderId, ctx.db);
  const open = (id: string | null) => {
    const r = ctx.rentals.find((x) => x.id === id);
    return r !== undefined && r.status === "booked" && r.returned_at === null;
  };
  const chargeRules = ctx.read.order.charge_rules as StoredChargeRules;
  const at = { now: ctx.now, timeZone: ctx.timeZone, chargeRules };
  const pencil = pencilsOf(
    charges,
    ctx.rentals
      .filter((r) => r.id === sent.rentalId)
      .map((r) => ({
        id: r.id,
        type: r.product_type,
        open: open(r.id) && (r.parent_rental_id === null || open(r.parent_rental_id)),
        pickedUp: r.picked_up_at !== null,
      })),
    at,
  ).find((p) => p.lineId === sent.lineId);
  if (!pencil || !pencil.scopes.includes(sent.scope)) return no("charges_changed");
  const built = changeLinePrice({
    charges,
    ...sent,
    pricedAt: ctx.now.toISOString(),
    chargeRules,
    timeZone: ctx.timeZone,
    rentalIndex: (id) => rentalIndexOf(ctx, id),
  });
  if (!built.ok) return built.reason === "line_not_found" ? no("charges_changed") : built;
  const shown: ShownPrice = {
    difference: built.difference,
    balance: ctx.read.money.balance + built.difference,
  };
  return { ok: true as const, built, shown };
}

/** Enter: worked out again, held to what was shown, then stored. */
export async function confirmLinePrice(
  ctx: ChangeContext,
  sent: LinePriceSent,
  shown: ShownPrice,
  send: ConfirmSend,
): Promise<Confirmed> {
  const now = await linePriceFor(ctx, sent);
  if (!now.ok) return { sent: false, answer: now };
  if (now.shown.difference !== shown.difference || now.shown.balance !== shown.balance)
    return { sent: false, answer: { ok: false, reason: "total_changed" } };
  const { replace, seen, charges, each, per, backToList } = now.built;
  const answer = await send("change_line_price", {
    p_tenant_id: ctx.tenantId,
    p_order_id: ctx.orderId,
    p_request: {
      rental_id: sent.rentalId,
      scope: sent.scope,
      priced_as: "booked",
      seen,
      replace,
      charges,
      each,
      per,
      back_to_list: backToList,
    },
  });
  return { sent: true, answer };
}
