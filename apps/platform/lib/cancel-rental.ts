import "server-only";
import { cancelFigures, type ShownCancel } from "./cancel-figures";
import { readOrderView } from "./order-data";
import { goesAtOnce, hadMoney, leftBehind, type LeftBehind } from "./remove-line";
import {
  chargeBatches,
  repriceBooking,
  type BuildRefused,
  type Built,
  type ChangeContext,
  type Repriced,
} from "./order-changes";

/**
 * Cancel rental worked out, with nothing written: the rental and its extras
 * off, what is left of the booking priced again (repriceBooking()), and the
 * figures the dialog shows (lib/cancel-figures.ts). Its preview and its
 * Confirm both come here.
 *
 * What the database would refuse is answered first, with nothing priced: a
 * rental canceled already (a second press after a lost answer), one that is
 * out or back, the order's last one.
 *
 * The charges, the lines and the money are read in one read of the order
 * made after the pricing. When that read holds other money on a charge than
 * the cancel was priced with, a payment came between the two:
 * charges_changed, as the database would answer it.
 */
export async function cancelFor(
  ctx: ChangeContext,
  rentalId: string,
): Promise<
  | Built<{
      shown: ShownCancel;
      repriced: Repriced;
      /** The names of the extras canceled with it. */
      extras: string[];
      /** It may go without a window (lib/remove-line.ts). */
      atOnce: boolean;
    } & LeftBehind>
  | BuildRefused
> {
  const rental = ctx.rentals.find((r) => r.id === rentalId);
  if (!rental) return { ok: false, reason: "not_found" };
  if (rental.status === "canceled") return { ok: false, reason: "rental_canceled" };
  const live = ctx.rentals.filter((r) => r.status !== "canceled");
  const going = live.filter((r) => r.id === rentalId || r.parent_rental_id === rentalId);
  if (going.some((r) => r.picked_up_at !== null)) return { ok: false, reason: "not_cancellable" };
  if (going.length === live.length) return { ok: false, reason: "last_rental" };
  const cancel = going.map((r) => r.id);

  const built = await repriceBooking(ctx, { cancel });
  if (!built.ok) return built;
  const { repriced } = built;
  const read = await readOrderView(ctx.tenantId, ctx.orderId, ctx.db);
  if (!read.ok) return read;
  const money = new Map(read.money.charges.map((c) => [c.charge_id, c]));
  const moved = repriced.replace.some((r) => {
    const now = money.get(r.charge_id);
    return !now || now.status === "void" || BigInt(now.allocated) !== BigInt(r.allocated);
  });
  if (moved) return { ok: false, reason: "charges_changed" };

  const figures = cancelFigures({
    rentals: ctx.rentals,
    lines: read.lines,
    charges: read.charges,
    batchOf: await chargeBatches(ctx),
    owed: read.money.open,
    credit: read.money.credit,
    cancel,
    replace: repriced.replace,
    sent: repriced.charges as unknown as readonly { total: string; deposit?: string; lines: object[] }[],
    coupon:
      repriced.couponAmount === undefined
        ? null
        : repriced.couponAmount !== null
          ? "on"
          : repriced.couponBeaten
            ? "returning"
            : "off",
    depositMode: read.deposits.mode,
  });
  // What the charges priced again ask for on no bike, now and after.
  const replaced = new Set(repriced.replace.map((r) => r.charge_id));
  const kept = read.lines.filter((l) => !l.void);
  const sum = (amounts: unknown[]) => amounts.reduce<number>((s, a) => s + Number(a ?? 0), 0);
  const left = leftBehind(read, cancel, figures.deposit.after);
  const atOnce = goesAtOnce({
    figures,
    hadMoney: hadMoney(read),
    staffCharge: left.staffCharge !== null,
    ownDeposit: sum(read.deposits.required.filter((r) => cancel.includes(r.rental_id)).map((r) => r.amount)),
    loose: {
      before: sum(kept.filter((l) => l.rental_id === null && replaced.has(l.charge_id)).map((l) => l.amount)),
      after: sum(
        (repriced.charges as unknown as readonly { lines: { rental?: unknown; amount: unknown }[] }[])
          .flatMap((c) => c.lines)
          .filter((l) => typeof l.rental !== "number")
          .map((l) => l.amount),
      ),
    },
  });
  const named = new Map(read.rentals.map((r) => [r.id, r.current_product_name ?? r.product_name]));
  return {
    ok: true,
    shown: { pricedAs: repriced.pricedAs, ...figures },
    repriced,
    extras: cancel.filter((id) => id !== rentalId).flatMap((id) => named.get(id) ?? []),
    atOnce,
    ...left,
  };
}
