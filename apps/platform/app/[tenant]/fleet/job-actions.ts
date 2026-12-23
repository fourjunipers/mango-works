"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getServiceTasks } from "@/lib/care-data";
import { canCare, mayJobCost } from "@/lib/care-permissions";
import { isIsoDate } from "@/lib/fleet";
import { getJobCostSettings } from "@/lib/job-data";
import {
  sendJob,
  voidJob,
  type JobAnswer,
  type JobDb,
  type JobFunction,
} from "@/lib/job-save";
import { requireMembership } from "@/lib/session";
import { createClient } from "@mango/db/platform-server";

/**
 * Maintenance jobs on a vehicle (fleet care 6, issue 337): log one that is
 * done, start, change, close and void one. Each action checks the shop, the
 * role and its arguments; the database functions check all three again. A
 * refusal refreshes nothing, so what was typed stays on the screen.
 */
const invalid: JobAnswer = { ok: false, reason: "invalid" };

const member = async (slug: unknown) =>
  (await requireMembership(String(slug))).membership;
const db = async () => (await createClient()) as unknown as JobDb;

function refresh(slug: string) {
  revalidatePath(`/${slug}/fleet`, "layout");
  revalidatePath(`/${slug}/products`, "layout");
  revalidatePath(`/${slug}/calendar`);
  revalidatePath(`/${slug}/maintenance`, "layout");
  revalidatePath(`/${slug}/dashboard`);
}

/** A moment as the database or the form wrote it, passed on as it is. */
const moment = z.string().min(10).max(60);
const amount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable();
const parts = {
  tasks: z
    .array(
      z.strictObject({
        task_id: z.uuid(),
        note: z.string().max(500).nullable(),
      }),
    )
    .max(50)
    .optional(),
  notes: z.string().max(4000).nullable().optional(),
  done_by_kind: z.enum(["in_house", "garage"]).nullable().optional(),
  done_by_user: z.uuid().nullable().optional(),
  garage_name: z.string().max(400).nullable().optional(),
  parts_cost: amount.optional(),
  labour_cost: amount.optional(),
};
const isNew = { unit_id: z.uuid(), idempotency_key: z.uuid() };
const isThere = { id: z.uuid(), expected_updated_at: moment };
const isDone = {
  done_on: z.string().refine(isIsoDate),
  odometer_km: z.number().min(0).max(99_999_999.9),
  lower_answer: z
    .enum(["earlier_today", "log_only", "odometer_wrong"])
    .optional(),
};
const hold = {
  hold: z.boolean().optional(),
  hold_until: moment.nullable().optional(),
};
const shapes = {
  log_job: z.strictObject({ ...isNew, ...parts, ...isDone }),
  open_job: z.strictObject({ ...isNew, ...parts, ...hold }),
  close_job: z.strictObject({ ...isThere, ...parts, ...isDone }),
  save_job: z.strictObject({
    ...isThere,
    ...parts,
    ...hold,
    hold_seen: z
      .strictObject({ block_id: z.uuid(), until: moment.nullable() })
      .nullable()
      .optional(),
  }),
};
/** What the typed numbers were read as: a shop's settings can change. */
const readAs = z.strictObject({
  unit: z.enum(["km", "mi"]),
  currency: z.string().length(3),
  job: z.unknown(),
  /** The vehicle's reading that `lower_answer` was given about, in km. */
  about: isDone.odometer_km.optional(),
});

async function save(
  fn: JobFunction,
  slug: unknown,
  change: unknown,
): Promise<JobAnswer> {
  const { tenant, role } = await member(slug);
  if (!canCare(role, "job")) return { ok: false, reason: "not_allowed" };
  const sent = readAs.safeParse(change);
  const parsed = sent.success ? shapes[fn].safeParse(sent.data.job) : sent;
  if (
    !sent.success ||
    !parsed.success ||
    sent.data.unit !== tenant.distanceUnit ||
    sent.data.currency !== tenant.currency
  )
    return invalid;
  const job = parsed.data as z.infer<(typeof shapes)[JobFunction]>;
  if (job.parts_cost !== undefined || job.labour_cost !== undefined) {
    const settings = await getJobCostSettings(tenant.id);
    if (!mayJobCost(role, settings))
      return {
        ok: false,
        reason: settings.track ? "cost_not_allowed" : "costs_off",
      };
  }
  const answer = await sendJob(
    await db(),
    fn,
    tenant.id,
    job,
    tenant.distanceUnit,
    sent.data.about,
  );
  if (answer.ok) refresh(tenant.slug);
  else if (answer.reason === "task_archived") {
    // The database says only that one is: which, for the screen to name.
    const ticked = new Set(job.tasks?.map((task) => task.task_id));
    const taskIds = (await getServiceTasks(tenant.id))
      .filter((task) => task.archived && ticked.has(task.id))
      .map((task) => task.id);
    // None any more: it was brought back in between.
    return taskIds.length > 0
      ? { ...answer, taskIds }
      : { ok: false, reason: "try_again" };
  }
  return answer;
}

/** A job that is done already. */
export async function logJobAction(slug: string, change: unknown) {
  return save("log_job", slug, change);
}
export async function startJobAction(slug: string, change: unknown) {
  return save("open_job", slug, change);
}
export async function editJobAction(slug: string, change: unknown) {
  return save("save_job", slug, change);
}
export async function closeJobAction(slug: string, change: unknown) {
  return save("close_job", slug, change);
}

const voidShape = z.strictObject({
  id: z.uuid(),
  reason: z.string().trim().min(1).max(500),
});
export async function voidJobAction(
  slug: string,
  change: unknown,
): Promise<JobAnswer> {
  const { tenant, role } = await member(slug);
  if (!canCare(role, "void")) return { ok: false, reason: "not_allowed" };
  const parsed = voidShape.safeParse(change);
  if (!parsed.success) return invalid;
  const answer = await voidJob(
    await db(),
    tenant.id,
    parsed.data.id,
    parsed.data.reason,
  );
  if (answer.ok) refresh(tenant.slug);
  return answer;
}
