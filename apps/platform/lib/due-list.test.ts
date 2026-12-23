/**
 * Fleet care 7 (issue 337): what is due across the shop, from one
 * service_basis() answer: which vehicles are listed, in what order, what a
 * filter leaves, and which day of the Dashboard each one belongs to.
 */
import { describe, expect, it } from "vitest";
import {
  dueTasks,
  dueVehicles,
  filterDue,
  lateOrder,
  noDueFilter,
  parseDueFilter,
  serviceDay,
  toTick,
  vehicleStates,
  worstDue,
  withoutSchedule,
} from "./due-list";
import type { ServiceBasis, ServiceBasisUnit } from "./service-basis";

const NOW = new Date("2035-03-10T05:00:00Z");
const TASKS = ["oil", "brakes", "belt"];

type Limits = {
  km?: number;
  days?: number;
  warnKm?: number | null;
  warnDays?: number | null;
};
type Made = {
  id: string;
  km?: number;
  place?: string;
  out?: string;
  /** Per task: its limits, and what it counts from (day, km). */
  tasks: { task: string; limits: Limits; on?: string; km?: number }[];
};

function basisOf(units: Made[]): ServiceBasis {
  const basis: ServiceBasis = {
    ok: true,
    as_of: NOW.toISOString(),
    defaults: { warn_km: 300, warn_days: 7 },
    tasks: Object.fromEntries(
      TASKS.map((code, i) => [code, { code, name: null, position: i + 1 }]),
    ),
    schedules: {},
    locations: {
      bangkok: { time_zone: "Asia/Bangkok" },
      auckland: { time_zone: "Pacific/Auckland" },
      honolulu: { time_zone: "Pacific/Honolulu" },
    },
    units: [],
  };
  for (const made of units) {
    const unit: ServiceBasisUnit = {
      unit_id: made.id,
      product_id: "p",
      location_id: made.place ?? "bangkok",
      status: "active",
      current_km: made.km ?? 10_000,
      out_until: made.out ?? null,
      tasks: [],
    };
    for (const { task, limits, on, km } of made.tasks) {
      const id = `${made.id}-${task}`;
      basis.schedules[id] = {
        task_id: task,
        on: "product",
        every_km: limits.km ?? null,
        every_days: limits.days ?? null,
        every_months: null,
        warn_km: limits.warnKm ?? null,
        warn_days: limits.warnDays ?? null,
      };
      unit.tasks.push({
        schedule_id: id,
        counted_from: {
          on: on ?? "2035-03-01",
          km: km ?? 10_000,
          kind: "start",
        },
      });
    }
    basis.units.push(unit);
  }
  return basis;
}
/** A task with `left` km to go (below 0: past it). */
const byKm = (task: string, left: number) => ({
  task,
  limits: { km: 3000 },
  km: 10_000 - (3000 - left),
});
/** A task with `left` days to go, counted from 1 March (today is the 10th). */
const byDate = (task: string, left: number) => ({
  task,
  limits: { days: 9 + left },
});
const plates = (units: Made[]) => new Map(units.map(({ id }) => [id, id]));
const listed = (units: Made[]) =>
  dueVehicles(vehicleStates(basisOf(units), NOW), plates(units));

describe("which vehicles are listed", () => {
  it("one entry per vehicle with something overdue, due or due soon, its tasks worst first; a fine one is left out", () => {
    const list = listed([
      {
        id: "a",
        tasks: [byKm("oil", 200), byKm("brakes", -1), byKm("belt", 2000)],
      },
      { id: "b", tasks: [byKm("oil", 301)] },
    ]);
    expect(list.map((v) => v.unitId)).toEqual(["a"]);
    expect(dueTasks(list[0]!).map((t) => [t.taskId, t.state.state])).toEqual([
      ["brakes", "overdue"],
      ["oil", "due_soon"],
    ]);
    expect(worstDue(list[0]!)).toBe("overdue");
  });

  it("a vehicle this page has no plate for is still listed", () => {
    const basis = basisOf([{ id: "new", tasks: [byKm("oil", -5)] }]);
    expect(dueVehicles(vehicleStates(basis, NOW), new Map())).toHaveLength(1);
  });

  it("a shop with no schedule: nothing is due, and its vehicles are counted as having none", () => {
    const basis = basisOf([
      { id: "a", tasks: [] },
      { id: "b", tasks: [byKm("oil", 5)] },
    ]);
    expect(withoutSchedule(basis)).toBe(1);
    expect(
      dueVehicles(
        vehicleStates(basisOf([{ id: "a", tasks: [] }]), NOW),
        new Map(),
      ),
    ).toEqual([]);
  });

  it("today is the day at each vehicle's place", () => {
    // 05:00 UTC on the 10th: still the 9th in Honolulu.
    const task = { task: "oil", limits: { days: 9, warnDays: 0 } };
    const list = listed([
      { id: "bangkok", tasks: [task] },
      { id: "honolulu", place: "honolulu", tasks: [task] },
    ]);
    expect(list.map((v) => [v.unitId, worstDue(v)])).toEqual([
      ["bangkok", "due"],
    ]);
  });
});

