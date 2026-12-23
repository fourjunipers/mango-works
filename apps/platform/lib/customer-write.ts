/**
 * What the two customer writes with no way back share, the merge
 * (customer-merge.ts) and the delete (customer-delete.ts): which errors are
 * known to mean that nothing was written, what a failed read may say, and
 * what an answer means after one that was lost. Pure.
 */
import { reasonOfError, type CustomerReason } from "./customers";

/**
 * The only errors of such a call that are known to mean "nothing was
 * written", by their code: Postgres undid the call, or it never ran. Any
 * other is no answer. It may have been done, so a code is added here only
 * when it is certain.
 */
export const nothingWritten = {
  // A lock or the time ran out, or Postgres broke a deadlock.
  "55P03": "try_again",
  "57014": "try_again",
  "40P01": "try_again",
  // The function refused the caller or the request.
  "42501": "not_allowed",
  "22023": "invalid",
  // Raised by a function: the guards' reasons are read from the message.
  P0001: "server_error",
  // The function isn't there.
  PGRST202: "not_available",
  "42883": "not_available",
} as const satisfies Record<string, CustomerReason>;

/** An error of such a call as its reason. Only the code is logged. */
export function writeReasonOfError(
  error: { code?: string; message: string },
  call: string,
): CustomerReason {
  const { code = "", message } = error;
  if (!Object.hasOwn(nothingWritten, code)) {
    console.error("customer call failed", call, code);
    return "no_answer";
  }
  if (code === "P0001") return message === "try_again" ? "try_again" : reasonOfError(error, call);
  return nothingWritten[code as keyof typeof nothingWritten];
}

/**
 * An error of the page's own read. It says nothing of the write, whatever
 * failed: one may have been done a moment before.
 */
export function pageReadReason(
  error: { code?: string; message: string },
  call: string,
): "not_allowed" | "not_available" | "read_failed" {
  const reason = reasonOfError(error, call);
  return reason === "not_allowed" || reason === "not_available" ? reason : "read_failed";
}

/**
 * A refusal as it may be told. `lost`: an earlier press got no answer. That
 * one may have been done, so a later answer that isn't `definite` (said only
 * after the database read the customer under its lock) is true of its own
 * press only, and is marked `unsure`.
 */
export const unsureAfterLost = <T extends { reason: string; unsure?: true }>(
  answer: T,
  lost: boolean,
  definite: readonly T["reason"][],
): T => (lost && !definite.includes(answer.reason) ? { ...answer, unsure: true } : answer);
