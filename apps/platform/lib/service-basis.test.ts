import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  SERVICE_STATE_CASES,
  type ServiceStateCase,
} from "@mango/core/service-state.cases";
import { serviceStatesFromBasis, type ServiceBasis } from "./service-basis";

/** A basis with one vehicle and one task, built by hand from a shared case. */
function basisOf(
  c: ServiceStateCase,
  defaults = { warn_km: 0, warn_days: 0 },
): ServiceBasis {
  return {
    ok: true,
    as_of: c.now,
    defaults,
    tasks: { "task-1": { code: "oil", name: null, position: 1 } },
    schedules: {
      "schedule-1": { task_id: "task-1", on: "product", ...c.schedule },
    },
    locations: { "place-1": { time_zone: c.time_zone } },
    units: [
      {
        unit_id: "unit-1",
        product_id: "product-1",
        location_id: "place-1",
        status: "active",
        current_km: c.current_km,
        out_until: null,
        tasks: [
          {
            schedule_id: "schedule-1",
            counted_from: { ...c.counted_from, kind: "job" },
          },
        ],
      },
    ],
  };
}

/** In the cases file's own words. */
function run(basis: ServiceBasis, now: string) {
  const [only, ...rest] = serviceStatesFromBasis(basis, new Date(now));
  expect(rest).toEqual([]);
  const s = only!.state;
  return {
    state: s.state,
    decided_by: s.decidedBy,
    today: s.today,
    due_on: s.dueOn,
    due_km: s.dueKm,
    km_used: s.kmUsed,
    km_left: s.kmLeft,
    days_left: s.daysLeft,
    km_state: s.kmState,
    date_state: s.dateState,
  };
}

const OIL_NO_WARNINGS: ServiceStateCase = {
  what: "oil, no warning of its own, 300 km and 7 days left",
  schedule: {
    every_km: 3000,
    every_days: 90,
    every_months: null,
    warn_km: null,
    warn_days: null,
  },
  counted_from: { on: "2035-03-01", km: 10000 },
  current_km: 12700,
  now: "2035-05-23T05:00:00Z",
  time_zone: "Asia/Bangkok",
  expected: {
    state: "fine",
    decided_by: "both",
    today: "2035-05-23",
    due_on: "2035-05-30",
    due_km: 13000,
    km_used: 2700,
    km_left: 300,
    days_left: 7,
    km_state: "fine",
    date_state: "fine",
  },
};

describe("serviceStatesFromBasis: the shared cases, from a basis built by hand", () => {
  it.each(SERVICE_STATE_CASES.map((c) => [c.what, c] as const))(
    "%s",
    (_what, c) => {
      expect(run(basisOf(c), c.now)).toEqual(c.expected);
    },
  );
});

describe("serviceStatesFromBasis: the shop's defaults", () => {
  it("a row with no warning of its own takes the shop's: 300 km and 7 days left is due soon by both", () => {
    expect(run(basisOf(OIL_NO_WARNINGS), OIL_NO_WARNINGS.now)).toEqual(
      OIL_NO_WARNINGS.expected,
    );
    expect(
      run(
        basisOf(OIL_NO_WARNINGS, { warn_km: 300, warn_days: 7 }),
        OIL_NO_WARNINGS.now,
      ),
    ).toEqual({
      ...OIL_NO_WARNINGS.expected,
      state: "due_soon",
      km_state: "due_soon",
      date_state: "due_soon",
    });
  });

  it("a row's own 0 means no warning, whatever the shop's default", () => {
    const c: ServiceStateCase = {
      ...OIL_NO_WARNINGS,
      schedule: { ...OIL_NO_WARNINGS.schedule, warn_km: 0, warn_days: 0 },
    };
    expect(run(basisOf(c, { warn_km: 300, warn_days: 7 }), c.now)).toEqual(
      OIL_NO_WARNINGS.expected,
    );
  });

  it("a row's own warning wins over the shop's", () => {
    const c: ServiceStateCase = {
      ...OIL_NO_WARNINGS,
      schedule: { ...OIL_NO_WARNINGS.schedule, warn_km: 299.9, warn_days: 6 },
    };
    expect(run(basisOf(c, { warn_km: 300, warn_days: 7 }), c.now).state).toBe(
      "fine",
    );
  });
});

describe("serviceStatesFromBasis: the shape", () => {
  it("one answer per vehicle and task, in the basis's order, each with its ids and what it counts from", () => {
    const basis = basisOf(OIL_NO_WARNINGS);
    basis.schedules["schedule-2"] = {
      task_id: "task-2",
      on: "unit",
      every_km: null,
      every_days: null,
      every_months: 12,
      warn_km: null,
      warn_days: null,
    };
    basis.units[0]!.tasks.push({
      schedule_id: "schedule-2",
      counted_from: { on: "2034-06-01", km: 0, kind: "start" },
    });
    basis.units.push({ ...basis.units[0]!, unit_id: "unit-2", tasks: [] });
    const states = serviceStatesFromBasis(basis, new Date(OIL_NO_WARNINGS.now));
    expect(
      states.map((s) => [s.unitId, s.scheduleId, s.taskId, s.countedFrom.kind]),
    ).toEqual([
      ["unit-1", "schedule-1", "task-1", "job"],
      ["unit-1", "schedule-2", "task-2", "start"],
    ]);
    expect(states[1]!.state).toMatchObject({
      state: "fine",
      decidedBy: "date",
      dueOn: "2035-06-01",
      dueKm: null,
    });
  });

  it("a basis that names a place or a schedule it does not carry is refused, not guessed", () => {
    const noPlace = basisOf(OIL_NO_WARNINGS);
    noPlace.locations = {};
    expect(() => serviceStatesFromBasis(noPlace, new Date())).toThrow(
      /no place place-1/,
    );
    const noSchedule = basisOf(OIL_NO_WARNINGS);
    noSchedule.schedules = {};
    expect(() => serviceStatesFromBasis(noSchedule, new Date())).toThrow(
      /no schedule schedule-1/,
    );
  });

  it("12,000 pairs (2,000 vehicles of 6 tasks): the time is recorded, not asserted", () => {
    const basis = basisOf(OIL_NO_WARNINGS, { warn_km: 300, warn_days: 7 });
    const unit = basis.units[0]!;
    const one = unit.tasks[0]!;
    basis.units = Array.from({ length: 2000 }, (_, n) => ({
      ...unit,
      unit_id: `unit-${n}`,
      current_km: 10000 + n,
      tasks: Array.from({ length: 6 }, () => one),
    }));
    const now = new Date(OIL_NO_WARNINGS.now);
    serviceStatesFromBasis(basis, now);
    const times: number[] = [];
    let pairs = 0;
    for (let run = 0; run < 5; run++) {
      const start = performance.now();
      pairs = serviceStatesFromBasis(basis, now).length;
      times.push(performance.now() - start);
    }
    expect(pairs).toBe(12_000);
    times.sort((x, y) => x - y);
    console.info(
      `serviceStatesFromBasis, 12,000 pairs: median ${times[2]!.toFixed(1)} ms (5 runs: ${times.map((t) => t.toFixed(1)).join(", ")})`,
    );
  });
});