describe("the order", () => {
  it("overdue first, then due, then due soon; within each what comes soonest, a distance counting as now", () => {
    const list = listed([
      { id: "soon-6-days", tasks: [byDate("oil", 6)] },
      { id: "soon-2-days", tasks: [byDate("oil", 2)] },
      { id: "soon-250-km", tasks: [byKm("oil", 250)] },
      { id: "soon-20-km", tasks: [byKm("oil", 20)] },
      { id: "due-today", tasks: [byDate("oil", 0)] },
      { id: "over-1-km", tasks: [byKm("oil", -1)] },
      { id: "over-900-km", tasks: [byKm("oil", -900)] },
      { id: "over-3-days", tasks: [byDate("oil", -3)] },
    ]);
    expect(list.map((v) => v.unitId)).toEqual([
      "over-900-km",
      "over-1-km",
      "over-3-days",
      "due-today",
      "soon-20-km",
      "soon-250-km",
      "soon-2-days",
      "soon-6-days",
    ]);
  });

  it("among the overdue: over by distance first, the most over first, then by days; over by both counts by its distance", () => {
    const list = listed([
      { id: "2-days", tasks: [byDate("oil", -2)] },
      { id: "6-days", tasks: [byDate("oil", -6)] },
      { id: "both", tasks: [byDate("oil", -8), byKm("belt", -50)] },
      {
        id: "both-in-one-task",
        tasks: [{ task: "oil", limits: { km: 3000, days: 2 }, km: 6_940 }],
      },
      { id: "5000-km", tasks: [byKm("oil", -5000)] },
      // Its distance is only near: it is over by its days.
      { id: "5-days-and-near", tasks: [byDate("oil", -5), byKm("belt", 5)] },
    ]);
    expect(list.map((v) => v.unitId)).toEqual([
      "5000-km",
      "both-in-one-task",
      "both",
      "6-days",
      "5-days-and-near",
      "2-days",
    ]);
  });

  it("the same: by plate, as a person counts", () => {
    const units = ["b", "a"].map((id) => ({ id, tasks: [byKm("oil", 0)] }));
    const names = new Map([
      ["a", "AB 10"],
      ["b", "AB 9"],
    ]);
    expect(
      dueVehicles(vehicleStates(basisOf(units), NOW), names).map(
        (v) => v.unitId,
      ),
    ).toEqual(["b", "a"]);
  });
});

describe("the filters", () => {
  const units = [
    { id: "a", tasks: [byKm("oil", -5), byKm("brakes", 100)] },
    { id: "b", place: "auckland", tasks: [byKm("oil", 100)] },
  ];
  const left = (part: object) =>
    filterDue(listed(units), { ...noDueFilter, ...part }).map((v) => v.unitId);

  it("state and task are asked of the same task", () => {
    expect(left({})).toEqual(["a", "b"]);
    expect(left({ state: "overdue" })).toEqual(["a"]);
    expect(left({ task: "oil" })).toEqual(["a", "b"]);
    expect(left({ task: "brakes", state: "overdue" })).toEqual([]);
    expect(left({ location: "auckland" })).toEqual(["b"]);
  });

  it("a task that is fine doesn't match", () => {
    const list = listed([
      { id: "a", tasks: [byKm("oil", -5), byKm("belt", 2000)] },
    ]);
    expect(filterDue(list, { ...noDueFilter, task: "belt" })).toEqual([]);
  });

  it("an address with something unknown filters nothing: no vehicle is hidden by a typing error", () => {
    const known = { tasks: ["oil"], locations: ["bangkok"] };
    expect(
      parseDueFilter(
        { state: "fine", task: "nope", location: ["bangkok"] },
        known,
      ),
    ).toEqual(noDueFilter);
    expect(
      parseDueFilter(
        { state: "due_soon", task: "oil", location: "bangkok" },
        known,
      ),
    ).toEqual({ state: "due_soon", task: "oil", location: "bangkok" });
  });
});

