import "server-only";
import { createClient } from "@mango/db/platform-server";
import { allPages } from "@mango/db/paged";
import { exactlyOne } from "@mango/db/rows";
import type { ScheduleRow } from "./care-form";
import type { ServiceBasis, ServiceBasisRefused } from "./service-basis";

/**
 * Fleet care's reads (issue 337), as the signed-in member: row security
 * gives a driver, a stranger and another shop nothing, and service_basis()
 * answers them not_allowed.
 */
export type ServiceTask = {
  id: string;
  /** A built-in task; null for the shop's own, which has a name. */
  code: string | null;
  name: string | null;
  position: number;
  archived: boolean;
};

/** The shop's tasks in its order, the archived ones too. */
export async function getServiceTasks(tenantId: string): Promise<ServiceTask[]> {
  const supabase = await createClient();
  const rows = await allPages(
    (from, to) =>
      supabase
        .from("service_tasks")
        .select("id, code, name, position, archived_at", { count: "exact" })
        .eq("tenant_id", tenantId)
        .order("position")
        .order("id")
        .range(from, to),
    { key: (task) => task.id },
  );
  return rows.map(({ archived_at, ...task }) => ({
    ...task,
    archived: archived_at !== null,
  }));
}

/** The schedule rows of a product, or a vehicle's own, by task id. */
export async function getScheduleRows(
  tenantId: string,
  target: { product_id: string } | { unit_id: string },
): Promise<Record<string, ScheduleRow>> {
  const supabase = await createClient();
  const [column, id] =
    "product_id" in target
      ? (["product_id", target.product_id] as const)
      : (["unit_id", target.unit_id] as const);
  const rows = await allPages(
    (from, to) =>
      supabase
        .from("service_schedules")
        .select(
          "id, task_id, enabled, every_km, every_days, every_months, warn_km, warn_days",
          { count: "exact" },
        )
        .eq("tenant_id", tenantId)
        .eq(column, id)
        .order("id")
        .range(from, to),
    { key: (row) => row.id },
  );
  return Object.fromEntries(
    rows.map((row) => [
      row.task_id,
      {
        enabled: row.enabled,
        every_km: row.every_km,
        every_days: row.every_days,
        every_months: row.every_months,
        warn_km: row.warn_km,
        warn_days: row.warn_days,
      },
    ]),
  );
}

export type LastDone = { on: string; km: number };

/** A vehicle's "last done" entries, by task id: at most one each. */
export async function getLastDone(
  tenantId: string,
  unitId: string,
): Promise<Record<string, LastDone>> {
  const supabase = await createClient();
  const rows = await allPages(
    (from, to) =>
      supabase
        .from("maintenance_job_tasks")
        .select("task_id, done_on, done_km", { count: "exact" })
        .eq("tenant_id", tenantId)
        .eq("unit_id", unitId)
        .eq("is_history", true)
        .order("task_id")
        .range(from, to),
    { key: (row) => row.task_id },
  );
  return Object.fromEntries(
    rows.flatMap((row) =>
      row.done_on !== null && row.done_km !== null
        ? [[row.task_id, { on: row.done_on, km: row.done_km }]]
        : [],
    ),
  );
}

/** One vehicle's basis: serviceStatesFromBasis() works its states out. */
export async function getUnitBasis(
  tenantId: string,
  unitId: string,
): Promise<ServiceBasis> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("service_basis", {
    p_tenant_id: tenantId,
    p_unit_ids: [unitId],
  });
  if (error) throw error;
  const basis = data as unknown as ServiceBasis | ServiceBasisRefused;
  if (!basis.ok) throw new Error(`service_basis: ${basis.reason}`);
  return basis;
}

/** When a warning starts, for the whole shop. */
export async function getWarnings(tenantId: string) {
  const supabase = await createClient();
  const { data, error } = await exactlyOne(
    supabase
      .from("tenants")
      .select("service_warn_km, service_warn_days")
      .eq("id", tenantId),
  );
  if (error) throw error;
  return data;
}
