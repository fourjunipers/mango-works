import { createHash, timingSafeEqual } from "node:crypto";
import { databaseAttachments } from "@/lib/outbox/attachments";
import { senderConfig } from "@/lib/outbox/config";
import { sendDueMessages } from "@/lib/outbox/sender";
import { databaseOutboxStore } from "@/lib/outbox/store";
import { resendTransport } from "@/lib/outbox/transport";

/**
 * Runs the email sender once (Phase 3 stage 8). Called every 5 minutes by
 * the scheduled function netlify/functions/send-messages.mts, with the
 * shared secret OUTBOX_SEND_SECRET. It is a route, not the scheduled
 * function itself, because the sender reads the outbox with the
 * service-role client, which is server-only.
 *
 * With sending off (EMAIL_SENDING is not "on": all of Phase 3) it answers
 * at once and reads nothing.
 */
export async function POST(request: Request) {
  const config = senderConfig();
  if (!config.enabled) return Response.json({ enabled: false });

  const secret = process.env.OUTBOX_SEND_SECRET ?? "";
  const given = request.headers.get("authorization") ?? "";
  if (!secret || !sameText(given, `Bearer ${secret}`))
    return new Response(null, { status: 401 });

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey)
    return Response.json(
      { error: "RESEND_API_KEY is not set" },
      { status: 503 },
    );

  const report = await sendDueMessages({
    config,
    store: databaseOutboxStore(),
    transport: resendTransport(apiKey),
    attach: databaseAttachments(),
  });
  return Response.json(report);
}

/**
 * Two strings compared in constant time. Their SHA-256 digests are
 * compared, always 32 bytes each, so a header of any length or characters
 * (one with a non-ASCII letter is more bytes than characters) is simply
 * unequal, never an error (review of PR 105).
 */
function sameText(a: string, b: string): boolean {
  const digest = (text: string) =>
    createHash("sha256").update(text, "utf8").digest();
  return timingSafeEqual(digest(a), digest(b));
}
