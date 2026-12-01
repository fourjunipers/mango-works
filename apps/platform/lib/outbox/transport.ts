/**
 * Transports: Resend in production (Phase 6 turns it on, with a verified
 * domain: decision 16), and a fake that only records, for tests. No key is
 * kept in the repo: the Resend transport takes it from the environment of
 * whoever builds it.
 */
import type { Email, EmailTransport } from "./types";

/** Sends through Resend's HTTP API. */
export function resendTransport(apiKey: string): EmailTransport {
  if (!apiKey) throw new Error("A Resend API key is needed");
  return {
    async send(email: Email) {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: email.from,
          to: email.to,
          ...(email.replyTo ? { reply_to: email.replyTo } : {}),
          subject: email.subject,
          text: email.text,
          html: email.html,
        }),
      });
      if (!response.ok)
        throw new Error(`Resend answered HTTP ${response.status}`);
      const body = (await response.json()) as { id?: string };
      return { id: body.id ?? "" };
    },
  };
}

/**
 * Records every email it is handed. `failures` makes the next n sends throw
 * (a provider that is down), so tests can see a retry and a failure.
 */
export class FakeTransport implements EmailTransport {
  readonly sent: Email[] = [];
  attempts = 0;
  failures = 0;

  async send(email: Email) {
    this.attempts++;
    if (this.failures > 0) {
      this.failures--;
      throw new Error("fake transport: provider unavailable");
    }
    this.sent.push(email);
    return { id: `fake-${this.sent.length}` };
  }
}
