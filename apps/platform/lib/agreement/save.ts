/**
 * Saving Settings › Agreement through platform.save_agreement_terms(), its
 * one caller. The letters are checked here, on the server: the database
 * can't know what the papers' font holds, and a version is never corrected.
 *
 * The database is the judge of who may, and of whether somebody saved
 * meanwhile. It has the 6-second lock timeout: 55P03, 57014 and 40P01 are
 * "try again", with nothing written.
 */
import { isOrderTryAgain } from "../try-again";
import { checkDraft, type Draft, type Problem, type Texts } from "./form";

export type AgreementDb = {
  rpc(
    fn: "save_agreement_terms",
    args: { p_tenant_id: string; p_base: number; p_texts: Texts },
  ): PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>;
};

export type SaveAnswer =
  | { ok: true; version: number }
  | { ok: false; reason: "check"; problems: Problem[] }
  /** `version`: the newest there is. */
  | { ok: false; reason: "stale"; version: number }
  /** `signed_out`: the action's own answer, before anything is sent. */
  | { ok: false; reason: "signed_out" | "not_allowed" | "try_again" | "failed" };

export async function saveAgreement(
  db: AgreementDb,
  tenantId: string,
  /** The version the page was opened with; 0 for none. */
  base: number,
  draft: Draft,
): Promise<SaveAnswer> {
  const checked = checkDraft(draft);
  if (!checked.ok) return { ok: false, reason: "check", problems: checked.problems };
  const { data, error } = await db.rpc("save_agreement_terms", {
    p_tenant_id: tenantId,
    p_base: base,
    p_texts: checked.texts,
  });
  if (error) return { ok: false, reason: isOrderTryAgain(error) ? "try_again" : "failed" };
  const answer = data as { ok?: boolean; reason?: string; version?: number } | null;
  if (answer?.ok && typeof answer.version === "number")
    return { ok: true, version: answer.version };
  if (answer?.reason === "stale" && typeof answer.version === "number")
    return { ok: false, reason: "stale", version: answer.version };
  return { ok: false, reason: answer?.reason === "not_allowed" ? "not_allowed" : "failed" };
}
