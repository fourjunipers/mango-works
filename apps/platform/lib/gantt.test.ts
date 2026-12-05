import { describe, expect, it } from "vitest";
import {
  drawnEnd,
  barBox,
  blockInWay,
  dayItems,
  draggable,
  monthWeeks,
  parseDay,
  parseMonth,
  parseView,
  planMove,
  planResize,
  rowIndexAt,
  snappedDelta,
  type GanttBlock,
  type GanttRow,
} from "./gantt";

const H = 3_600_000;
const D = 24 * H;
const T0 = Date.parse("2030-03-10T03:00:00Z"); // 10:00 in Bangkok
const at = (ms: number) => new Date(ms).toISOString();

function block(over: Partial<GanttBlock> = {}): GanttBlock {
  return {
    blockId: "b1",
    kind: "allocation",
    blockStart: at(T0),
    blockEnd: at(T0 + 2 * D + H), // an hour's after-buffer
    startsAt: at(T0),
    endsAt: at(T0 + 2 * D),
    reservationId: "r1",
    orderId: "o1",
    number: 12,
    rentalId: "n1",
    state: "reserved",
    overdue: false,
    atRisk: [],
    customerName: "Ann",
    note: null,
    ...over,
  };
}

function row(over: Partial<GanttRow> = {}): GanttRow {
  return {
    unitId: "u1",
    productId: "click",
    productName: "Honda Click 160",
    productType: "vehicle",
    plate: "DEMO-006",
    status: "active",
    locationId: "p1",
    blocks: [],
    ...over,
  };
}

const now = new Date(T0 - D);

describe("layout", () => {
  it("places a bar across the window in percent and clips it to the window", () => {
    const from = T0;
    const to = T0 + 10 * D;
    expect(barBox(at(T0 + D), at(T0 + 3 * D), from, to)).toEqual({ left: 10, width: 20 });
    expect(barBox(at(T0 - D), at(T0 + D), from, to)).toEqual({ left: 0, width: 10 });
    expect(barBox(at(T0 - 3 * D), at(T0 - D), from, to)).toBeNull();
    expect(barBox(at(to), at(to + D), from, to)).toBeNull();
  });

  it("snaps a drag to the shop's time step", () => {
    // 1000 px for 10 days: 100 px a day, about 4.17 px an hour.
    expect(snappedDelta(100, 1000, 10 * D, 15)).toBe(D);
    expect(snappedDelta(102, 1000, 10 * D, 60)).toBe(D);
    expect(snappedDelta(-50, 1000, 10 * D, 60)).toBe(-12 * H);
    expect(snappedDelta(1, 1000, 10 * D, 60)).toBe(0);
    expect(snappedDelta(10, 0, 10 * D, 60)).toBe(0);
  });

  it("finds the row under a point by the rows' height", () => {
    expect(rowIndexAt(100, 100, 48, 3)).toBe(0);
    expect(rowIndexAt(147, 100, 48, 3)).toBe(0);
    expect(rowIndexAt(148, 100, 48, 3)).toBe(1);
    expect(rowIndexAt(99, 100, 48, 3)).toBeNull();
    expect(rowIndexAt(100 + 3 * 48, 100, 48, 3)).toBeNull();
  });
});

describe("overdue bars to now (plan §9)", () => {
  // Due back at 09:00 in Bangkok (02:00 UTC), still out at 15:00 (08:00 UTC).
  const due = Date.parse("2030-03-10T02:00:00Z");
  const now = Date.parse("2030-03-10T08:00:00Z");

  it("an out rental past its booked end is drawn to now", () => {
    expect(drawnEnd({ state: "out", endsAt: at(due) }, now)).toBe(at(now));
  });

  it("an overdue rental's end, drawn at now, is dragged from now: three hours right asks for now + 3 h", () => {
    const bar = block({ state: "out", overdue: true, startsAt: at(due - D), endsAt: at(due), blockStart: at(due - D), blockEnd: at(due) });
    expect(planResize({ bar, row: row({ blocks: [bar] }), deltaMs: 3 * H, canEdit: true, now })).toEqual({
      ok: true,
      kind: "extend",
      orderId: "o1",
      rentalId: "n1",
      endsAt: at(now + 3 * H),
    });
  });

  it("an out rental not yet due, and anything not out, is drawn to its booked end", () => {
    expect(drawnEnd({ state: "out", endsAt: at(now + H) }, now)).toBe(at(now + H));
    expect(drawnEnd({ state: "reserved", endsAt: at(due) }, now)).toBe(at(due));
    expect(drawnEnd({ state: "returned", endsAt: at(due) }, now)).toBe(at(due));
    expect(drawnEnd({ state: null, endsAt: at(due) }, now)).toBe(at(due));
  });
});

