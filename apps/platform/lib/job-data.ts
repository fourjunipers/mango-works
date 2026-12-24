import "server-only";
import * as Sentry from "@sentry/nextjs";
import { unstable_rethrow } from "next/navigation";
import { createClient } from "@mango/db/platform-server";
import { allPages } from "@mango/db/paged";
import { exactlyOne } from "@mango/db/rows";
import type { JobCostSettings } from "./care-permissions";
import type { SavedJob } from "./job-form";

/**
 * A vehicle's maintenance jobs (fleet care 6, issue 337), as the signed-in
 * member: row security gives a driver, a stranger and another shop nothing,
 * and a job's costs only to those who may see them. Every time stays the
 * text the database wrote: it goes back in a save, and a Date would drop its
 * microseconds.
 */
export type UnitJob = SavedJob & {
  openedAt: string;
  doneOn: string | null;
  closedAt: string | null;
  km: number | null;
  voidReason: string | null;
};

type OpenJobs =
  | {
      ok: true;
      jobs: {
        job_id: string;
        hold: {
          state: "none" | "running" | "ended";
          block_id: string | null;
          from: string | null;
          until: string | null;
        };
      }[];
    }
  | { ok: false; reason: string };

/** Open jobs first, oldest first; then the others, newest day first. */
export function inOrder(jobs: readonly UnitJob[]): UnitJob[] {
  const day = (job: UnitJob) => job.doneOn ?? job.closedAt!.slice(0, 10);
  return [...jobs].sort((a, b) => {
    if ((a.status === "open") !== (b.status === "open"))
      return a.status === "open" ? -1 : 1;
    if (a.status === "open") return a.openedAt < b.openedAt ? -1 : 1;
    return day(b).localeCompare(day(a)) || (a.closedAt! < b.closedAt! ? 1 : -1);
  });
}

/** Every job of a vehicle but its "last done" entries, in inOrder(). */
export async function getUnitJobs(
  tenantId: string,
  unitId: string,
): Promise<UnitJob[]> {
  const supabase = await createClient();
  const [rows, open] = await Promise.all([
    // A job, its tasks and its cost in one request: they belong together.
    allPages(
      (from, to) =>
        supabase
          .from("maintenance_jobs")
          .select(
            "id, status, opened_at, updated_at, done_on, closed_at, odometer_km, done_by_kind, done_by_user, garage_name, notes, void_reason, tasks:maintenance_job_tasks(task_id, note), cost:maintenance_job_costs(parts_cost, labour_cost)",
            { count: "exact" },
          )
          .eq("tenant_id", tenantId)
          .eq("unit_id", unitId)
          .eq("is_history", false)
          .order("id")
          .range(from, to),
      { key: (row) => row.id },
    ),
    supabase.rpc("open_jobs", {
      p_tenant_id: tenantId,
      p_unit_ids: [unitId],
    }),
  ]);
  if (open.error) throw open.error;
  const answer = open.data as unknown as OpenJobs;
  if (!answer.ok) throw new Error(`open_jobs: ${answer.reason}`);
  const holds = new Map(answer.jobs.map((job) => [job.job_id, job.hold]));
  return inOrder(
    rows.map((row) => {
      const hold = holds.get(row.id);
      const cost = [row.cost].flat()[0];
      return {
        id: row.id,
        status: row.status as UnitJob["status"],
        openedAt: row.opened_at,
        updatedAt: row.updated_at,
        doneOn: row.done_on,
        closedAt: row.closed_at,
        km: row.odometer_km,
        doneByKind: row.done_by_kind as UnitJob["doneByKind"],
        doneByUser: row.done_by_user,
        garage: row.garage_name,
        notes: row.notes,
        voidReason: row.void_reason,
        tasks: row.tasks.map(({ task_id, note }) => ({ id: task_id, note })),
        parts: cost?.parts_cost ?? null,
        labour: cost?.labour_cost ?? null,
        hold:
          hold?.block_id && hold.from
            ? {
                blockId: hold.block_id,
                from: hold.from,
                until: hold.until,
                running: hold.state === "running",
              }
            : null,
      };
    }),
  );
}

/**
 * The same for a page, which opens without them: null when they couldn't be
 * read (the jobs, or what each open one blocks). Never shown as "no jobs".
 */
export async function readUnitJobs(
  tenantId: string,
  unitId: string,
): Promise<UnitJob[] | null> {
  try {
    return await getUnitJobs(tenantId, unitId);
  } catch (error) {
    // Next.js throws its own signals through here; those are not failures.
    unstable_rethrow(error);
    Sentry.captureException(error);
    return null;
  }
}

/** Whether the shop tracks what jobs cost, and whether staff see it. */
export async function getJobCostSettings(
  tenantId: string,
): Promise<JobCostSettings> {
  const supabase = await createClient();
  const { data, error } = await exactlyOne(
    supabase
      .from("tenants")
      .select("track_maintenance_costs, staff_can_see_job_costs")
      .eq("id", tenantId),
  );
  if (error) throw error;
  return {
    track: data.track_maintenance_costs,
    staff: data.staff_can_see_job_costs,
  };
}
