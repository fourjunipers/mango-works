/**
 * The unit timeline (Gantt) and the month calendar (Phase 3 stage 11;
 * docs/phase-3-plan.md §8 row 11, §9 "Unit timeline", "Month calendar").
 *
 * Pure rules only: where a bar sits, what a drag means and whether it can
 * be done at all. Nothing here prices or writes. A drop the screen can
 * already see is impossible (a slot taken, a vehicle in repair, another
 * model before pickup) is refused here in words, before any call; a drop
 * that may work opens the order page's own dialog for that change, which
 * prices it on the server and sends it through the order function:
 *
 *   move, before pickup  → "Change bike" (assign_order_units())
 *   move, out            → "Swap"        (swap_rental_unit())
 *   end later, out       → "Extend"      (extend_rental())
 *   end, before pickup   → "Change dates" (change_rental_dates(), with the
 *                          special-price choice when it gets shorter)
 *
 * The database checks everything again under its locks; what it refuses
 * is shown in the dialog in the same words as on the order page.
 */

export type BlockKind = "allocation" | "hold" | "downtime" | "transfer";

/** A reservation's state, as the timeline read sends it. */
export type BarState = "held" | "reserved" | "out" | "returned" | "cancelled" | "expired";

/** One block on a unit's row: a booking (with its reservation) or downtime. */
export type GanttBlock = {
  blockId: string;
  kind: BlockKind;
  /** The block's own period, buffers included: what keeps the unit busy. */
  blockStart: string;
  blockEnd: string;
  /** The booking's own times (the reservation's); the block's for downtime. */
  startsAt: string;
  endsAt: string;
  reservationId: string | null;
  orderId: string | null;
  number: number | null;
  rentalId: string | null;
  state: BarState | null;
  overdue: boolean;
  atRisk: string[];
  /** Owners, managers and staff only (the read leaves it out for others). */
  customerName: string | null;
  note: string | null;
};

export type UnitStatus = "active" | "maintenance" | "lost" | "sold" | "retired";

export type GanttRow = {
  unitId: string;
  productId: string;
  productName: string;
  productType: string;
  plate: string | null;
  status: UnitStatus;
  locationId: string;
  blocks: GanttBlock[];
};

/** A booking short of a unit: the unassigned lane (never dragged). */
export type UnassignedBar = {
  reservationId: string;
  orderId: string;
  number: number | null;
  rentalId: string;
  productId: string;
  productName: string;
  startsAt: string;
  endsAt: string;
  shortage: number;
  state: BarState;
  customerName: string | null;
};

export type Timeline = { rows: GanttRow[]; unassigned: UnassignedBar[] };

// ------------------------------------------------------------ layout

/** Where an instant sits across the window, as a percentage (clipped to 0–100). */
export function percentOf(iso: string | number, from: number, to: number): number {
  const t = typeof iso === "number" ? iso : Date.parse(iso);
  const p = ((t - from) / (to - from)) * 100;
  return Math.min(100, Math.max(0, p));
}

/** A bar's left and width in percent; null when it is wholly outside the window. */
export function barBox(
  startsAt: string,
  endsAt: string,
  from: number,
  to: number,
): { left: number; width: number } | null {
  const s = Date.parse(startsAt);
  const e = Date.parse(endsAt);
  if (e <= from || s >= to) return null;
  const left = percentOf(s, from, to);
  return { left, width: Math.max(percentOf(e, from, to) - left, 0.4) };
}

/**
 * Where a bar is drawn to (plan §9, "overdue bars to now"): a rental that is
 * out and past its booked end runs on to now, as the vehicle is still out;
 * anything else ends at its booked end. Only the drawing: the booked times
 * stay what the bar says, and what a drag starts from.
 */
export function drawnEnd(b: { state: BarState | null; endsAt: string }, nowMs: number): string {
  return b.state === "out" && Date.parse(b.endsAt) < nowMs ? new Date(nowMs).toISOString() : b.endsAt;
}

/** A horizontal drag in pixels as time, snapped to the shop's time step. */
export function snappedDelta(
  dxPx: number,
  widthPx: number,
  spanMs: number,
  stepMinutes: number,
): number {
  if (widthPx <= 0) return 0;
  const step = Math.max(1, stepMinutes) * 60_000;
  const raw = (dxPx / widthPx) * spanMs;
  return Math.round(raw / step) * step;
}

/** The row under a point, by the rows' fixed height; null outside them. */
export function rowIndexAt(
  y: number,
  top: number,
  rowHeight: number,
  count: number,
): number | null {
  const i = Math.floor((y - top) / rowHeight);
  return i >= 0 && i < count ? i : null;
}

// ------------------------------------------------------------ the drop