describe("drag to another vehicle (reassign)", () => {
  const from = row({ blocks: [block()] });

  it("before pickup, the same model: Change bike with that vehicle", () => {
    const to = row({ unitId: "u2", plate: "DEMO-007" });
    expect(planMove({ bar: block(), from, to, now, canEdit: true })).toEqual({
      ok: true,
      kind: "assign_unit",
      orderId: "o1",
      rentalId: "n1",
      unitId: "u2",
    });
  });

  it("dropped on its own row: nothing", () => {
    expect(planMove({ bar: block(), from, to: from, now, canEdit: true })).toEqual({
      ok: true,
      kind: "none",
    });
  });

  it("before pickup, another model: refused in words (no change of product before pickup)", () => {
    const to = row({ unitId: "u3", productId: "fazzio", productName: "Yamaha Fazzio" });
    expect(planMove({ bar: block(), from, to, now, canEdit: true })).toEqual({
      ok: false,
      refusal: { reason: "other_model" },
    });
  });

  it("out: a swap, to any vehicle at the place, another model included", () => {
    const bar = block({ state: "out" });
    const to = row({ unitId: "u3", productId: "fazzio" });
    expect(planMove({ bar, from, to, now: new Date(T0 + D), canEdit: true })).toEqual({
      ok: true,
      kind: "swap",
      orderId: "o1",
      rentalId: "n1",
      unitId: "u3",
    });
  });

  it("out and overdue: refused (returned first, never swapped)", () => {
    const bar = block({ state: "out", overdue: true });
    const to = row({ unitId: "u2" });
    expect(planMove({ bar, from, to, now, canEdit: true })).toEqual({
      ok: false,
      refusal: { reason: "overdue" },
    });
  });

  it("onto a slot taken by another booking: refused naming that order and its dates", () => {
    const other = block({
      blockId: "b9",
      reservationId: "r9",
      orderId: "o9",
      number: 31,
      startsAt: at(T0 + D),
      endsAt: at(T0 + 4 * D),
      blockStart: at(T0 + D),
      blockEnd: at(T0 + 4 * D + H),
    });
    const to = row({ unitId: "u2", blocks: [other] });
    expect(planMove({ bar: block(), from, to, now, canEdit: true })).toEqual({
      ok: false,
      refusal: {
        reason: "taken",
        number: 31,
        startsAt: at(T0 + D),
        endsAt: at(T0 + 4 * D),
        downtime: false,
      },
    });
  });

  it("onto downtime: refused, said as off the road", () => {
    const repair = block({
      blockId: "d1",
      kind: "downtime",
      reservationId: null,
      orderId: null,
      number: null,
      rentalId: null,
      state: null,
      blockStart: at(T0 - D),
      blockEnd: at(T0 + D),
      startsAt: at(T0 - D),
      endsAt: at(T0 + D),
    });
    const to = row({ unitId: "u2", blocks: [repair] });
    const plan = planMove({ bar: block(), from, to, now, canEdit: true });
    expect(plan).toMatchObject({ ok: false, refusal: { reason: "taken", downtime: true } });
  });

  it("a booking that only touches the slot is not in the way (half-open ranges)", () => {
    const after = block({
      blockId: "b9",
      reservationId: "r9",
      blockStart: block().blockEnd,
      blockEnd: at(T0 + 5 * D),
    });
    const to = row({ unitId: "u2", blocks: [after] });
    expect(planMove({ bar: block(), from, to, now, canEdit: true })).toMatchObject({
      ok: true,
      kind: "assign_unit",
    });
  });

  it("out: only what lies from now on counts for a swap", () => {
    const bar = block({ state: "out" });
    const earlier = block({
      blockId: "b9",
      reservationId: "r9",
      blockStart: at(T0),
      blockEnd: at(T0 + D),
    });
    const to = row({ unitId: "u2", blocks: [earlier] });
    expect(planMove({ bar, from, to, now: new Date(T0 + D + H), canEdit: true })).toMatchObject({
      ok: true,
      kind: "swap",
    });
    expect(planMove({ bar, from, to, now: new Date(T0 + 2 * H), canEdit: true })).toMatchObject({
      ok: false,
      refusal: { reason: "taken" },
    });
  });

  it("onto a vehicle in repair, marked lost, at another place or not a vehicle: refused", () => {
    const bar = block();
    expect(
      planMove({ bar, from, to: row({ unitId: "u2", status: "maintenance" }), now, canEdit: true }),
    ).toEqual({ ok: false, refusal: { reason: "vehicle_unavailable", status: "maintenance" } });
    expect(
      planMove({ bar, from, to: row({ unitId: "u2", status: "lost" }), now, canEdit: true }),
    ).toEqual({ ok: false, refusal: { reason: "vehicle_unavailable", status: "lost" } });
    expect(
      planMove({ bar, from, to: row({ unitId: "u2", locationId: "p2" }), now, canEdit: true }),
    ).toEqual({ ok: false, refusal: { reason: "other_place" } });
    expect(
      planMove({ bar, from, to: row({ unitId: "u2", productType: "gear" }), now, canEdit: true }),
    ).toEqual({ ok: false, refusal: { reason: "not_a_vehicle" } });
  });

  it("returned bookings and downtime are not moved; read-only members move nothing", () => {
    const to = row({ unitId: "u2" });
    expect(planMove({ bar: block({ state: "returned" }), from, to, now, canEdit: true })).toEqual({
      ok: false,
      refusal: { reason: "not_movable" },
    });
    expect(
      planMove({ bar: block({ kind: "downtime", reservationId: null }), from, to, now, canEdit: true }),
    ).toEqual({ ok: false, refusal: { reason: "not_movable" } });
    expect(planMove({ bar: block(), from, to, now, canEdit: false })).toEqual({
      ok: false,
      refusal: { reason: "read_only" },
    });
  });
});

