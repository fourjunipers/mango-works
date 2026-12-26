"use server";

import { createClient } from "@mango/db/platform-server";
import { canBooking } from "@/lib/booking-permissions";
import { askCardHold, askHoldStep, closeCardHold, readCardHold } from "@/lib/payments/card-hold";
import { paymentEngine } from "@/lib/payments/engine";
import type { HoldAsked, HoldRead, PageClosed, StepAsked, StepWish } from "@/lib/payments/hold-shown";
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

/** Who may take money on this shop's orders, as "Check now" asks it. Null: nobody here. */
async function moneyTaker(slug: string, ...ids: string[]) {
  const { membership } = await requireMembership(slug);
  const engine = paymentEngine();
  if (!engine || !canBooking(membership.role, "orders") || !ids.every((id) => UUID.test(String(id)))) return null;
  return { engine, db: await createClient(), tenantId: membership.tenant.id };
}

/** "Hold on card": the card page for the order's deposit, and its QR code. */
export async function askCardHoldAction(slug: string, orderId: string): Promise<HoldAsked> {
  const by = await moneyTaker(slug, orderId);
  return by ? askCardHold(by.engine, by.db, by.tenantId, orderId) : { ok: false, reason: "not_allowed" };
}

/** How one hold stands: our own books, or (`ask`) the provider first. Writes no step. */
export async function readCardHoldAction(
  slug: string,
  orderId: string,
  pageId: string,
  ask: boolean,
): Promise<HoldRead> {
  const by = await moneyTaker(slug, orderId, pageId);
  if (!by) return { ok: false, reason: "not_allowed" };
  return readCardHold(by.engine, by.db, by.tenantId, orderId, pageId, ask === true);
}

/** "Take cash instead": closes the card page at the provider first. */
export async function closeCardPageAction(slug: string, orderId: string, pageId: string): Promise<PageClosed> {
  const by = await moneyTaker(slug, orderId, pageId);
  return by ? closeCardHold(by.engine, by.db, by.tenantId, orderId, pageId) : { ok: false, reason: "not_allowed" };
}

/** "Keep" a part of a hold, or "Let go". Who may keep, the database checks (ask_hold_step()). */
export async function holdStepAction(slug: string, wish: StepWish): Promise<StepAsked> {
  const by = await moneyTaker(slug, wish?.orderId, wish?.pageId);
  return by ? askHoldStep(by.engine, by.db, by.tenantId, wish) : { ok: false, reason: "not_allowed" };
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
