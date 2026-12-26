// The email sender's schedule (Phase 3 stage 8, docs/phase-3-plan.md §3.6).
// Every 5 minutes it asks the app's route /api/outbox/send to send what is
// due; a booking's own mails leave at once (lib/outbox/soon.ts). Sending is off in Phase 3 (decision 28): while EMAIL_SENDING is not
// "on" this returns at once and calls nothing, so it needs no secret and
// reads no data. Phase 6 turns it on with a verified domain (decision 16)
// and sets OUTBOX_SEND_SECRET, EMAIL_FROM and RESEND_API_KEY.

export default async function sendMessages() {
  if (process.env.EMAIL_SENDING !== "on") {
    console.log("Email sending is off: nothing sent");
    return;
  }
  const site = process.env.URL;
  const secret = process.env.OUTBOX_SEND_SECRET;
  if (!site || !secret) throw new Error("URL or OUTBOX_SEND_SECRET not set");

  const response = await fetch(`${site}/api/outbox/send`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}` },
  });
  if (!response.ok)
    throw new Error(`The sender answered HTTP ${response.status}`);
  console.log(`Sender: ${await response.text()}`);
}

export const config = { schedule: "*/5 * * * *" };
