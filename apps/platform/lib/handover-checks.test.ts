/**
 * Check-out PR 2: the rules of the pickup and Return dialogs' odometer and
 * fuel fields, and of "Driven" on the order page (lib/handover-checks.ts).
 * The dialogs keep their state in handoverChecks(), so what staff typed, what
 * is asked and when Confirm waits are tested here without a browser.
 */
import { describe, expect, it } from "vitest";
import {
  changesTheRecord,
  checkRequest,
  checksReady,
  checksToSend,
  drivenBetween,
  formatReading,
  fuelDifference,
  handoverChecks,
  type CheckRecord,
  type ChecksAction,
  type ChecksState,
  type HandoverSetup,
  type HandoverVehicle,
  lowerAsked,
  odometerStays,
  startChecks,
  startOf,
  swapRefusalFor,
  loadsAgain,
  staysOpen,
  totalDriven,
  withYes,
} from "./handover-checks";
import { oneAtATime } from "./one-at-a-time";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const vehicle = (n: number, more: Partial<HandoverVehicle> = {}): HandoverVehicle => ({
  rentalId: ID(n),
  unitId: `unit-${n}`,
  name: `Bike ${n}`,
  plate: `P-${n}`,
  currentKm: 12_000,
  lastReadingAt: null,
  out: null,
  ...more,
});
const setup = (vehicles: HandoverVehicle[], unit: "km" | "mi" = "km"): HandoverSetup => ({
  unit,
  vehicles,
});
const after = (state: ChecksState, ...actions: ChecksAction[]) =>
  actions.reduce(handoverChecks, state);
const loaded = (...vehicles: HandoverVehicle[]) =>
  after(startChecks, { type: "loaded", setup: setup(vehicles) });
const type = (n: number, odometer: string): ChecksAction => ({
  type: "edit",
  rentalId: ID(n),
  patch: { odometer },
});
const edit = (n: number, patch: Extract<ChecksAction, { type: "edit" }>["patch"]): ChecksAction => ({
  type: "edit",
  rentalId: ID(n),
  patch,
});
const refused = (refusal: Record<string, unknown>): ChecksAction => ({
  type: "refused",
  refusal: { ok: false, reason: "", ...refusal } as never,
});

describe("Confirm waits (plan 1.1, 5.1; point 3)", () => {
  it("until the last readings are loaded, and while they are loaded again", () => {
    expect(checksReady(startChecks)).toBe(false);
    const typed = after(loaded(vehicle(1)), type(1, "12100"));
    expect(checksReady(typed)).toBe(true);
    expect(checksReady(after(typed, { type: "loading" }))).toBe(false);
    expect(checksReady(after(typed, { type: "loadFailed" }))).toBe(false);
  });

  it("for a reading, or No reading with a reason, of every vehicle", () => {
    let s = loaded(vehicle(1), vehicle(2));
    expect(checksReady(s)).toBe(false);
    s = after(s, type(1, "12100"));
    expect(checksReady(s)).toBe(false);
    s = after(s, edit(2, { noReading: true }));
    expect(checksReady(s)).toBe(false);
    s = after(s, edit(2, { reason: "   " }));
    expect(checksReady(s)).toBe(false);
    s = after(s, edit(2, { reason: "odometer broken" }));
    expect(checksReady(s)).toBe(true);
  });

  it("not for a reading that is no number", () => {
    expect(checksReady(after(loaded(vehicle(1)), type(1, "12,5")))).toBe(false);
    expect(checksReady(after(loaded(vehicle(1)), type(1, "-5")))).toBe(false);
  });

  it("not at all when no vehicle with a unit is handed over (gear, or a line with no unit)", () => {
    expect(checksReady(loaded())).toBe(true);
    expect(checksToSend(loaded())).toBeNull();
  });
});

