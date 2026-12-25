import "server-only";
import { createClient } from "@mango/db/platform-server";
import { senderConfig } from "./outbox/config";
import { canceledMailStates, type CanceledMail } from "./canceled-mail";

/**
 * For the order page, as the signed-in member; the database checks who asks.
 * Null: no such mail to speak of, sending is off, or it couldn't be read. The page then says
 * nothing of it rather than fail.
 */
export async function readCanceledMail(tenantId: string, orderId: string): Promise<CanceledMail | null> {
  if (!senderConfig().enabled) return null;
  const db = await createClient();
  const { data, error } = await db.rpc("booking_canceled_mail", {
    p_tenant_id: tenantId,
    p_order_id: orderId,
  });
  if (error) {
    console.error(`booking_canceled_mail failed (${error.code})`);
    return null;
  }
  const mail = data as unknown as CanceledMail | null;
  return mail && canceledMailStates.includes(mail.state) ? mail : null;
}

/**
 * Whether "Booked" never reached the customer. Never while sending is off:
 * then no mail goes, and none of them failed.
 */
export async function readBookedMailFailed(tenantId: string, orderId: string): Promise<boolean> {
  const { enabled, since } = senderConfig();
  if (!enabled) return false;
  const db = await createClient();
  const { data, error } = await db.rpc("booking_mail_failed", {
    p_tenant_id: tenantId,
    p_order_id: orderId,
    ...(since ? { p_since: since } : {}),
  });
  if (error) console.error(`booking_mail_failed failed (${error.code})`);
  return !error && data === true;
}