/** Why a drop is refused before anything is asked of the server. */
export type DropRefusal =
  /** Mechanics, drivers and phone widths: the views only read. */
  | { reason: "read_only" }
  /** Downtime, a returned or cancelled booking: nothing to move. */
  | { reason: "not_movable" }
  /** Before pickup a booking moves to the same model only (Change bike). */
  | { reason: "other_model" }
  /** A vehicle at another place. */
  | { reason: "other_place" }
  /** Gear and other non-vehicles take no bike swaps. */
  | { reason: "not_a_vehicle" }
  /** The vehicle dropped on is in repair or marked lost. */
  | { reason: "vehicle_unavailable"; status: UnitStatus }
  /** Something else holds the slot: a booking (with its number) or downtime. */
  | {
      reason: "taken";
      number: number | null;
      startsAt: string;
      endsAt: string;
      downtime: boolean;
    }
  /** An overdue rental is returned first, never swapped (§6.2). */
  | { reason: "overdue" }
  /** A rental that is out ends earlier only by being returned. */
  | { reason: "out_shorter" }
  /** The end dragged to or before the pickup. */
  | { reason: "end_before_start" };

export type DropPlan =
  | { ok: true; kind: "none" }
  | { ok: true; kind: "assign_unit"; orderId: string; rentalId: string; unitId: string }
  | { ok: true; kind: "swap"; orderId: string; rentalId: string; unitId: string }
  | { ok: true; kind: "extend"; orderId: string; rentalId: string; endsAt: string }
  | { ok: true; kind: "change_dates"; orderId: string; rentalId: string; endsAt: string }
  | { ok: false; refusal: DropRefusal };

const refuse = (refusal: DropRefusal): DropPlan => ({ ok: false, refusal });

/** A booking bar staff can act on: a reservation with its rental and order. */
function booking(bar: GanttBlock) {
  if (bar.kind === "downtime" || bar.kind === "transfer") return null;
  if (!bar.reservationId || !bar.rentalId || !bar.orderId || !bar.state) return null;
  return { orderId: bar.orderId, rentalId: bar.rentalId, state: bar.state };
}

/**
 * The first block on `row` over [from, to), leaving out the bar's own
 * reservation: what would stand in the way. Blocks are half-open, as the
 * database's ranges are, so two that touch do not overlap.
 */
export function blockInWay(
  row: GanttRow,
  from: number,
  to: number,
  own: GanttBlock,
): GanttBlock | null {
  if (to <= from) return null;
  const hits = row.blocks
    .filter(
      (b) =>
        b.blockId !== own.blockId &&
        (own.reservationId === null || b.reservationId !== own.reservationId) &&
        Date.parse(b.blockStart) < to &&
        Date.parse(b.blockEnd) > from,
    )
    .sort((a, b) => Date.parse(a.blockStart) - Date.parse(b.blockStart));
  return hits[0] ?? null;
}

function taken(b: GanttBlock): DropRefusal {
  return {
    reason: "taken",
    number: b.number,
    startsAt: b.kind === "downtime" ? b.blockStart : b.startsAt,
    endsAt: b.kind === "downtime" ? b.blockEnd : b.endsAt,
    downtime: b.kind === "downtime",
  };
}

/**
 * A bar dropped on another vehicle's row. Before pickup (held or
 * reserved): Change bike, the same model at the same place only, free over
 * the booking's whole block. Out: a swap to any vehicle at the place, free
 * from now to the booking's end (its buffer included); never while overdue.
 */
export function planMove(input: {
  bar: GanttBlock;
  from: GanttRow;
  to: GanttRow;
  now: Date;
  canEdit: boolean;
}): DropPlan {
  const { bar, from, to, now, canEdit } = input;
  if (to.unitId === from.unitId) return { ok: true, kind: "none" };
  if (!canEdit) return refuse({ reason: "read_only" });
  const b = booking(bar);
  if (!b) return refuse({ reason: "not_movable" });
  const before = b.state === "held" || b.state === "reserved";
  if (!before && b.state !== "out") return refuse({ reason: "not_movable" });
  if (to.productType !== "vehicle") return refuse({ reason: "not_a_vehicle" });
  if (b.state === "out" && bar.overdue) return refuse({ reason: "overdue" });
  if (before && to.productId !== from.productId) return refuse({ reason: "other_model" });
  if (to.locationId !== from.locationId) return refuse({ reason: "other_place" });
  if (to.status !== "active") return refuse({ reason: "vehicle_unavailable", status: to.status });
  const start = before ? Date.parse(bar.blockStart) : now.getTime();
  const inWay = blockInWay(to, start, Date.parse(bar.blockEnd), bar);
  if (inWay) return refuse(taken(inWay));
  return before
    ? { ok: true, kind: "assign_unit", orderId: b.orderId, rentalId: b.rentalId, unitId: to.unitId }
    : { ok: true, kind: "swap", orderId: b.orderId, rentalId: b.rentalId, unitId: to.unitId };
}

/**
 * A bar's end dragged by `deltaMs` (already snapped). Out and later:
 * Extend, the same unit free to the new end plus the booking's after-buffer.
 * Out and earlier: refused (Return early is a return, on the order page).
 * Before pickup, either way: Change dates, which re-prices and asks about a
 * special price when the rental gets shorter.
 */
