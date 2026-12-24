import type { HistoryEntry } from "@/components/order/history-card";
import type { OrderView, RentalView, StaffChargeView } from "./order-view";
import type { Role } from "./roles";

/**
 * Extra charges typed by staff (20270101002950), the part both the browser
 * and the server use: the reasons, what a sheet sends, and the order view
 * with each charge's reason, vehicle, note and who. Nothing here is a price
 * or a sum; the database decides who may, and what a charge comes to.
 */

/** staff_charges.reason. */
export const staffChargeReasons = [
  "damage",
  "lost_item",
  "fuel",
  "cleaning",
  "other",
] as const;
export type StaffChargeReason = (typeof staffChargeReasons)[number];

export const isStaffChargeReason = (v: unknown): v is StaffChargeReason =>
  (staffChargeReasons as readonly unknown[]).includes(v);

/**
 * Who may add one by the vehicle alone, from the bike card. It mirrors
 * platform_private.staff_charge_roles('add_by_unit'), which is the real rule
 * (tests/db/staff-charges.test.ts holds the two together).
 */
const byUnit: readonly Role[] = ["owner", "manager", "staff", "mechanic"];
export const mayChargeByUnit = (role: Role): boolean => byUnit.includes(role);

/** The longest note, and the longest reason for removing one. */
export const STAFF_TEXT_MAX = 500;

/** A vehicle that is out or came back on this order: what a charge can be about. */
export type ChargeBike = {
  unitId: string;
  /** Which hand-over of it: the reservation, as unit_handover() names it. */
  handoverId: string;
  plate: string | null;
  name: string | null;
  /** Null: not known any more (its pickup was undone after it was swapped away). */
  from: string | null;
  /** Null: still out. */
  to: string | null;
  /** With neither plate nor label: its rental's place under Lines, from 1. */
  line?: number;
};

type HandedOver = {
  id: string;
  rental_id: string;
  state: string;
  swapped_at: string | null;
  unit: { id: string; plate: string | null; label: string | null } | null;
  name: string | null;
};

/**
 * The order's vehicles, each once, by when it went out. After a swap both:
 * the first until the swap, the second from it. A vehicle on two rentals of
 * the order is the one that is out, else the one that went out last, as the
 * database finds it (unit_handover()): by when it went out, the later of the
 * pickup and the last swap, never by its booked start (a customer may come
 * late, or in the time kept free before it) and never by the time it came
 * back. A vehicle that was swapped away counts by its swap, which nothing
 * changes: undoing the pickup (revert_pickup()) clears the pickup's time for
 * the whole rental, that vehicle included, and the next pickup gives a later
 * one. The same instant: the lower id.
 */
export function chargeBikes(
  reservations: readonly HandedOver[],
  rentals: readonly Pick<RentalView, "id" | "pickedUpAt" | "returnedAt">[],
): ChargeBike[] {
  const byUnit = new Map<string, { bike: ChargeBike; went: bigint }>();
  for (const [at, rental] of rentals.entries()) {
    const own = reservations
      .filter((r) => r.rental_id === rental.id)
      // The one not swapped away is the last.
      .sort(
        (a, b) =>
          Number(a.swapped_at === null) - Number(b.swapped_at === null) ||
          Date.parse(a.swapped_at ?? "") - Date.parse(b.swapped_at ?? "") ||
          0,
      );
    own.forEach((r, i) => {
      if (!r.unit) return;
      const plate = r.unit.plate ?? r.unit.label;
      const swappedIn = own[i - 1]?.swapped_at ?? null;
      const from =
        r.swapped_at === null
          ? later(swappedIn, rental.pickedUpAt)
          : (swappedIn ?? rental.pickedUpAt);
      const bike: ChargeBike = {
        unitId: r.unit.id,
        handoverId: r.id,
        plate,
        name: r.name,
        // A pickup made again after it was swapped away is not its start.
        from: micros(from) > micros(r.swapped_at ?? from) ? null : from,
        to: r.state === "out" ? null : (r.swapped_at ?? rental.returnedAt),
        ...(plate === null ? { line: at + 1 } : {}),
      };
      const went = micros(r.swapped_at ?? from);
      const known = byUnit.get(bike.unitId);
      const isOut = Number(bike.to === null);
      const wasOut = Number(known?.bike.to === null);
      if (
        !known ||
        isOut > wasOut ||
        (isOut === wasOut &&
          (went > known.went ||
            (went === known.went && bike.handoverId < known.bike.handoverId)))
      )
        byUnit.set(bike.unitId, { bike, went });
    });
  }
  return [...byUnit.values()]
    .map((u) => u.bike)
    .sort((a, b) => time(a.from ?? a.to) - time(b.from ?? b.to));
}

/** The vehicle chosen, while it is still on the list; the page may read the order again behind the sheet. */
export const stillListed = (bikes: readonly ChargeBike[], picked: string | null): string | null =>
  bikes.some((b) => b.unitId === picked) ? picked : null;

