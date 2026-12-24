import "server-only";
import * as Sentry from "@sentry/nextjs";
import { unstable_rethrow } from "next/navigation";
import { cache } from "react";
import { createClient } from "@mango/db/platform-server";
import type { ServiceBasis, ServiceBasisRefused } from "./service-basis";

/**
 * Fleet care's reads for the whole shop (fleet care 7, issue 337), as the
 * signed-in member. Each answers null when it failed, so that the page can
 * say so: a failed read never takes a page down, and is never shown as
 * "nothing due".
 */
async function read<T extends { ok: true }>(
  name: "service_basis" | "open_jobs",
  tenantId: string,
  unitIds?: string[],
): Promise<T | null> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc(name, {
      p_tenant_id: tenantId,
      ...(unitIds && { p_unit_ids: unitIds }),
    });
    if (error) throw error;
    const answer = data as unknown as T | ServiceBasisRefused;
    if (!answer.ok) throw new Error(`${name}: ${answer.reason}`);
    return answer;
  } catch (error) {
    // Next.js throws its own signals through here; those are not failures.
    unstable_rethrow(error);
    // Sentry still hears of it (a no-op when it is off).
    Sentry.captureException(error);
    return null;
  }
}

/** What every vehicle in use counts from: one call for a page. */
export const getShopBasis = cache((tenantId: string) =>
  read<ServiceBasis>("service_basis", tenantId),
);

/** One vehicle's, for its bike card. */
export const getOneBasis = (tenantId: string, unitId: string) =>
  read<ServiceBasis>("service_basis", tenantId, [unitId]);

export type OpenJob = {
  job_id: string;
  unit_id: string;
  opened_at: string;
  tasks: { task_id: string; code: string | null; name: string | null }[];
};

/** The shop's open jobs by vehicle, oldest first. */
export async function getShopOpenJobs(
  tenantId: string,
): Promise<Map<string, OpenJob[]> | null> {
  const answer = await read<{ ok: true; jobs: OpenJob[] }>(
    "open_jobs",
    tenantId,
  );
  if (!answer) return null;
  const byUnit = new Map<string, OpenJob[]>();
  for (const job of answer.jobs)
    byUnit.set(job.unit_id, [...(byUnit.get(job.unit_id) ?? []), job]);
  return byUnit;
}
