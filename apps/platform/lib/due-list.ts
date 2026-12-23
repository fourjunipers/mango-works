import type { ServiceStateName } from "@mango/core/service-state.cases";
import { worstFirst } from "./care-words";
import { upcomingDays, type DashboardTab } from "./dashboard";
import {
  serviceStatesFromBasis,
  type ServiceBasis,
  type ServiceBasisSchedule,
  type ServiceTaskState,
} from "./service-basis";

/**
 * What is due across the shop (fleet care 7, issue 337): one service_basis()
 * answer as one entry per vehicle, for the due list, the bike card, the
 * Dashboard and the Fleet list. The states are serviceState()'s, through
 * serviceStatesFromBasis(); nothing here works one out, and nothing stores
 * one.
 */
export const dueStates = ["overdue", "due", "due_soon"] as const;
export type DueState = (typeof dueStates)[number];

export type VehicleTask = ServiceTaskState & {
  code: string | null;
  name: string | null;
  position: number;
  schedule: ServiceBasisSchedule;
};
export type VehicleStates = {
  unitId: string;
  productId: string;
  locationId: string;
  /** When the rental it is out on ends; its odometer is then from pickup. */
  outUntil: string | null;
  /** Every task with a schedule here, worst first. */
  tasks: VehicleTask[];
};

const rank: Record<ServiceStateName, number> = {
  overdue: 0,
  due: 1,
  due_soon: 2,
  fine: 3,
};

/** Every vehicle in use with its tasks' states at `now`, in the basis's order. */
export function vehicleStates(basis: ServiceBasis, now: Date): VehicleStates[] {
  const byUnit = new Map<string, VehicleTask[]>();
  for (const row of serviceStatesFromBasis(basis, now)) {
    const task = basis.tasks[row.taskId];
    if (!task) throw new Error(`The basis has no task ${row.taskId}`);
    const tasks = byUnit.get(row.unitId) ?? [];
    tasks.push({ ...row, ...task, schedule: basis.schedules[row.scheduleId]! });
    byUnit.set(row.unitId, tasks);
  }
  return basis.units.map((unit) => ({
    unitId: unit.unit_id,
    productId: unit.product_id,
    locationId: unit.location_id,
    outUntil: unit.out_until,
    tasks: worstFirst(byUnit.get(unit.unit_id) ?? []),
  }));
}

/** The tasks that are overdue, due or due soon, worst first. */
export const dueTasks = (vehicle: VehicleStates): VehicleTask[] =>
  vehicle.tasks.filter(({ state }) => state.state !== "fine");

/** The vehicle's worst state; null when every task is fine. */
export function worstDue(vehicle: VehicleStates): DueState | null {
  const worst = vehicle.tasks[0]?.state.state;
  return worst === undefined || worst === "fine" ? null : worst;
}

/** How many vehicles in use have no service task switched on: never due. */
export const withoutSchedule = (basis: ServiceBasis): number =>
  basis.units.filter((unit) => unit.tasks.length === 0).length;

/**
 * How soon a vehicle's worst tasks come: days first, then km. When a
 * distance runs out can't be known (nothing guesses km per day), so one that
 * counts is now, day 0. Among the overdue a distance that has run out comes
 * before any date that has passed (Mark, 23 Dec 2026): it has no day at all,
 * so the most km over is first, whatever its dates say.
 */
function soonest(vehicle: VehicleStates): { days: number; km: number } {
  const worst = vehicle.tasks[0]!.state.state;
  let days = Infinity;
  let km = Infinity;
  for (const { state } of vehicle.tasks) {
    if (state.state !== worst) break;
    if (state.kmState === worst) {
      days = Math.min(days, worst === "overdue" ? -Infinity : 0);
      km = Math.min(km, state.kmLeft!);
    }
    if (state.dateState === worst) days = Math.min(days, state.daysLeft!);
  }
  return { days, km };
}

/**
 * The vehicles with something overdue, due or due soon: overdue first, then
 * due, then due soon; within each what comes soonest (among the overdue:
 * those over by distance, then those over by days), then by plate.
 */
export function dueVehicles(
  vehicles: readonly VehicleStates[],
  plates: ReadonlyMap<string, string | null>,
): VehicleStates[] {
  const byPlate = new Intl.Collator("en", { numeric: true });
  const less = <T extends number | string>(a: T, b: T) =>
    a === b ? 0 : a < b ? -1 : 1;
  return vehicles
    .filter((vehicle) => worstDue(vehicle) !== null)
    .map((vehicle) => ({ vehicle, ...soonest(vehicle) }))
    .sort(
      (a, b) =>
        rank[worstDue(a.vehicle)!] - rank[worstDue(b.vehicle)!] ||
        less(a.days, b.days) ||
        less(a.km, b.km) ||
        byPlate.compare(
          plates.get(a.vehicle.unitId) ?? "",
          plates.get(b.vehicle.unitId) ?? "",
        ) ||
        less(a.vehicle.unitId, b.vehicle.unitId),
    )
    .map(({ vehicle }) => vehicle);
}

