import "server-only";
import { after } from "next/server";
import { databaseAttachments } from "./attachments";
import { senderConfig } from "./config";
import { sendDueMessages } from "./sender";
import { databaseOutboxStore } from "./store";
import { resendTransport } from "./transport";

/**
 * One run of the sender, right after a booking or a press of Send, once its answer has gone to
 * the customer. Whatever goes wrong here goes wrong here alone: the message
 * stays in the outbox, and the timer (every 5 minutes) sends it. It never
 * sends one twice: a run only gets messages that no other run holds.
 */
export function sendSoon(): void {
  const config = senderConfig();
  const apiKey = process.env.RESEND_API_KEY;
  if (!config.enabled || !apiKey) return;
  try {
    after(async () => {
      try {
        await sendDueMessages({
          config,
          store: databaseOutboxStore(),
          transport: resendTransport(apiKey),
          attach: databaseAttachments(),
          // The mails are due since the booking, by the database's clock: a
          // server whose clock is a little behind must not call them early.
          now: () => new Date(Date.now() + 5_000),
        });
      } catch (cause) {
        failed(cause);
      }
    });
  } catch (cause) {
    failed(cause);
  }
}

const failed = (cause: unknown) =>
  console.error(`outbox: the run after a booking failed: ${cause instanceof Error ? cause.message : String(cause)}`);
