"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@mango/db/platform-server";
import { orderCall, refused, type ActionResult } from "@/lib/order-calls";
import {
  changeContext,
  depositPencilFor,
  type ChangeContext,
  type DepositPencil,
} from "@/lib/order-changes";
import type { DepositMode } from "@/lib/deposit-rule";
import { requireMembership } from "@/lib/session";

/**
 * The deposit's pencil (the deposit rule, one-order-page plan 13.5): what it
 * offers, and set_order_deposit(). Both run as the signed-in member; the
 * database decides who may (staff_can_change_price) and what the bikes on
 * the order are. An amount here is no price: it is what a member with that
 * permission typed as the deposit, stored as it was shown.
 */

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const bad = (reason = "invalid_request") => refused({ ok: false, reason });

/** What the pencil's window shows; `not_ready` on a database from before the rule. */
export async function depositPencil(
  slug: string,
  orderId: string,
): Promise<ActionResult<{ pencil: DepositPencil }>> {
  if (!UUID.test(orderId)) return bad("not_found");
  const { membership } = await requireMembership(slug);
  const db = await createClient();
  const ctx = await changeContext(db, membership.tenant.id, orderId);
  if ("ok" in ctx && ctx.ok === false) return refused(ctx);
  const pencil = await depositPencilFor(ctx as ChangeContext);
  if (!pencil) return bad("not_ready");
  return { ok: true, pencil };
}

export type DepositChoice = {
  mode: DepositMode;
  /**
   * What each bike asks, as the window showed it: its share of an own
   * amount, or under "As set for the bikes" its own deposit of today (left
   * out where no bike has one).
   */
  amounts?: { rentalId: string; amount: number }[];
  /** One per opening of the window: a lost answer is sent again with it. */
  key: string;
};

export async function setOrderDeposit(
  slug: string,
  orderId: string,
  choice: DepositChoice,
): Promise<ActionResult> {
  if (!UUID.test(orderId)) return bad("not_found");
  if (
    !choice ||
    !["bikes", "own", "none"].includes(choice.mode) ||
    typeof choice.key !== "string" ||
    !UUID.test(choice.key)
  )
    return bad();
  let amounts: { rental_id: string; amount: number }[] | undefined;
  if (choice.mode === "own" || (choice.mode === "bikes" && choice.amounts !== undefined)) {
    const sent = choice.amounts;
    if (
      !Array.isArray(sent) ||
      sent.length < 1 ||
      sent.length > 200 ||
      !sent.every(
        (a) =>
          a &&
          typeof a.rentalId === "string" &&
          UUID.test(a.rentalId) &&
          Number.isSafeInteger(a.amount) &&
          a.amount >= 0 &&
          a.amount < 1e15,
      )
    )
      return bad();
    amounts = sent.map((a) => ({ rental_id: a.rentalId, amount: a.amount }));
  } else if (choice.amounts !== undefined) return bad();
  const { membership } = await requireMembership(slug);
  const db = await createClient();
  const answer = await orderCall(db, "set_order_deposit", {
    p_tenant_id: membership.tenant.id,
    p_order_id: orderId,
    p_request: { mode: choice.mode, ...(amounts ? { amounts } : {}), key: choice.key },
  });
  revalidatePath(`/${slug}/orders/${orderId}`);
  if (!answer.ok) return refused(answer);
  return { ok: true };
}
