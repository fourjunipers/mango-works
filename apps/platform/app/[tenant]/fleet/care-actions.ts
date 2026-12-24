"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { FormState } from "@/components/action-form";
import { getLastDone, getScheduleRows, getServiceTasks } from "@/lib/care-data";
import {
  readLastDone,
  readSchedule,
  sameRow,
  type ScheduleRow,
} from "@/lib/care-form";
import { canCare } from "@/lib/care-permissions";
import {
  correctRenewal,
  saveLastDone,
  saveSchedule,
  type CareAnswer,
  type CareDb,
} from "@/lib/care-save";
import { fieldErrors, renewalSchema } from "@/lib/fleet";
import { parseMoney } from "@/lib/money";
import { canManageFleet, canWorkOnUnits } from "@/lib/roles";
import { requireMembership } from "@/lib/session";
import { createClient } from "@mango/db/platform-server";

/**
 * Fleet care on a product and a vehicle (issue 337): their schedules, "last
 * done" and correcting a renewal. Each action checks the shop, the role and
 * its arguments; the database functions check all three again.
 */
const invalid: CareAnswer = { ok: false, reason: "invalid" };
const notAllowed: CareAnswer = { ok: false, reason: "not_allowed" };

const member = async (slug: unknown) =>
  (await requireMembership(String(slug))).membership;
const db = async () => (await createClient()) as unknown as CareDb;

function refresh(slug: string) {
  revalidatePath(`/${slug}/fleet`, "layout");
  revalidatePath(`/${slug}/products`, "layout");
  revalidatePath(`/${slug}/maintenance`, "layout");
  revalidatePath(`/${slug}/dashboard`);
}

const box = z.string().max(30);
const typedShape = z.strictObject({
  on: z.boolean(),
  everyKm: box,
  every: box,
  per: z.enum(["days", "months"]),
  warnKm: box,
  warnDays: box,
});
/** A saved row as the page showed it, in km. */
const rowShape = z.strictObject({
  enabled: z.boolean(),
  every_km: z.number().nullable(),
  every_days: z.number().nullable(),
  every_months: z.number().nullable(),
  warn_km: z.number().nullable(),
  warn_days: z.number().nullable(),
});
const scheduleShape = z.strictObject({
  target: z.union([
    z.strictObject({ product_id: z.uuid() }),
    z.strictObject({ unit_id: z.uuid() }),
  ]),
  /**
   * `shown`: the row as the page showed it, null for none. `typed: null`
   * takes the row away (a vehicle back to its product's).
   */
  tasks: z
    .array(
      z.strictObject({
        taskId: z.uuid(),
        shown: rowShape.nullable(),
        typed: typedShape.nullable(),
      }),
    )
    .min(1)
    .max(1000),
});

/** The most tasks one call of save_service_schedule() takes. */
const MOST = 50;

/**
 * Saves the tasks sent, all or none. A row that is not as the page showed it
 * (changed, appeared or gone) is someone else's change: refused, with the
 * task (Mark, 23 Dec 2026). A change that lands between the read here and
 * the save is not seen: accepted, as no database rule holds it.
 */
export async function saveScheduleAction(
  slug: string,
  change: unknown,
): Promise<CareAnswer> {
  const { tenant, role } = await member(slug);
  if (!canCare(role, "setup")) return notAllowed;
  const parsed = scheduleShape.safeParse(change);
  if (!parsed.success) return invalid;
  if (parsed.data.tasks.length > MOST) return { ok: false, reason: "too_many" };
  const { target, tasks } = parsed.data;
  const saved = await getScheduleRows(tenant.id, target);
  const changed = tasks.filter(
    ({ taskId, shown }) => !sameRow(shown, saved[taskId] ?? null),
  );
  if (changed.length > 0)
    return {
      ok: false,
      reason: "changed",
      taskIds: changed.map(({ taskId }) => taskId),
    };
  const rows: { taskId: string; row: ScheduleRow | null }[] = [];
  for (const { taskId, typed } of tasks) {
    if (typed === null) {
      rows.push({ taskId, row: null });
      continue;
    }
    const read = readSchedule(
      typed,
      tenant.distanceUnit,
      saved[taskId] ?? null,
    );
    if ("errors" in read) return invalid;
    rows.push({ taskId, row: read.row });
  }
  const answer = await saveSchedule(await db(), tenant.id, target, rows);
  if (answer.ok) refresh(tenant.slug);
  else if (answer.reason === "task_archived") {
    // The database says only that one is: which, for the screen to name.
    const sent = new Set(rows.filter((r) => r.row).map((r) => r.taskId));
    const taskIds = (await getServiceTasks(tenant.id))
      .filter((task) => task.archived && sent.has(task.id))
      .map((task) => task.id);
    // None any more: it was brought back in between.
    return taskIds.length > 0
      ? { ...answer, taskIds }
      : { ok: false, reason: "try_again" };
  }
  return answer;
}