const time = (iso: string | null) => (iso === null ? 0 : Date.parse(iso));

const later = (a: string | null, b: string | null) => (micros(a) > micros(b) ? a : b);

/** The database's own precision: a Date drops everything below a millisecond. */
const micros = (iso: string | null) =>
  BigInt(time(iso)) * BigInt(1000) +
  BigInt((/\.\d{3}(\d{1,3})/.exec(iso ?? "")?.[1] ?? "").padEnd(3, "0"));

/** What was typed beside a charge (platform.staff_charges), with the vehicle's plate. */
export type StaffChargeRow = {
  charge_id: string;
  reason: string;
  note: string | null;
  created_at: string;
  voided_at: string | null;
  void_reason: string | null;
  plate: string | null;
  /** staff_charges_with_money(): the void would answer has_payments. */
  has_money: boolean;
};

/**
 * The order view with each extra charge's reason, vehicle, note and who.
 * Who comes from the order's History, which also names someone who has left
 * the shop. Whether a charge counts stays what the view already says
 * (order_charges.status): a canceled order voids one with nothing of it here.
 */
export function withStaffCharges(
  order: OrderView,
  rows: readonly StaffChargeRow[],
  history: readonly HistoryEntry[],
): OrderView {
  if (rows.length === 0) return order;
  const byCharge = new Map(rows.map((r) => [r.charge_id, r]));
  const who = (event: string, chargeId: string) =>
    history.find((e) => e.event === event && e.detail.charge_id === chargeId)?.by?.trim() ?? "";
  return {
    ...order,
    charges: order.charges.map((c) => {
      const row = byCharge.get(c.id);
      if (!row || c.kind !== "staff_charge") return c;
      const staff: StaffChargeView = {
        reason: isStaffChargeReason(row.reason) ? row.reason : "other",
        note: row.note,
        plate: row.plate,
        by: who("add_staff_charge", c.id),
        at: row.created_at,
        hasMoney: row.has_money,
        removed:
          c.status.kind === "void" && row.voided_at !== null
            ? {
                by: who("void_staff_charge", c.id),
                at: row.voided_at,
                why: row.void_reason ?? "",
              }
            : null,
      };
      return { ...c, staff };
    }),
  };
}

/** What a sheet for a new charge holds when its button is pressed. */
export type TypedCharge = {
  unitId: string;
  reason: StaffChargeReason;
  /** Minor units. */
  amount: number;
  note: string | null;
  idempotencyKey: string;
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The request both functions take, or null when what came is not one. Unknown keys never pass. */
export function chargeRequest(typed: TypedCharge): Record<string, unknown> | null {
  if (typeof typed !== "object" || typed === null) return null;
  const { unitId, reason, amount, note, idempotencyKey } = typed;
  if (
    !UUID.test(unitId) ||
    !UUID.test(idempotencyKey) ||
    !isStaffChargeReason(reason) ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    (note !== null && (typeof note !== "string" || [...note].length > STAFF_TEXT_MAX))
  )
    return null;
  return { unit_id: unitId, reason, amount, note, idempotency_key: idempotencyKey };
}

// ------------------------------------------------------------ the mechanic's sheet

/** unit_charge_target(): is the vehicle out or back, since when, and which hand-over that is. */
export type UnitChargeTarget =
  | { ok: true; state: "out" | "returned"; since: string; handover_id: string }
  | ({ ok: false; reason: string } & Record<string, unknown>);

type Saved = { ok: true } | { ok: false; refusal: { ok: false; reason: string } };

/**
 * One press of the mechanic's Save. When the vehicle changed hands since the
 * sheet showed it, nothing was written: the hand-over is read again, for the
 * sheet to show and ask about. It is never sent again by itself.
 */
export async function saveUnitCharge<R extends Saved>(
  save: () => Promise<R>,
  read: () => Promise<UnitChargeTarget>,
): Promise<{ answer: R; target?: UnitChargeTarget }> {
  const answer = await save();
  if (!answer.ok && answer.refusal.reason === "handover_changed")
    return { answer, target: await read() };
  return { answer };
}

/**
 * The press itself, for the hand-over the sheet shows now: its id goes with
 * what was typed, and the hand-over to show next comes back. After
 * handover_changed the next press therefore sends the new one's.
 */
export async function pressUnitCharge<R extends Saved>(
  shown: Extract<UnitChargeTarget, { ok: true }>,
  typed: TypedCharge,
  save: (typed: TypedCharge, handoverId: string) => Promise<R>,
  read: () => Promise<UnitChargeTarget>,
): Promise<{ answer: R; target: UnitChargeTarget }> {
  const { answer, target = shown } = await saveUnitCharge(
    () => save(typed, shown.handover_id),
    read,
  );
  return { answer, target };
}