describe("fuel (point 2, E3)", () => {
  it("nobody touched never blocks Confirm and is sent as no fuel", () => {
    const s = after(loaded(vehicle(1)), type(1, "12100"));
    expect(checksReady(s)).toBe(true);
    expect(checksToSend(s)?.[0].fuel).toBeNull();
    expect(checkRequest(checksToSend(s)![0], true)).not.toHaveProperty("fuel");
  });

  it("Empty is a level, not 'not touched', and it can be cleared again", () => {
    const empty = after(loaded(vehicle(1)), type(1, "12100"), edit(1, { fuel: 0 }));
    expect(checkRequest(checksToSend(empty)![0], true)).toMatchObject({ fuel: 0 });
    const cleared = after(empty, edit(1, { fuel: null }));
    expect(checksToSend(cleared)?.[0].fuel).toBeNull();
  });
});

describe("a lower reading is a question (point 4)", () => {
  it("asked before Confirm when it is below the last reading, and Confirm waits for the tick", () => {
    const s = after(loaded(vehicle(1)), type(1, "11900"));
    expect(lowerAsked(s, ID(1))).toBe(true);
    expect(checksReady(s)).toBe(false);
    const yes = after(s, edit(1, { confirmLower: true }));
    expect(checksReady(yes)).toBe(true);
    expect(checksToSend(yes)?.[0].confirmLower).toBe(true);
  });

  it("the same or a higher reading is not asked about and never sent as confirmed", () => {
    for (const reading of ["12000", "12000.1"]) {
      const s = after(loaded(vehicle(1)), type(1, reading));
      expect(lowerAsked(s, ID(1))).toBe(false);
      expect(checksToSend(s)?.[0].confirmLower).toBe(false);
    }
  });

  // 100.0 km shows as 62.1 mi, and 62.1 mi is 99.9 km.
  it("in miles, a number that shows the same as the vehicle's is that reading: not asked, and the database's question is answered", async () => {
    const miles = after(startChecks, {
      type: "loaded",
      setup: setup([vehicle(1, { currentKm: 100 }), vehicle(2, { currentKm: 100 })], "mi"),
    });
    const s = after(miles, type(1, "62.1"), type(2, "63"));
    expect(lowerAsked(s, ID(1))).toBe(false);
    expect(checksReady(s)).toBe(true);
    const sent = checksToSend(s)!;
    expect(sent.map((c) => c.confirmLower)).toEqual([false, false]);
    const send = async (currents: number[]) => {
      const seen: unknown[][] = [];
      const answer = await withYes(sent, sent.map((c) => checkRequest(c, true)!), async (checks) => {
        seen.push(checks.map((c) => c.confirm_lower ?? false));
        const i = checks.findIndex((c, n) => !c.confirm_lower && (c.odometer_km as number) < currents[n]);
        return i < 0
          ? { ok: true }
          : { ok: false, reason: "lower_reading", rental_id: ID(i + 1), current: currents[i] };
      });
      return { seen, answer };
    };
    expect(await send([100, 100])).toEqual({ seen: [[false, false], [true, false]], answer: { ok: true } });
    // It shows 62.2 by now: a question.
    expect(await send([100.1, 100])).toMatchObject({ seen: [[false, false]], answer: { ok: false, current: 100.1 } });
    // So does a tenth of a mile less.
    expect(lowerAsked(after(s, type(1, "62")), ID(1))).toBe(true);
  });

  it("typing another reading takes the tick back", () => {
    const s = after(
      loaded(vehicle(1)),
      type(1, "11900"),
      edit(1, { confirmLower: true }),
      type(1, "1190"),
    );
    expect(checksReady(s)).toBe(false);
    expect(checksToSend(s)?.[0].confirmLower).toBe(false);
  });

  it("the vehicle's reading moved while the dialog was open: the answer's figure is asked about, everything typed kept", () => {
    const s = after(
      loaded(vehicle(1), vehicle(2)),
      type(1, "12100"),
      edit(1, { fuel: 6 }),
      type(2, "12050"),
      refused({ reason: "lower_reading", rental_id: ID(1), unit_id: "unit-1", current: 12_500 }),
    );
    expect(s.setup?.vehicles[0].currentKm).toBe(12_500);
    expect(lowerAsked(s, ID(1))).toBe(true);
    expect(lowerAsked(s, ID(2))).toBe(false);
    expect(s.entries[ID(1)]).toMatchObject({ odometer: "12100", fuel: 6 });
    expect(checksReady(s)).toBe(false);
  });

  it("several vehicles ask one after the other, and the first yes is kept", () => {
    const s = after(
      loaded(vehicle(1), vehicle(2)),
      type(1, "12100"),
      type(2, "12050"),
      refused({ reason: "lower_reading", rental_id: ID(1), unit_id: "unit-1", current: 12_500 }),
      edit(1, { confirmLower: true }),
      refused({ reason: "lower_reading", rental_id: ID(2), unit_id: "unit-2", current: 12_600 }),
    );
    expect(checksReady(s)).toBe(false);
    const yes = after(s, edit(2, { confirmLower: true }));
    expect(checksToSend(yes)?.map((c) => c.confirmLower)).toEqual([true, true]);
  });

  it("each yes goes with the reading it was about, and only that one is confirmed", async () => {
    const s = after(
      loaded(vehicle(1), vehicle(2, { currentKm: 12_600 })),
      type(1, "11900"),
      type(2, "12050"),
      edit(1, { confirmLower: true }),
      edit(2, { confirmLower: true }),
    );
    const sent = checksToSend(s)!;
    expect(sent.map((c) => c.confirmedKm)).toEqual([12_000, 12_600]);
    const built = sent.map((c) => checkRequest(c, true)!);
    const seen: unknown[][] = [];
    const vehicles: Record<string, number> = { [ID(1)]: 12_000, [ID(2)]: 12_700 };
    const answer = await withYes(sent, built, async (checks) => {
      seen.push(checks.map((c) => c.confirm_lower ?? false));
      const below = checks.find((c) => !c.confirm_lower)!;
      return {
        ok: false,
        reason: "lower_reading",
        rental_id: below.rental_id,
        current: vehicles[below.rental_id as string],
      };
    });
    expect(seen).toEqual([[false, false], [true, false]]);
    expect(answer).toMatchObject({ rental_id: ID(2), current: 12_700 });
  });

  it("without the vehicle or the figure it is asked in general words, and only a yes marks every entry", () => {
    const asked = after(
      loaded(vehicle(1), vehicle(2)),
      type(1, "12100"),
      type(2, "12050"),
      refused({ reason: "lower_reading", line: null }),
    );
    expect(asked.generalAsk).toBe(true);
    expect(checksReady(asked)).toBe(false);
    expect(checksToSend(asked)?.map((c) => c.confirmLower)).toEqual([false, false]);
    const yes = after(asked, { type: "general", yes: true });
    expect(checksReady(yes)).toBe(true);
    expect(checksToSend(yes)?.map((c) => c.confirmLower)).toEqual([true, true]);
    // It named no reading, so the yes is about none.
    expect(checksToSend(yes)?.some((c) => "confirmedKm" in c)).toBe(false);
    // Another reading is another question.
    const changed = after(yes, type(2, "12200"));
    expect(checksToSend(changed)?.map((c) => c.confirmLower)).toEqual([false, false]);
  });

  it("a vehicle with no reading is never marked as confirmed", () => {
    const s = after(
      loaded(vehicle(1), vehicle(2)),
      type(1, "12100"),
      edit(2, { noReading: true, reason: "odometer broken" }),
      refused({ reason: "lower_reading" }),
      { type: "general", yes: true },
    );
    expect(checksToSend(s)?.map((c) => c.confirmLower)).toEqual([true, false]);
  });

  it("a return dated strictly before the vehicle's latest reading asks nothing (plan 1.2); at it or after it asks", () => {
    const s = after(
      loaded(vehicle(1, { lastReadingAt: "2026-12-20T10:00:00.000Z" })),
      type(1, "11900"),
    );
    expect(checksReady(s, new Date("2026-12-20T09:59:59.000Z"))).toBe(true);
    expect(checksToSend(s, new Date("2026-12-20T09:59:59.000Z"))?.[0].confirmLower).toBe(false);
    expect(checksReady(s, new Date("2026-12-20T10:00:00.000Z"))).toBe(false);
    expect(checksReady(s, new Date("2026-12-20T11:00:00.000Z"))).toBe(false);
  });

  it("the database asks anyway: the date no longer excuses it", () => {
    const early = new Date("2026-12-20T09:00:00.000Z");
    const s = after(
      loaded(vehicle(1, { lastReadingAt: "2026-12-20T10:00:00.000Z" })),
      type(1, "11900"),
      refused({ reason: "lower_reading", rental_id: ID(1), unit_id: "unit-1", current: 12_000 }),
    );
    expect(checksReady(s, early)).toBe(false);
  });
});

