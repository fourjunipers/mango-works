"use server";

import { runLiveChecks, type LiveChecksAnswer } from "@mango/db/smoke";
import { requirePlatformAdmin } from "@/lib/platform-admin";

/**
 * Runs the live-safe Data API checks (@mango/db/smoke; neon-move-plan.md,
 * row 5.6) for a platform admin, after the gate again. Each result is an
 * id, pass or fail, and a detail with no message, address or key. The
 * previous answer that useActionState() hands in is not read.
 */
export async function runChecksAction(): Promise<LiveChecksAnswer> {
  await requirePlatformAdmin("/admin/checks");
  return runLiveChecks();
}
