import { serviceState, type ServiceState } from "@mango/core/service-state";

/**
 * What platform.service_basis() answers (migration
 * 20270101001200_platform_fleet_care_schedules): for every vehicle in use,
 * the effective schedule of each task and what it counts from. The database
 * works out no state and knows no "today": serviceStatesFromBasis() below
 * does, with serviceState() in @mango/core, the one place a state is worked
 * out.
 */
export type ServiceBasisSchedule = {
  task_id: string;
  /** The product's template row, or the vehicle's own. */
  on: "product" | "unit";
  every_km: number | null;
  every_days: number | null;
  every_months: number | null;
  /** Null: the shop's default. 0: no warning. */
  warn_km: number | null;
  warn_days: number | null;
};

export type ServiceBasisCountedFrom = {
  /** "YYYY-MM-DD", the date at the vehicle's place. */
  on: string;
  km: number;
  /** A done job, a "last done" entry, or the schedule's start. */
  kind: "job" | "last_done" | "start";
  /**
   * There (and true) when the odometer was changed to a lower reading since:
   * `on` is still the day of the job, the entry or the start, and `km` is the
   * reading that the distance starts again from.
   */
  odometer_changed?: true;
};

export type ServiceBasisUnit = {
  unit_id: string;
  product_id: string;
  location_id: string;
  status: "active" | "maintenance";
  current_km: number;
  /** When the rental it is out on ends, else null. */
  out_until: string | null;
  tasks: { schedule_id: string; counted_from: ServiceBasisCountedFrom }[];
};

export type ServiceBasis = {
  ok: true;
  as_of: string;
  defaults: { warn_km: number; warn_days: number };
  tasks: Record<
    string,
    { code: string | null; name: string | null; position: number }
  >;
  schedules: Record<string, ServiceBasisSchedule>;
  locations: Record<string, { time_zone: string }>;
  units: ServiceBasisUnit[];
};

/** The read's other answer: the caller may not read the shop's fleet care. */
export type ServiceBasisRefused = { ok: false; reason: "not_allowed" };

/** One task on one vehicle, with its state at `now`. */
export type ServiceTaskState = {
  unitId: string;
  scheduleId: string;
  taskId: string;
  countedFrom: ServiceBasisCountedFrom;
  state: ServiceState;
};

/**
 * The state of every task of every vehicle in the basis, at `now`, in the
 * basis's own order. A row's warning that is null takes the shop's default;
 * 0 stays 0 (no warning). "Today" is the date at each vehicle's place.
 */
export function serviceStatesFromBasis(
  basis: ServiceBasis,
  now: Date,
): ServiceTaskState[] {
  const states: ServiceTaskState[] = [];
  for (const unit of basis.units) {
    const place = basis.locations[unit.location_id];
    if (!place) {
      throw new Error(`The basis has no place ${unit.location_id}`);
    }
    for (const task of unit.tasks) {
      const schedule = basis.schedules[task.schedule_id];
      if (!schedule) {
        throw new Error(`The basis has no schedule ${task.schedule_id}`);
      }
      states.push({
        unitId: unit.unit_id,
        scheduleId: task.schedule_id,
        taskId: schedule.task_id,
        countedFrom: task.counted_from,
        state: serviceState(
          {
            everyKm: schedule.every_km,
            everyDays: schedule.every_days,
            everyMonths: schedule.every_months,
            warnKm: schedule.warn_km ?? basis.defaults.warn_km,
            warnDays: schedule.warn_days ?? basis.defaults.warn_days,
          },
          { on: task.counted_from.on, km: task.counted_from.km },
          unit.current_km,
          now,
          place.time_zone,
        ),
      });
    }
  }
  return states;
}