describe("the day on the Dashboard", () => {
  const day = (...tasks: Made["tasks"]) =>
    serviceDay(vehicleStates(basisOf([{ id: "a", tasks }]), NOW)[0]!);

  it("a task by date on its date, whatever its warning; overdue is late; too far out is nowhere", () => {
    expect(day(byDate("oil", -1))).toMatchObject({
      tab: "late",
      date: "2035-03-09",
    });
    expect(day(byDate("oil", 0))).toMatchObject({ tab: "today" });
    expect(day(byDate("oil", 1))).toMatchObject({ tab: "tomorrow" });
    expect(day(byDate("oil", 2))).toMatchObject({
      tab: "upcoming",
      date: "2035-03-12",
    });
    expect(day(byDate("oil", 8))).toMatchObject({
      tab: "upcoming",
      date: "2035-03-18",
    });
    expect(day(byDate("oil", 9))).toBeNull();
    expect(
      day({ task: "oil", limits: { days: 12, warnDays: 0 } }),
    ).toMatchObject({ tab: "upcoming" });
  });

  it("a distance that is due or due soon is today's; one that is fine is nowhere", () => {
    expect(day(byKm("oil", 0))).toMatchObject({ tab: "today", date: null });
    expect(day(byKm("oil", 300))).toMatchObject({ tab: "today", date: null });
    expect(day(byKm("oil", 301))).toBeNull();
    expect(day(byKm("oil", -1))).toMatchObject({ tab: "late", date: null });
  });

  it("both limits: near by distance is today, though its date is days away", () => {
    expect(
      day({ task: "oil", limits: { km: 3000, days: 14 }, km: 7100 }),
    ).toMatchObject({ tab: "today" });
    expect(
      day({ task: "oil", limits: { km: 3000, days: 14 }, km: 9000 }),
    ).toMatchObject({ tab: "upcoming" });
  });

  it("overdue by distance with a date still to come: late, and no date that isn't past", () => {
    expect(
      day({ task: "oil", limits: { km: 3000, days: 14 }, km: 6000 }),
    ).toMatchObject({ tab: "late", date: null });
  });

  it("one item per vehicle, on its most urgent day, naming every task that is due or on the board", () => {
    const item = day(byDate("oil", 3), byKm("brakes", -10), byKm("belt", 2000));
    expect(item!.tab).toBe("late");
    expect(item!.tasks.map((t) => t.taskId)).toEqual(["brakes", "oil"]);
  });
});

describe("the order under Late", () => {
  it("only the overdue, in the due list's order, and which of them are over by distance", () => {
    const units: Made[] = [
      { id: "2-days", tasks: [byDate("oil", -2)] },
      { id: "both", tasks: [byDate("oil", -8), byKm("belt", -50)] },
      { id: "due", tasks: [byKm("oil", 0)] },
      { id: "900-km", tasks: [byKm("oil", -900)] },
      { id: "5-days-and-near", tasks: [byDate("oil", -5), byKm("belt", 5)] },
    ];
    const vehicles = vehicleStates(basisOf(units), NOW);
    expect([...lateOrder(vehicles, plates(units))]).toEqual([
      ["900-km", { distance: true, order: 0 }],
      ["both", { distance: true, order: 1 }],
      ["5-days-and-near", { distance: false, order: 2 }],
      ["2-days", { distance: false, order: 3 }],
    ]);
  });
});

describe("the ticks of a new job", () => {
  it("what is overdue or due; never one that is only due soon", () => {
    const [vehicle] = vehicleStates(
      basisOf([
        {
          id: "a",
          tasks: [byKm("oil", -5), byKm("brakes", 0), byKm("belt", 5)],
        },
      ]),
      NOW,
    );
    expect(toTick(vehicle!, new Set())).toEqual(["oil", "brakes"]);
    // An open job says that this one isn't finished.
    expect(toTick(vehicle!, new Set(["oil", "belt"]))).toEqual(["brakes"]);
    // The open jobs were not read: nothing is known to be unfinished.
    expect(toTick(vehicle!, null)).toEqual([]);
  });
});