/**
 * The overdue vehicles' order under Late on the Dashboard: the due list's
 * own, and which of them are over by distance (those come first).
 */
export const lateOrder = (
  vehicles: readonly VehicleStates[],
  plates: ReadonlyMap<string, string | null>,
): Map<string, { distance: boolean; order: number }> =>
  new Map(
    dueVehicles(
      vehicles.filter((vehicle) => worstDue(vehicle) === "overdue"),
      plates,
    ).map((vehicle, order) => [
      vehicle.unitId,
      { distance: soonest(vehicle).days === -Infinity, order },
    ]),
  );

/** The due list's filters; "" is any. */
export type DueFilter = {
  state: DueState | "";
  task: string;
  location: string;
};
export const noDueFilter: DueFilter = { state: "", task: "", location: "" };

/** The filters in the address. One the shop doesn't have is no filter. */
export function parseDueFilter(
  query: Record<string, string | string[] | undefined>,
  known: { tasks: readonly string[]; locations: readonly string[] },
): DueFilter {
  const one = <T extends string>(name: string, of: readonly T[]) =>
    of.find((value) => value === query[name]) ?? "";
  return {
    state: one("state", dueStates),
    task: one("task", known.tasks),
    location: one("location", known.locations),
  };
}

/** The vehicles with a task that is due as asked. Each keeps all its tasks. */
export function filterDue(
  vehicles: readonly VehicleStates[],
  { state, task, location }: DueFilter,
): VehicleStates[] {
  return vehicles.filter(
    (vehicle) =>
      (!location || vehicle.locationId === location) &&
      dueTasks(vehicle).some(
        (row) =>
          (!state || row.state.state === state) &&
          (!task || row.taskId === task),
      ),
  );
}

/** Days from today to a task's place on the Dashboard: -1 is late, null not on it. */
function boardDay({ state }: VehicleTask): number | null {
  if (state.state === "overdue") return -1;
  if (state.kmState === "due" || state.kmState === "due_soon") return 0;
  return state.daysLeft !== null && state.daysLeft <= 1 + upcomingDays
    ? state.daysLeft
    : null;
}

/**
 * Where a vehicle stands on the Dashboard: one item, on its most urgent day.
 * A task by date is on its date at the vehicle's place, whatever its
 * warning; one by km that is due or due soon is today's; an overdue one is
 * late. `tasks` are all that are due or on the board, so nothing is left
 * unsaid; `date` is the day it is there for, null for a distance.
 */
export function serviceDay(vehicle: VehicleStates): {
  tab: DashboardTab;
  date: string | null;
  tasks: VehicleTask[];
} | null {
  const placed = vehicle.tasks.map((task) => ({ task, day: boardDay(task) }));
  const days = placed.flatMap(({ day }) => (day === null ? [] : [day]));
  if (days.length === 0) return null;
  const first = Math.min(...days);
  const dates = placed.flatMap(({ task: { state }, day }) =>
    day === first &&
    state.dueOn !== null &&
    (first === -1 ? state.dateState === "overdue" : state.daysLeft === first)
      ? [state.dueOn]
      : [],
  );
  return {
    tab:
      first < 0
        ? "late"
        : first === 0
          ? "today"
          : first === 1
            ? "tomorrow"
            : "upcoming",
    date: dates.sort()[0] ?? null,
    tasks: placed
      .filter(({ task, day }) => day !== null || task.state.state !== "fine")
      .map(({ task }) => task),
  };
}

/** The tasks that are overdue or due: what a new job may start ticked with. */
const tickable = (vehicle: VehicleStates): string[] =>
  vehicle.tasks
    .filter(({ state }) => state.state === "overdue" || state.state === "due")
    .map(({ taskId }) => taskId);

/**
 * The tasks a new job starts with ticked: overdue and due, but none that an
 * open job of the vehicle says isn't finished. `onOpenJobs` is null when the
 * open jobs couldn't be read: then none is. One that is only due soon is
 * left to the person: a tick that is wrong would show the vehicle as fine.
 */
export const toTick = (
  vehicle: VehicleStates,
  onOpenJobs: ReadonlySet<string> | null,
): string[] =>
  onOpenJobs ? tickable(vehicle).filter((id) => !onOpenJobs.has(id)) : [];