describe("try_again (point 6; plan 5.1)", () => {
  const typed = after(
    loaded(vehicle(1), vehicle(2)),
    type(1, "12100"),
    edit(1, { fuel: 3 }),
    edit(2, { noReading: true, reason: "odometer broken" }),
  );

  it("keeps the dialog open, as the other answers about the readings do; any other refusal does not", () => {
    for (const reason of ["try_again", "lower_reading", "check_missing", "check_mismatch", "no_answer"])
      expect(staysOpen(reason), reason).toBe(true);
    for (const reason of ["blocked", "not_booked", "before_pickup_time"])
      expect(staysOpen(reason), reason).toBe(false);
  });

  it("no answer changes nothing typed, and nothing is loaded again: the vehicle may be out by now", () => {
    expect(after(typed, refused({ reason: "no_answer" }))).toEqual(typed);
    expect(loadsAgain("no_answer")).toBe(false);
  });

  it("keeps everything typed when the unit is the same", () => {
    const s = after(typed, refused({ reason: "try_again" }), { type: "loading" }, {
      type: "loaded",
      setup: setup([vehicle(1), vehicle(2)]),
    });
    expect(s.entries).toEqual(typed.entries);
    expect(s.unitChanged).toBeNull();
    expect(checksReady(s)).toBe(true);
  });

  it("the shop's unit changed: said, the reading empty in the new unit, never converted; the rest kept", () => {
    const s = after(typed, { type: "loading" }, {
      type: "loaded",
      setup: setup([vehicle(1), vehicle(2)], "mi"),
    });
    expect(s.unitChanged).toEqual({ from: "km", to: "mi" });
    expect(s.entries[ID(1)]).toMatchObject({ odometer: "", fuel: 3 });
    expect(s.entries[ID(2)]).toMatchObject({ noReading: true, reason: "odometer broken" });
    expect(checksReady(s)).toBe(false);
  });

  it("another vehicle on the rental now: its fields start empty", () => {
    const s = after(typed, {
      type: "loaded",
      setup: setup([vehicle(1, { unitId: "unit-9" }), vehicle(2)]),
    });
    expect(s.entries[ID(1)]).toMatchObject({ odometer: "", fuel: null });
    expect(s.entries[ID(2)]).toEqual(typed.entries[ID(2)]);
  });

  it("a yes to one figure is not a yes to another: the vehicle's reading moved, so it is asked again", () => {
    const yes = after(loaded(vehicle(1)), type(1, "11900"), edit(1, { confirmLower: true }));
    const s = after(yes, { type: "loaded", setup: setup([vehicle(1, { currentKm: 15_000 })]) });
    expect(checksReady(s)).toBe(false);
  });
});

