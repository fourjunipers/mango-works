import "server-only";
import type { DeleteAnswer } from "@/lib/customer-delete";
import { filesConfig } from "./config";
import { serverDb } from "./requests";
import { runFileWork } from "./work";

/**
 * Right after a customer was deleted: their photos leave the shop's Drive
 * now, as after a single photo's delete (app/api/files/[id]/delete), in a
 * short time so the person isn't kept waiting. The answer then says only
 * what is still left. Whatever goes wrong here, the customer is deleted and
 * the timer removes the rest.
 */
export async function removeCustomerPhotos(
  tenantId: string,
  customerId: string,
  answer: Extract<DeleteAnswer, { ok: true }>,
): Promise<DeleteAnswer> {
  const config = filesConfig();
  const { filesLeft: left } = answer;
  if (!config || left === undefined) return answer;
  const closed = new Set<string>();
  try {
    await runFileWork(config, fetch, serverDb(), {
      tenantId,
      recordKind: "customer",
      recordId: customerId,
      budgetMs: 8_000,
      closed,
    });
  } catch {
    console.error("customer call failed", "delete: photos in Drive");
  }
  if (left === null) return answer;
  return left > closed.size ? { ok: true, filesLeft: left - closed.size } : { ok: true };
}
