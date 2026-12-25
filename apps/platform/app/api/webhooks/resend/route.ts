import { createAdminClient } from "@mango/db/admin";
import { answer, notHere } from "@/lib/files/requests";
import { genuine, reportOf } from "@/lib/outbox/came-back";
import { senderConfig } from "@/lib/outbox/config";
import { shortBody } from "@/lib/payments/message";

/**
 * Where the email provider reports a returned email or a complaint. Nothing
 * is read before the signature is right. Not there while sending is off or
 * RESEND_WEBHOOK_SECRET isn't set.
 */
export async function POST(request: Request) {
  const { enabled, environment } = senderConfig();
  const secret = process.env.RESEND_WEBHOOK_SECRET?.trim();
  if (!enabled || !environment || !secret) return notHere();
  const body = await shortBody(request);
  if (body === null || !genuine(secret, body, request.headers)) return answer({ ok: false }, 401);
  const report = reportOf(body, environment);
  // Another event, or another environment's email.
  if (!report) return answer({ ok: true });
  const { error } = await createAdminClient()
    .schema("platform")
    .rpc("mail_came_back", { p_id: report.id, p_to: report.to, p_why: report.why });
  if (!error) return answer({ ok: true });
  // The code alone: never an address. The provider sends the report again.
  console.error(`mail_came_back failed (${error.code})`);
  return answer({ ok: false }, 503);
}
