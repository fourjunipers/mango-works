"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@mango/db/platform-server";
import { orderCall } from "@/lib/order-calls";
import type { SendRequest } from "@/lib/order-mail";
import { senderConfig } from "@/lib/outbox/config";
import { sendSoon } from "@/lib/outbox/soon";
import { requireMembership } from "@/lib/session";

export type SendAnswer = { ok: true } | { ok: false; reason: string };

/**
 * Send, from the order page and the Dashboard: one message into the outbox,
 * and a run of the sender once the answer has gone. The database decides
 * whether, and to whom; the address is what the screen showed.
 */
export async function sendOrderMail(
  { slug, orderId }: { slug: string; orderId: string },
  { key, email, last, again }: SendRequest,
): Promise<SendAnswer> {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(orderId)) return { ok: false, reason: "not_found" };
  const { membership } = await requireMembership(slug);
  // Switched off since the page was opened: nothing is promised.
  if (!senderConfig().enabled) return { ok: false, reason: "sending_off" };
  const answer = await orderCall(await createClient(), "send_order_mail", {
    p_tenant_id: membership.tenant.id,
    p_order_id: orderId,
    p_request: { key: String(key), email: String(email), last: last ?? null, again: again === true },
  });
  revalidatePath(`/${slug}/orders/${orderId}`);
  revalidatePath(`/${slug}/dashboard`);
  if (!answer.ok) return { ok: false, reason: answer.reason };
  sendSoon();
  return { ok: true };
}