describe("what is sent (point 7: km is toKm()'s)", () => {
  const sent = { rentalId: ID(1), odometer: 12_240, unit: "km", fuel: 6, confirmLower: false, reason: null };

  it("a reading in km: the three keys together, no confirm_lower and no null", () => {
    expect(checkRequest(sent, true)).toEqual({
      rental_id: ID(1),
      odometer_km: 12_240,
      odometer_typed: 12_240,
      odometer_unit: "km",
      fuel: 6,
    });
  });

  it("a reading in miles: km = round(typed × 1.609344, 1)", () => {
    expect(checkRequest({ ...sent, odometer: 7605.5, unit: "mi", fuel: null }, false)).toEqual({
      odometer_km: 12_239.9,
      odometer_typed: 7605.5,
      odometer_unit: "mi",
    });
  });

  it("a reason instead of a reading, trimmed; fuel beside it", () => {
    expect(checkRequest({ ...sent, odometer: null, reason: " broken " }, false)).toEqual({
      no_reading_reason: "broken",
      fuel: 6,
    });
  });

  it("confirm_lower only after a yes", () => {
    expect(checkRequest({ ...sent, confirmLower: true }, false)).toMatchObject({ confirm_lower: true });
  });

  it("anything else is refused before the database sees it", () => {
    for (const bad of [
      null,
      "x",
      [],
      { ...sent, odometer: null },
      { ...sent, reason: "both" },
      { ...sent, odometer: null, reason: "  " },
      { ...sent, odometer: null, reason: "x".repeat(201) },
      { ...sent, odometer: 1.25 },
      { ...sent, odometer: -1 },
      { ...sent, odometer: "12" },
      { ...sent, unit: "furlong" },
      { ...sent, fuel: 9 },
      { ...sent, fuel: 1.5 },
      { ...sent, confirmLower: "yes" },
      { ...sent, rentalId: "x" },
    ])
      expect(checkRequest(bad, true), JSON.stringify(bad)).toBeNull();
  });
});

