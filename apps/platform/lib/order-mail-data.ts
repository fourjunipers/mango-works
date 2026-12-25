import "server-only";
import { createClient } from "@mango/db/platform-server";
import { senderConfig } from "./outbox/config";
import type { LateMail, OrderMails } from "./order-mail";

/**
 * An order's emails, as the signed-in member; the database checks who asks.
 * Null while sending is off, for who may not see them, and when they couldn't
 * be read: the page then shows no button and promises nothing.
 */
export async function readOrderMails(tenantId: string, orderId: string): Promise<OrderMails | null> {
  const { enabled, since } = senderConfig();
  if (!enabled) return null;
  const db = await createClient();
  const { data, error } = await db.rpc("order_mails", {
    p_tenant_id: tenantId,
    p_order_id: orderId,
    ...(since ? { p_since: since } : {}),
  });
  if (error) console.error(`order_mails failed (${error.code})`);
  return error ? null : (data as unknown as OrderMails | null);
}

/** The shop's late rentals whose customer can be reminded; those reminded are left out. */
export async function readLateMails(tenantId: string): Promise<LateMail[]> {
  if (!senderConfig().enabled) return [];
  const db = await createClient();
  const { data, error } = await db.rpc("late_mails", { p_tenant_id: tenantId });
  if (error) console.error(`late_mails failed (${error.code})`);
  return error ? [] : ((data as unknown as LateMail[] | null) ?? []).filter((mail) => mail.state !== "sent");
}
