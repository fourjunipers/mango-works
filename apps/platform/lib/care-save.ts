import { raisedReason, type DbError } from "./db-errors";
import { fromKm, type DistanceUnit } from "./distance";
import type { ScheduleRow } from "./care-form";
import { isOrderTryAgain } from "./try-again";

/**
 * Fleet care's saves (issue 337): platform.save_service_task(),
 * save_service_schedule(), save_fleet_care_settings(), set_last_done() and
 * update_renewal(). The database is the judge of who may and of what is
 * right; here its answers become reasons, said in words on the screen
 * ("FleetCare.refusal"). A lock not had in time, a timeout and a deadlock
 * are `try_again`: nothing was written.
 */

/** The reasons these functions raise, each with its code. */
export const CARE_REASONS = {
  unit_not_found: ["P0001"],
  product_not_found: ["P0001"],
  task_not_found: ["P0001"],
  task_archived: ["P0001"],
  date_in_future: ["P0001"],
  builtin_task: ["P0001"],
  name_taken: ["P0001"],
  renewal_not_found: ["P0001"],
  not_a_vehicle: ["22023", "P0001"],
  invalid_renewal: ["22023"],
  only_owner_or_manager: ["42501"],
} as const;

export type CareReason =
  | keyof typeof CARE_REASONS
  | "not_allowed"
  | "above_odometer"
  | "invalid"
  | "too_many"
  | "changed"
  | "try_again"
  | "failed"
  | "no_answer";

export type CareRefusal = {
  ok: false;
  reason: CareReason;
  /** With above_odometer: the vehicle's reading now. */
  currentKm?: number;
  /** With changed, and a schedule's task_archived: the tasks it is about. */
  taskIds?: string[];
};
export type CareAnswer = { ok: true } | CareRefusal;

/** No answer came back: it may have been saved. */
export const LOST: CareRefusal = { ok: false, reason: "no_answer" };

export function careReason(error: NonNullable<DbError>): CareReason {
  if (isOrderTryAgain(error)) return "try_again";
  const reason = raisedReason(error, CARE_REASONS);
  if (reason) return reason;
  if (error.code === "42501") return "not_allowed";
  // Only the code: an error's text can hold what a person typed.
  console.error("fleet care save failed", error.code ?? "");
  return "failed";
}

/** A signed-in member's client on the platform schema. */
export type CareDb = {
  rpc(
    fn:
      | "save_service_task"
      | "save_service_schedule"
      | "save_fleet_care_settings"
      | "save_staff_permissions"
      | "set_last_done"
      | "update_renewal",
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: DbError }>;
};

async function call(
  db: CareDb,
  fn: Parameters<CareDb["rpc"]>[0],
  args: Record<string, unknown>,
): Promise<CareAnswer> {
  const { data, error } = await db.rpc(fn, args);
  if (error) return { ok: false, reason: careReason(error) };
  const answer = (data ?? {}) as {
    ok?: unknown;
    reason?: unknown;
    current?: unknown;
  };
  // update_renewal() answers {"id"} and raises every refusal.
  if (answer.ok === true || fn === "update_renewal") return { ok: true };
  if (
    answer.reason === "above_odometer" &&
    typeof answer.current === "number"
  )
    return { ok: false, reason: "above_odometer", currentKm: answer.current };
  return {
    ok: false,
    reason:
      answer.reason === "not_allowed" || answer.reason === "try_again"
        ? answer.reason
        : "failed",
  };
}

export type TaskChange = {
  id?: string;
  name?: string;
  archived?: boolean;
  position?: number;
};
export const saveTask = (db: CareDb, tenantId: string, task: TaskChange) =>
  call(db, "save_service_task", { p_tenant_id: tenantId, p_task: task });

export const saveWarnings = (
  db: CareDb,
  tenantId: string,
  settings: { service_warn_km: number; service_warn_days: number },
) =>
  call(db, "save_fleet_care_settings", {
    p_tenant_id: tenantId,
    p_settings: settings,
  });

/** "Track what jobs cost" or "Staff can see job costs": one call each. */
export const saveJobCostSetting = (
  db: CareDb,
  tenantId: string,
  change: { track: boolean } | { staff: boolean },
) =>
  "track" in change
    ? call(db, "save_fleet_care_settings", {
        p_tenant_id: tenantId,
        p_settings: { track_maintenance_costs: change.track },
      })
    : call(db, "save_staff_permissions", {
        p_tenant_id: tenantId,
        p_permissions: { staff_can_see_job_costs: change.staff },
      });

export type ScheduleTarget = { product_id: string } | { unit_id: string };

/** The rows given are saved, or taken away (`row: null`); the others stay. */
export const saveSchedule = (
  db: CareDb,
  tenantId: string,
  target: ScheduleTarget,
  tasks: { taskId: string; row: ScheduleRow | null }[],
) =>
  call(db, "save_service_schedule", {
    p_tenant_id: tenantId,
    p_schedule: {
      ...target,
      tasks: tasks.map(({ taskId, row }) => ({
        task_id: taskId,
        ...(row ?? { remove: true }),
      })),
    },
  });

/** Sets or replaces a vehicle's "last done" for one task; null removes it. */
export async function saveLastDone(
  db: CareDb,
  ids: { tenantId: string; unitId: string; taskId: string },
  done: { on: string; km: number } | null,
  unit: DistanceUnit,
  /** The person's yes to "that is more than the odometer shows". */
  aboveOk = false,
): Promise<CareAnswer> {
  const send = (km: number | null) =>
    call(db, "set_last_done", {
      p_tenant_id: ids.tenantId,
      p_unit_id: ids.unitId,
      p_task_id: ids.taskId,
      p_done_on: done?.on ?? null,
      p_km: km,
      ...(aboveOk ? { p_above_ok: true } : {}),
    });
  const answer = await send(done?.km ?? null);
  // In miles, the very reading the vehicle shows can convert to a tenth of
  // a km above it: that reading is meant.
  if (
    done &&
    !answer.ok &&
    answer.currentKm !== undefined &&
    fromKm(done.km, unit) === fromKm(answer.currentKm, unit)
  )
    return send(answer.currentKm);
  return answer;
}

export type RenewalChange = {
  id: string;
  kind: string;
  provider: string | null;
  reference_no: string | null;
  starts_at: string | null;
  expires_at: string;
  /** Minor units, in digits; null takes it away; left out, it stays. */
  cost?: string | null;
};
export const correctRenewal = (
  db: CareDb,
  tenantId: string,
  renewal: RenewalChange,
) =>
  call(db, "update_renewal", { p_tenant_id: tenantId, p_renewal: renewal });