const record = (typed: number | null, unit: "km" | "mi" = "km", more: Partial<CheckRecord> = {}): CheckRecord => ({
  km: typed === null ? null : unit === "mi" ? Math.round(typed * 16.09344) / 10 : typed,
  typed,
  unit: typed === null ? null : unit,
  fuel: null,
  reason: null,
  at: "2026-12-20T10:00:00Z",
  by: "Ploy",
  ...more,
});

describe("Driven (plan 1.2, 1.4, 1.6; point 7)", () => {
  it("is the difference in the unit both were typed in, to 0.1", () => {
    expect(drivenBetween(record(12_000), record(12_350))).toMatchObject({ value: 350, unit: "km" });
    expect(drivenBetween(record(7000.1, "mi"), record(7218.5, "mi"))).toMatchObject({ value: 218.4, unit: "mi" });
  });

  it("falls back to km when the shop changed its unit between the two", () => {
    expect(drivenBetween(record(12_000), record(7600, "mi"))).toEqual({ value: 231, unit: "km", km: 231 });
  });

  it("can't be worked out below the check-out reading, or without either reading", () => {
    expect(drivenBetween(record(12_000), record(11_900))).toBeNull();
    expect(drivenBetween(record(null), record(12_350))).toBeNull();
    expect(drivenBetween(record(12_000), record(null))).toBeNull();
    expect(drivenBetween(null, record(12_350))).toBeNull();
    expect(drivenBetween(record(12_000), null)).toBeNull();
  });

  it("a rental's total is the sum of its vehicles', in km when they differ, or can't be worked out", () => {
    const a = { out: record(100), in: record(150) };
    const b = { out: record(200), in: record(225.5) };
    const miles = { out: record(10, "mi"), in: record(20, "mi") };
    expect(totalDriven([a, b])).toMatchObject({ value: 75.5, unit: "km" });
    expect(totalDriven([a, miles])).toMatchObject({ value: 66.1, unit: "km" });
    expect(totalDriven([a, { out: null, in: null }])).toBeNull();
  });

  it("the fuel difference is in eighths, and nothing when one was not recorded", () => {
    expect(fuelDifference(record(1, "km", { fuel: 8 }), record(2, "km", { fuel: 6 }))).toBe(-2);
    expect(fuelDifference(record(1), record(2, "km", { fuel: 6 }))).toBeNull();
    expect(fuelDifference(null, record(2, "km", { fuel: 6 }))).toBeNull();
  });

  it("a reading is written in its own unit, never converted", () => {
    expect(formatReading(12_000, "km", "en")).toBe("12,000 km");
    expect(formatReading(7605.5, "mi", "en")).toBe("7,605.5 mi");
  });
});

