"use server";

import { createClient } from "@mango/db/platform-server";
import { canBooking } from "@/lib/booking-permissions";
import { paymentEngine } from "@/lib/payments/engine";
import { checkOrderPayments, readOrderPayments, type CheckAnswer } from "@/lib/payments/order";
import { requireMembership } from "@/lib/session";
import { isOrderTryAgain } from "@/lib/try-again";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * "Check now" on an order: the pages the member sees there are asked about at
 * the provider. Which pages those are the database says, for this member.
 */
export async function checkPaymentsAction(slug: string, orderId: string): Promise<CheckAnswer> {
  const { membership } = await requireMembership(slug);
  const engine = paymentEngine();
  if (!engine || !canBooking(membership.role, "orders") || !UUID.test(String(orderId)))
    return { ok: false, reason: "not_allowed" };
  const payments = await readOrderPayments(await createClient(), membership.tenant.id, orderId);
  if (payments === "not_allowed") return { ok: false, reason: "not_allowed" };
  return payments ? checkOrderPayments(engine, payments) : { ok: false, reason: "try_again" };
}

export type SettleAnswer = { ok: true } | { ok: false; reason: "not_allowed" | "try_again" | "failed" };

/** "Settled": owner or manager, which the database checks. It doesn't come back. */
export async function settleRedLineAction(slug: string, lineId: string, note: string): Promise<SettleAnswer> {
  const { membership } = await requireMembership(slug);
  const words = String(note).trim();
  if (!paymentEngine() || !UUID.test(String(lineId)) || words.length > 2000) return { ok: false, reason: "failed" };
  const { data, error } = await (await createClient()).rpc(
    "settle_payment_red_line" as never,
    { p_tenant_id: membership.tenant.id, p_id: lineId, p_note: words || null } as never,
  );
  if (error) {
    if (isOrderTryAgain(error)) return { ok: false, reason: "try_again" };
    console.error(`payments: settle_payment_red_line ${error.code}`);
    return { ok: false, reason: "failed" };
  }
  const answer = data as unknown as { ok: boolean; reason?: string } | null;
  if (answer?.ok) return { ok: true };
  return { ok: false, reason: answer?.reason === "not_allowed" ? "not_allowed" : "failed" };
}