describe("drag the end (extend or shorten)", () => {
  it("before pickup, later: Change dates with the new end (re-priced in the dialog)", () => {
    expect(planResize({ bar: block(), row: row(), deltaMs: D, canEdit: true })).toEqual({
      ok: true,
      kind: "change_dates",
      orderId: "o1",
      rentalId: "n1",
      endsAt: at(T0 + 3 * D),
    });
  });

  it("before pickup, earlier: Change dates too (the dialog asks about a special price)", () => {
    expect(planResize({ bar: block(), row: row(), deltaMs: -D, canEdit: true })).toMatchObject({
      ok: true,
      kind: "change_dates",
      endsAt: at(T0 + D),
    });
  });

  it("out, later: Extend", () => {
    expect(
      planResize({ bar: block({ state: "out" }), row: row(), deltaMs: 2 * H, canEdit: true }),
    ).toEqual({
      ok: true,
      kind: "extend",
      orderId: "o1",
      rentalId: "n1",
      endsAt: at(T0 + 2 * D + 2 * H),
    });
  });

  it("out, earlier: refused (a return, on the order page)", () => {
    expect(
      planResize({ bar: block({ state: "out" }), row: row(), deltaMs: -H, canEdit: true }),
    ).toEqual({ ok: false, refusal: { reason: "out_shorter" } });
  });

  it("out, dragged back past its own pickup: still out_shorter (a return, not a date change)", () => {
    expect(
      planResize({ bar: block({ state: "out" }), row: row(), deltaMs: -2 * D, canEdit: true }),
    ).toEqual({ ok: false, refusal: { reason: "out_shorter" } });
  });

  it("to or before the pickup: refused", () => {
    expect(planResize({ bar: block(), row: row(), deltaMs: -2 * D, canEdit: true })).toEqual({
      ok: false,
      refusal: { reason: "end_before_start" },
    });
  });

  it("later into the next booking on the same vehicle (its buffer counted): refused naming it", () => {
    const next = block({
      blockId: "b2",
      reservationId: "r2",
      orderId: "o2",
      number: 40,
      startsAt: at(T0 + 3 * D),
      endsAt: at(T0 + 4 * D),
      blockStart: at(T0 + 3 * D),
      blockEnd: at(T0 + 4 * D + H),
    });
    const r = row({ blocks: [block(), next] });
    // A day later ends at T0+3D, plus the hour's buffer: into #40.
    expect(planResize({ bar: block(), row: r, deltaMs: D, canEdit: true })).toMatchObject({
      ok: false,
      refusal: { reason: "taken", number: 40 },
    });
    // 23 hours later leaves exactly the buffer: free.
    expect(planResize({ bar: block(), row: r, deltaMs: D - H, canEdit: true })).toMatchObject({
      ok: true,
      kind: "change_dates",
    });
  });

  it("no move, or a read-only member: nothing / refused", () => {
    expect(planResize({ bar: block(), row: row(), deltaMs: 0, canEdit: true })).toEqual({
      ok: true,
      kind: "none",
    });
    expect(planResize({ bar: block(), row: row(), deltaMs: H, canEdit: false })).toEqual({
      ok: false,
      refusal: { reason: "read_only" },
    });
  });
});

