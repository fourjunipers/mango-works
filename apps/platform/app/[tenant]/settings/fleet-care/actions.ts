"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getWarnings } from "@/lib/care-data";
import { nameProblem, readWarnings } from "@/lib/care-form";
import { canCare } from "@/lib/care-permissions";
import {
  saveJobCostSetting,
  saveTask,
  saveWarnings,
  type CareAnswer,
  type CareDb,
} from "@/lib/care-save";
import { requireMembership } from "@/lib/session";
import { createClient } from "@mango/db/platform-server";

/**
 * Settings › Fleet care: the shop's tasks and its warnings. Owners and
 * managers; the database refuses anyone else itself. The shop is the
 * signed-in member's own, by its address, never an id the browser names.
 */
const taskShape = z
  .strictObject({
    id: z.uuid().optional(),
    name: z.string().max(400).optional(),
    archived: z.boolean().optional(),
    position: z.number().int().min(1).max(100_000).optional(),
  })
  // A new task is a name and nothing else.
  .refine((task) =>
    task.id === undefined
      ? task.name !== undefined && Object.keys(task).length === 1
      : Object.keys(task).length > 1,
  );

const invalid: CareAnswer = { ok: false, reason: "invalid" };

export async function saveTaskAction(
  slug: string,
  change: unknown,
): Promise<CareAnswer> {
  const { membership } = await requireMembership(String(slug));
  if (!canCare(membership.role, "setup"))
    return { ok: false, reason: "not_allowed" };
  const parsed = taskShape.safeParse(change);
  if (!parsed.success) return invalid;
  const { name, ...rest } = parsed.data;
  if (name !== undefined && nameProblem(name)) return invalid;
  const answer = await saveTask(
    (await createClient()) as unknown as CareDb,
    membership.tenant.id,
    { ...rest, ...(name === undefined ? {} : { name: name.trim() }) },
  );
  if (answer.ok) revalidatePath(`/${membership.tenant.slug}`, "layout");
  return answer;
}

const warningsShape = z.strictObject({
  km: z.string().max(30),
  days: z.string().max(30),
});

export async function saveWarningsAction(
  slug: string,
  typed: unknown,
): Promise<CareAnswer> {
  const { membership } = await requireMembership(String(slug));
  if (!canCare(membership.role, "setup"))
    return { ok: false, reason: "not_allowed" };
  const parsed = warningsShape.safeParse(typed);
  if (!parsed.success) return invalid;
  const { tenant } = membership;
  const saved = await getWarnings(tenant.id);
  const read = readWarnings(
    parsed.data,
    tenant.distanceUnit,
    saved.service_warn_km,
  );
  if ("errors" in read) return invalid;
  const answer = await saveWarnings(
    (await createClient()) as unknown as CareDb,
    tenant.id,
    read.warnings,
  );
  if (answer.ok) revalidatePath(`/${tenant.slug}`, "layout");
  return answer;
}

const costShape = z.union([
  z.strictObject({ track: z.boolean() }),
  z.strictObject({ staff: z.boolean() }),
]);

/** One of the two switches about what jobs cost. */
export async function saveJobCostSettingAction(
  slug: string,
  change: unknown,
): Promise<CareAnswer> {
  const { membership } = await requireMembership(String(slug));
  if (!canCare(membership.role, "setup"))
    return { ok: false, reason: "not_allowed" };
  const parsed = costShape.safeParse(change);
  if (!parsed.success) return invalid;
  const { tenant } = membership;
  const answer = await saveJobCostSetting(
    (await createClient()) as unknown as CareDb,
    tenant.id,
    parsed.data,
  );
  if (answer.ok) revalidatePath(`/${tenant.slug}`, "layout");
  return answer;
}