describe("a double tap (point 9)", () => {
  it("the second is not taken until the first is answered", () => {
    const gate = oneAtATime();
    expect([gate.take(), gate.take()]).toEqual([true, false]);
    gate.release();
    expect(gate.take()).toBe(true);
  });
});

describe("a swap's two readings (check-out PR 3)", () => {
  it("a lower reading is asked of the vehicle the database names, and of no other", () => {
    const lower = { ok: false as const, reason: "lower_reading", rental_id: ID(1) };
    expect(swapRefusalFor({ ...lower, check: "check_in" })).toEqual(["in"]);
    expect(swapRefusalFor({ ...lower, check: "check_out" })).toEqual(["out"]);
    // Not said which, or about both: neither may be a dead end.
    expect(swapRefusalFor(lower)).toEqual(["in", "out"]);
    expect(swapRefusalFor({ ok: false, reason: "try_again" })).toEqual(["in", "out"]);
  });

  it("another vehicle chosen: nothing typed for the first is kept, even while it loads", () => {
    const typed = after(loaded(vehicle(1)), type(1, "12100"));
    const next = after(typed, { type: "reset" });
    expect(next).toEqual(startChecks);
    expect(checksReady(next)).toBe(false);
  });
});

describe("Correct reading (check-out PR 3)", () => {
  const start = { odometer: "120000", noReading: false, reason: "", fuel: 6 };
  const open = (more: Partial<HandoverVehicle> = {}) => loaded(vehicle(1, { currentKm: 120_000, start, ...more }));

  it("starts from the record's own values, and there is nothing to save until one changes", () => {
    const state = open();
    expect(state.entries[ID(1)]).toMatchObject(start);
    expect(checksReady(state)).toBe(true);
    expect(changesTheRecord(state)).toBe(false);
    expect(changesTheRecord(after(state, type(1, "120000.0")))).toBe(false);
    expect(changesTheRecord(after(state, type(1, "12000")))).toBe(true);
    expect(changesTheRecord(after(state, edit(1, { fuel: 5 })))).toBe(true);
    expect(changesTheRecord(after(state, edit(1, { fuel: null })))).toBe(true);
    expect(changesTheRecord(after(state, edit(1, { noReading: true, reason: "broken" })))).toBe(true);
  });

  it("the reading left as it is asks nothing though the vehicle has run on; the database's own question is still asked", () => {
    const state = open({ currentKm: 130_000 });
    expect(lowerAsked(state, ID(1))).toBe(false);
    expect(checksReady(after(state, edit(1, { fuel: 5 })))).toBe(true);
    expect(lowerAsked(after(state, type(1, "12000")), ID(1))).toBe(true);
    const asked = after(state, refused({ reason: "lower_reading", rental_id: ID(1), current: 130_000 }));
    expect(lowerAsked(asked, ID(1))).toBe(true);
  });

  it("a reading turned into No reading leaves the odometer where it is; a record that had none says nothing, and nor does a pickup or a return", () => {
    const none = edit(1, { noReading: true, reason: "broken" });
    expect(odometerStays(open({ hadReading: true }), ID(1))).toBe(false);
    expect(odometerStays(after(open({ hadReading: true }), none), ID(1))).toBe(true);
    expect(odometerStays(after(open({ hadReading: true }), none, edit(1, { noReading: false })), ID(1))).toBe(false);
    expect(odometerStays(after(open({ hadReading: false }), none), ID(1))).toBe(false);
    expect(odometerStays(after(loaded(vehicle(1)), none), ID(1))).toBe(false);
  });

  it("a reading in the unit the shop has left is typed again, never converted", () => {
    const was = { typed: 100, unit: "mi" as const, fuel: 8, reason: null };
    expect(startOf(was, "km")).toEqual({ odometer: "", noReading: false, reason: "", fuel: 8 });
    expect(startOf(was, "mi").odometer).toBe("100");
    expect(startOf({ typed: null, unit: null, fuel: null, reason: "broken" }, "km")).toEqual({
      odometer: "",
      noReading: true,
      reason: "broken",
      fuel: null,
    });
  });
});