describe("what can be dragged", () => {
  it("held, reserved and out bookings, by members who may", () => {
    for (const state of ["held", "reserved", "out"] as const)
      expect(draggable(block({ state }), true)).toBe(true);
    expect(draggable(block({ state: "returned" }), true)).toBe(false);
    expect(draggable(block({ kind: "downtime", reservationId: null }), true)).toBe(false);
    expect(draggable(block(), false)).toBe(false);
  });

  it("blockInWay leaves out the bar's own reservation", () => {
    const own = block();
    const twin = block({ blockId: "b1b" }); // the same reservation on another block
    expect(blockInWay(row({ blocks: [own, twin] }), T0, T0 + D, own)).toBeNull();
  });
});

describe("the month calendar", () => {
  it("lists each booking once, a pickup on its first day and a return on its last, in the shop's zone", () => {
    const b = block({ startsAt: "2030-03-10T17:30:00Z", endsAt: "2030-03-12T03:00:00Z" });
    const twin = block({ ...b, blockId: "b1b" });
    const repair = block({ blockId: "d", kind: "downtime", reservationId: null });
    const days = dayItems(
      {
        rows: [row({ blocks: [b, twin, repair] })],
        unassigned: [
          {
            reservationId: "r7",
            orderId: "o7",
            number: 7,
            rentalId: "n7",
            productId: "click",
            productName: "Honda Click 160",
            startsAt: "2030-03-12T02:00:00Z",
            endsAt: "2030-03-13T02:00:00Z",
            shortage: 1,
            state: "reserved",
            customerName: null,
          },
        ],
      },
      "Asia/Bangkok",
    );
    // 17:30 UTC on the 10th is 00:30 on the 11th in Bangkok.
    expect(days.get("2030-03-10")).toBeUndefined();
    expect(days.get("2030-03-11")).toEqual([
      expect.objectContaining({ kind: "pickup", number: 12, plate: "DEMO-006" }),
    ]);
    expect(days.get("2030-03-12")?.map((x) => [x.kind, x.number])).toEqual([
      ["pickup", 7],
      ["return", 12],
    ]);
    expect(days.get("2030-03-13")?.map((x) => x.kind)).toEqual(["return"]);
  });

  it("lays a month out in Monday-first weeks", () => {
    const weeks = monthWeeks(2030, 3); // 1 March 2030 is a Friday
    expect(weeks[0]).toEqual([null, null, null, null, "2030-03-01", "2030-03-02", "2030-03-03"]);
    expect(weeks.flat().filter(Boolean)).toHaveLength(31);
    expect(weeks.every((w) => w.length === 7)).toBe(true);
  });
});

describe("the address", () => {
  it("reads the view, a day and a month, refusing anything else", () => {
    expect(parseView("month")).toBe("month");
    expect(parseView("x")).toBe("timeline");
    expect(parseView(undefined)).toBe("timeline");
    expect(parseDay("2030-02-28")).toBe("2030-02-28");
    expect(parseDay("2030-02-30")).toBeNull();
    expect(parseDay("tomorrow")).toBeNull();
    expect(parseMonth("2030-12")).toEqual({ year: 2030, month: 12 });
    expect(parseMonth("2030-13")).toBeNull();
    expect(parseMonth(["2030-01"])).toBeNull();
  });
});