export function planResize(input: {
  bar: GanttBlock;
  row: GanttRow;
  deltaMs: number;
  canEdit: boolean;
  /** Now: an overdue rental's end is drawn at now, so its drag starts there. */
  now?: number;
}): DropPlan {
  const { bar, row, deltaMs, canEdit, now } = input;
  if (deltaMs === 0) return { ok: true, kind: "none" };
  if (!canEdit) return refuse({ reason: "read_only" });
  const b = booking(bar);
  if (!b) return refuse({ reason: "not_movable" });
  const before = b.state === "held" || b.state === "reserved";
  if (!before && b.state !== "out") return refuse({ reason: "not_movable" });
  const end = Date.parse(now === undefined ? bar.endsAt : drawnEnd(bar, now)) + deltaMs;
  // An out rental is never shortened by drag, however far back it goes.
  if (b.state === "out" && deltaMs < 0) return refuse({ reason: "out_shorter" });
  if (end <= Date.parse(bar.startsAt)) return refuse({ reason: "end_before_start" });
  if (deltaMs > 0) {
    const after = Math.max(0, Date.parse(bar.blockEnd) - Date.parse(bar.endsAt));
    const inWay = blockInWay(row, Date.parse(bar.blockEnd), end + after, bar);
    if (inWay) return refuse(taken(inWay));
  }
  const endsAt = new Date(end).toISOString();
  return b.state === "out"
    ? { ok: true, kind: "extend", orderId: b.orderId, rentalId: b.rentalId, endsAt }
    : { ok: true, kind: "change_dates", orderId: b.orderId, rentalId: b.rentalId, endsAt };
}

/** Whether a bar can be picked up at all (the handles and the drag). */
export function draggable(bar: GanttBlock, canEdit: boolean): boolean {
  if (!canEdit) return false;
  const b = booking(bar);
  return !!b && (b.state === "held" || b.state === "reserved" || b.state === "out");
}

// ------------------------------------------------------------ month calendar

export type DayItem = {
  kind: "pickup" | "return";
  at: string;
  orderId: string | null;
  number: number | null;
  productName: string;
  plate: string | null;
  customerName: string | null;
  state: BarState | null;
};

/**
 * Pickups and returns per calendar day in the shop's time zone ("YYYY-MM-DD"),
 * each booking once (a reservation has a block per unit; the unassigned
 * lane adds the ones short of a unit). Downtime is not a pickup or a return.
 */
export function dayItems(
  timeline: Timeline,
  timeZone: string,
): Map<string, DayItem[]> {
  const dayOf = (iso: string) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(iso));
  const seen = new Set<string>();
  const out = new Map<string, DayItem[]>();
  const add = (day: string, item: DayItem) => {
    const list = out.get(day) ?? [];
    list.push(item);
    out.set(day, list);
  };
  const push = (
    key: string,
    x: Omit<DayItem, "kind" | "at"> & { startsAt: string; endsAt: string },
  ) => {
    if (seen.has(key)) return;
    seen.add(key);
    const { startsAt, endsAt, ...rest } = x;
    add(dayOf(startsAt), { ...rest, kind: "pickup", at: startsAt });
    add(dayOf(endsAt), { ...rest, kind: "return", at: endsAt });
  };
  for (const row of timeline.rows)
    for (const b of row.blocks) {
      if (b.kind === "downtime" || b.kind === "transfer" || !b.reservationId) continue;
      push(b.reservationId, {
        orderId: b.orderId,
        number: b.number,
        productName: row.productName,
        plate: row.plate,
        customerName: b.customerName,
        state: b.state,
        startsAt: b.startsAt,
        endsAt: b.endsAt,
      });
    }
  for (const u of timeline.unassigned)
    push(u.reservationId, {
      orderId: u.orderId,
      number: u.number,
      productName: u.productName,
      plate: null,
      customerName: u.customerName,
      state: u.state,
      startsAt: u.startsAt,
      endsAt: u.endsAt,
    });
  for (const list of out.values())
    list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.kind.localeCompare(b.kind));
  return out;
}

/**
 * The weeks of a month as rows of seven "YYYY-MM-DD" days, Monday first;
 * days of the months around it are null.
 */
export function monthWeeks(year: number, month: number): (string | null)[][] {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7;
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let d = 1; d <= days; d++)
    cells.push(
      `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`,
    );
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: (string | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

// ------------------------------------------------------------ the address

export type CalendarView = "timeline" | "month";

/** ?view=timeline|month (timeline by default). */
export function parseView(v: string | string[] | undefined): CalendarView {
  return v === "month" ? "month" : "timeline";
}

/** A "YYYY-MM-DD" from the address, or null. */
export function parseDay(v: string | string[] | undefined): string | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const [y, m, d] = v.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d
    ? v
    : null;
}

/** A "YYYY-MM" from the address, or null. */
export function parseMonth(v: string | string[] | undefined): { year: number; month: number } | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{4})-(\d{2})$/.exec(v);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  return month >= 1 && month <= 12 && year >= 2000 && year <= 2100 ? { year, month } : null;
}

/** The timeline's days across: two weeks. */
export const TIMELINE_DAYS = 14;
