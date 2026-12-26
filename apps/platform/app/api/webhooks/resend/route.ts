import { createAdminClient } from "@mango/db/admin";
import { answer, notHere } from "@/lib/files/requests";
import { genuine, reportOf } from "@/lib/outbox/came-back";
import { senderConfig } from "@/lib/outbox/config";
import { shortBody } from "@/lib/payments/message";

/**
 * Where the email provider reports an email that came back, a complaint, and
 * one that arrived. Nothing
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
  const db = createAdminClient().schema("platform");
  if ("arrived" in report) {
    const { error } = await db.rpc("mail_arrived", { p_id: report.id });
    return error ? failed("mail_arrived", error.code) : answer({ ok: true });
  }
  if (report.unknown) console.error(`A bounce of a kind we don't know (${report.unknown}): taken as passing`);
  const { error } = await db.rpc("mail_came_back", {
    p_id: report.id,
    p_to: report.to,
    p_why: report.why,
    p_lasting: report.lasting,
  });
  return error ? failed("mail_came_back", error.code) : answer({ ok: true });
}

/** The code alone in the log, never an address. The provider sends the report again. */
function failed(name: string, code: string) {
  console.error(`${name} failed (${code})`);
  return answer({ ok: false }, 503);
}