const lastDoneShape = z.strictObject({
  unitId: z.uuid(),
  taskId: z.uuid(),
  /** Null removes the entry. */
  typed: z.strictObject({ date: box, reading: box }).nullable(),
  /** The yes to "that is more than the odometer shows". */
  aboveOk: z.literal(true).optional(),
});

export async function saveLastDoneAction(
  slug: string,
  change: unknown,
): Promise<CareAnswer> {
  const { tenant, role } = await member(slug);
  if (!canCare(role, "last_done")) return notAllowed;
  const parsed = lastDoneShape.safeParse(change);
  if (!parsed.success) return invalid;
  const { unitId, taskId, typed, aboveOk } = parsed.data;
  let done: { on: string; km: number } | null = null;
  if (typed) {
    const saved = await getLastDone(tenant.id, unitId);
    const read = readLastDone(
      typed,
      tenant.distanceUnit,
      saved[taskId]?.km ?? null,
    );
    if ("errors" in read) return invalid;
    done = read.done;
  }
  const answer = await saveLastDone(
    await db(),
    { tenantId: tenant.id, unitId, taskId },
    done,
    tenant.distanceUnit,
    aboveOk,
  );
  if (answer.ok) refresh(tenant.slug);
  return answer;
}

/**
 * Corrects a tax, insurance or inspection record. The boxes are named
 * "fix_…": the page has the "Add or renew" form too. The cost is sent only
 * by an owner or a manager, and only when its box was changed; emptied, it
 * takes the cost away. An error in the form's own words is a key of
 * "FleetCare".
 */
export async function correctRenewalAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const field = (name: string) => String(formData.get(name) ?? "").trim();
  const { tenant, role } = await member(field("slug"));
  if (!canWorkOnUnits(role)) return { errors: { form: "refusal.not_allowed" } };
  const id = z.uuid().safeParse(field("renewal"));
  if (!id.success) return { errors: { form: "refusal.invalid" } };
  const parsed = renewalSchema.safeParse({
    kind: field("fix_kind"),
    provider: field("fix_provider"),
    reference_no: field("fix_reference_no"),
    starts_at: field("fix_starts_at"),
    expires_at: field("fix_expires_at"),
  });
  const costText = field("fix_cost");
  const costSent =
    canManageFleet(role) &&
    formData.has("fix_cost") &&
    costText !== field("cost_shown");
  const cost = costText ? parseMoney(costText, tenant.currency) : null;
  const badCost = costSent && costText !== "" && cost === null;
  if (!parsed.success || badCost) {
    const errors = parsed.success ? {} : fieldErrors(parsed.error);
    return {
      errors: {
        ...Object.fromEntries(
          Object.entries(errors).map(([name, key]) => [`fix_${name}`, key]),
        ),
        ...(badCost ? { fix_cost: "invalidMoney" } : {}),
      },
    };
  }
  const answer = await correctRenewal(await db(), tenant.id, {
    id: id.data,
    kind: parsed.data.kind,
    provider: parsed.data.provider ?? null,
    reference_no: parsed.data.reference_no ?? null,
    starts_at: parsed.data.starts_at ?? null,
    expires_at: parsed.data.expires_at,
    ...(costSent ? { cost: cost === null ? null : String(cost) } : {}),
  });
  if (!answer.ok) return { errors: { form: `refusal.${answer.reason}` } };
  refresh(tenant.slug);
  return { ok: true };
}
